import { execFile } from "child_process";
import { promisify } from "util";

/**
 * Docker images of this host
 */

const execFileAsync = promisify(execFile);
const MAX_BUFFER = 50 * 1024 * 1024;

export interface DockerImage {
    id : string;
    // null: the image has no tag, e.g. its tag was moved to a newer image
    name : string | null;
    size : number;
    created : string;
    arch : string;
    // Containers created from the image, including stopped ones
    containers : string[];
}

export interface ImageContainer {
    name : string;
    imageID : string;
    // As written in the compose file or in "docker run"
    imageName : string;
    // Compose project, empty for other containers
    stackName : string;
}

/**
 * Run a command and return its output
 */
export async function run(command : string, args : string[]) : Promise<string> {
    const { stdout } = await execFileAsync(command, args, {
        maxBuffer: MAX_BUFFER,
        env: {
            ...process.env,
            LC_ALL: "C",
        },
    });
    return stdout;
}

/**
 * Inspect several objects, one JSON line per object
 */
async function inspectAll<T>(command : string[], ids : string[], format : string) : Promise<T[]> {
    if (ids.length === 0) {
        return [];
    }
    let stdout : string;
    try {
        stdout = await run("docker", [ ...command, "--format", format, ...ids ]);
    } catch (e) {
        // An object was removed in the meantime: the others are still printed
        const error = e as { stdout? : string, stderr? : string };
        if (!error.stdout?.trim() && !/no such/i.test(error.stderr ?? "")) {
            throw e;
        }
        stdout = error.stdout ?? "";
    }
    return splitLines(stdout).map((line) => JSON.parse(line));
}

function splitLines(text : string) : string[] {
    return text.split("\n").map((line) => line.trim()).filter((line) => line !== "");
}

/**
 * Short names like "nginx" and "docker.io/library/nginx:latest" are the same image
 */
export function normalizeImageName(name : string) : string {
    const result = name.replace(/^(index\.)?docker\.io\//, "").replace(/^library\//, "");
    const hasTag = result.includes("@") || result.slice(result.lastIndexOf("/") + 1).includes(":");
    return hasTag ? result : result + ":latest";
}

export async function getImageContainers() : Promise<ImageContainer[]> {
    const ids = splitLines(await run("docker", [ "ps", "-aq", "--no-trunc" ]));
    const list = await inspectAll<ImageContainer>(
        [ "container", "inspect" ],
        ids,
        "{\"name\":{{json .Name}},\"imageID\":{{json .Image}},\"imageName\":{{json .Config.Image}},"
        + "\"stackName\":{{json (index .Config.Labels \"com.docker.compose.project\")}}}"
    );
    return list.map((container) => ({
        ...container,
        name: container.name.replace(/^\//, ""),
        stackName: container.stackName || "",
    }));
}

/**
 * All images of this host, one entry per tag
 */
export async function getImageList() : Promise<DockerImage[]> {
    const command = [ "image", "ls", "-q", "--no-trunc" ];
    const ids = [ ...new Set((await Promise.all([
        run("docker", command),
        // Hidden by default since docker 29. Not "--all", which adds the intermediate images of builds.
        run("docker", [ ...command, "--filter", "dangling=true" ]),
    ])).flatMap(splitLines)) ];

    interface Inspected {
        id : string;
        tags : string[] | null;
        digests : string[] | null;
        size : number;
        created : string;
        arch : string;
    }
    const [ images, containers ] = await Promise.all([
        inspectAll<Inspected>(
            [ "image", "inspect" ],
            ids,
            "{\"id\":{{json .Id}},\"tags\":{{json .RepoTags}},\"digests\":{{json .RepoDigests}},"
            + "\"size\":{{json .Size}},\"created\":{{json .Created}},\"arch\":{{json .Architecture}}}"
        ),
        getImageContainers(),
    ]);

    const list : DockerImage[] = [];
    for (const image of images) {
        // An image pulled by digest has no tag
        const names : (string | null)[] = image.tags?.length ? image.tags : image.digests?.length ? image.digests.slice(0, 1) : [ null ];
        for (const name of names) {
            list.push({
                id: image.id,
                name,
                size: image.size,
                created: image.created,
                arch: image.arch,
                containers: containers
                    .filter((container) => container.imageID === image.id)
                    // With several tags, only the one the container was created from
                    .filter((container) => names.length === 1 || !names.includes(normalizeImageName(container.imageName))
                        || normalizeImageName(container.imageName) === name)
                    .map((container) => container.name)
                    .sort(),
            });
        }
    }
    return list.sort((a, b) => {
        if (a.name === null || b.name === null) {
            return Number(a.name === null) - Number(b.name === null);
        }
        return a.name.localeCompare(b.name);
    });
}

/**
 * @returns ID of the local image with this tag, or null
 */
export async function getImageID(name : string) : Promise<string | null> {
    try {
        return (await run("docker", [ "image", "inspect", "--format", "{{.Id}}", "--", name ])).trim();
    } catch (e) {
        if (/no such image/i.test((e as { stderr? : string }).stderr ?? "")) {
            return null;
        }
        throw e;
    }
}
