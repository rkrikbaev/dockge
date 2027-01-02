import fs, { promises as fsAsync } from "fs";
import os from "os";
import path from "path";
import { randomBytes } from "crypto";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { ValidationError } from "./util-server";
import { getImageContainers, getImageID, normalizeImageName, run } from "./images";
import { log } from "./log";

/**
 * Load docker images from an uploaded archive of `docker save` (.tar or .tar.gz)
 *
 * The archive is stored in a temporary file first, so the user can see which tags it replaces before `docker load` changes anything.
 * In a container, the temporary directory is on the same disk as the docker images, and is not a part of the data directory (backups).
 */

export const IMAGE_UPLOAD_LINK = "image-upload";

const UPLOAD_DIR = path.join(os.tmpdir(), "dockge-image-upload");

// Kept free on the disk: a full docker disk stops the running stacks
const RESERVED_SPACE = 1024 ** 3;

// Delete an archive which was neither loaded nor cancelled
const UPLOAD_TTL_MS = 30 * 60 * 1000;

// Abort an upload without any data for this time
const STALLED_UPLOAD_MS = 2 * 60 * 1000;

export interface ImageUploadRequest {
    fileName : string;
    size : number;
}

export interface ArchiveImage {
    tag : string;
    // new: the tag does not exist here, same: it is this image already, replace: it is another image
    status : "new" | "same" | "replace";
    // Stacks and containers using the tag which is replaced
    usedBy : string[];
}

export interface ArchiveInfo {
    images : ArchiveImage[];
    untagged : number;
    // Architectures of the images which this host cannot run natively
    foreignArch : string[];
    hostArch : string;
    // The unpacked images may not fit
    lowSpace : boolean;
    unpackedSize : number;
    freeSpace : number;
}

interface PendingUpload {
    file : string;
    fileName : string;
    loading : boolean;
    timer : NodeJS.Timeout;
}

const pendingUploads = new Map<string, PendingUpload>();

/**
 * Delete the archives left by a crash or restart
 */
export async function cleanImageUploads() {
    try {
        await fsAsync.rm(UPLOAD_DIR, {
            recursive: true,
            force: true,
        });
    } catch (e) {
        log.warn("image-upload", `Cannot clean ${UPLOAD_DIR}: ${e}`);
    }
}

async function getFreeSpace() : Promise<number> {
    const stat = await fsAsync.statfs(os.tmpdir());
    return stat.bavail * stat.bsize;
}

export async function checkUploadSpace(size : number) {
    if (await getFreeSpace() < size + RESERVED_SPACE) {
        throw new ValidationError("imageUploadNoSpace");
    }
}

/**
 * Store the archive and read its content
 * @returns ID for loadImageUpload() / discardImageUpload()
 */
export async function receiveImageUpload(upload : ImageUploadRequest, body : Readable & { setTimeout? : (ms : number, callback? : () => void) => unknown }) : Promise<{ id : string } & ArchiveInfo> {
    await checkUploadSpace(upload.size);
    await fsAsync.mkdir(UPLOAD_DIR, {
        recursive: true,
        mode: 0o700,
    });

    const id = randomBytes(16).toString("hex");
    const file = path.join(UPLOAD_DIR, id);
    try {
        body.setTimeout?.(STALLED_UPLOAD_MS, () => body.destroy(new Error("Upload stalled")));
        await pipeline(body, fs.createWriteStream(file, {
            flags: "wx",
            mode: 0o600,
        }));
        body.setTimeout?.(0);

        if ((await fsAsync.stat(file)).size !== upload.size) {
            throw new ValidationError("uploadFailed");
        }
        const info = await inspectArchive(file);

        pendingUploads.set(id, {
            file,
            fileName: upload.fileName,
            loading: false,
            timer: setTimeout(() => discardImageUpload(id), UPLOAD_TTL_MS),
        });
        return {
            id,
            ...info,
        };
    } catch (e) {
        await fsAsync.rm(file, {
            force: true,
        });
        throw e;
    }
}

async function inspectArchive(file : string) : Promise<ArchiveInfo> {
    let manifest : { Config : string, RepoTags : string[] | null }[];
    let unpackedSize = 0;
    try {
        // Reads the whole archive, so a damaged one is rejected here
        const listing = await run("tar", [ "--numeric-owner", "-tvf", file ]);
        for (const line of listing.split("\n")) {
            unpackedSize += Number(/^\S+\s+\S+\s+(\d+)\s/.exec(line)?.[1] ?? 0);
        }
        manifest = JSON.parse(await readArchiveFile(file, "manifest.json"));
        if (!Array.isArray(manifest) || manifest.length === 0 || !manifest.every((image) => typeof(image?.Config) === "string")) {
            throw new Error("Unexpected manifest.json");
        }
    } catch (e) {
        log.info("image-upload", `Not an image archive: ${e}`);
        throw new ValidationError("invalidImageArchive");
    }

    // Architecture, and ID of each image
    const archList = new Set<string>();
    for (const config of new Set(manifest.map((image) => image.Config))) {
        try {
            const arch = JSON.parse(await readArchiveFile(file, config)).architecture;
            if (typeof(arch) === "string" && arch !== "") {
                archList.add(arch);
            }
        } catch (e) {
            throw new ValidationError("invalidImageArchive");
        }
    }

    const [ hostArch, containers, freeSpace ] = await Promise.all([
        run("docker", [ "version", "--format", "{{.Server.Arch}}" ]).then((arch) => arch.trim()),
        getImageContainers(),
        getFreeSpace(),
    ]);

    const images : ArchiveImage[] = [];
    let untagged = 0;
    for (const image of manifest) {
        const tags = (image.RepoTags ?? []).filter((tag) => typeof(tag) === "string");
        if (tags.length === 0) {
            untagged++;
        }
        // "<hash>.json" or "blobs/sha256/<hash>"
        const archiveID = "sha256:" + path.posix.basename(image.Config, ".json");
        for (const tag of tags) {
            const currentID = await getImageID(tag);
            const status = currentID === null ? "new" : currentID === archiveID ? "same" : "replace";
            const users = status !== "replace" ? [] : containers
                .filter((container) => normalizeImageName(container.imageName) === normalizeImageName(tag))
                .map((container) => container.stackName || container.name);
            images.push({
                tag,
                status,
                usedBy: [ ...new Set(users) ].sort(),
            });
        }
    }

    return {
        images,
        untagged,
        foreignArch: [ ...archList ].filter((arch) => arch !== hostArch),
        hostArch,
        lowSpace: freeSpace < unpackedSize + RESERVED_SPACE,
        unpackedSize,
        freeSpace,
    };
}

async function readArchiveFile(file : string, name : string) : Promise<string> {
    // Stops after the first match instead of reading the whole archive again
    return await run("tar", [ "--occurrence=1", "-xOf", file, "--", name ]);
}

/**
 * docker load. The archive is deleted afterwards, also if it failed.
 * @returns Names (or IDs) of the loaded images
 */
export async function loadImageUpload(id : unknown) : Promise<string[]> {
    const upload = typeof(id) === "string" ? pendingUploads.get(id) : undefined;
    if (!upload || upload.loading) {
        throw new ValidationError("imageUploadNotFound");
    }
    upload.loading = true;
    clearTimeout(upload.timer);

    try {
        const output = await run("docker", [ "load", "--quiet", "--input", upload.file ]);
        return [ ...output.matchAll(/^Loaded image(?: ID)?:\s*(\S+)/gm) ].map((match) => match[1]);
    } catch (e) {
        const reason = (e as { stderr? : string }).stderr?.trim();
        log.error("image-upload", `docker load of ${upload.fileName} failed: ${reason || e}`);
        throw reason ? new Error(reason) : e;
    } finally {
        await remove(id as string, upload);
    }
}

/**
 * Delete an archive which is not needed any more
 */
export async function discardImageUpload(id : unknown) {
    const upload = typeof(id) === "string" ? pendingUploads.get(id) : undefined;
    if (upload && !upload.loading) {
        await remove(id as string, upload);
    }
}

async function remove(id : string, upload : PendingUpload) {
    clearTimeout(upload.timer);
    pendingUploads.delete(id);
    try {
        await fsAsync.rm(upload.file, {
            force: true,
        });
    } catch (e) {
        log.warn("image-upload", `Cannot delete ${upload.file}: ${e}`);
    }
}
