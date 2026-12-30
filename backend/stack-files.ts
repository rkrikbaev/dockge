import fs, { promises as fsAsync } from "fs";
import path from "path";
import { randomBytes } from "crypto";
import { Readable, Transform } from "stream";
import { pipeline } from "stream/promises";
import { DockgeServer } from "./dockge-server";
import { ValidationError } from "./util-server";
import { FileEntry, MAX_LIST_ENTRIES } from "./container-files";
import { ProtectedFiles } from "./protected-files";

/**
 * Browse, download, upload and delete files in the folder of a stack
 *
 * Paths are absolute from the view of the user, "/" is the stack folder. Symbolic links are resolved, and everything
 * outside the stack folder is refused, because a container can create links in a mounted folder.
 */

export const MAX_STACK_FILE_SIZE = 100 * 1024 * 1024;     // 100 MiB

export interface StackFileEntry extends FileEntry {
    // Not accessible for the user
    isProtected : boolean;
}

function isErrorCode(e : unknown, ...codeList : string[]) : boolean {
    return codeList.includes((e as NodeJS.ErrnoException)?.code ?? "");
}

export class StackFiles {

    private constructor(
        // Real path of the stack folder
        private root : string,
        // Undefined for an admin
        private protectedFiles : ProtectedFiles | undefined,
        // Folder with the database of Dockge, it may be inside a stack folder
        private dataDir : fs.Stats,
    ) {
    }

    static async open(server : DockgeServer, stackName : unknown, isAdmin : boolean) : Promise<StackFiles> {
        if (typeof(stackName) !== "string" || stackName === "" || stackName === "." || stackName === ".." || /[/\\\0]/.test(stackName)) {
            throw new ValidationError("Stack not found");
        }

        let root : string;
        try {
            root = await fsAsync.realpath(path.join(server.stacksDir, stackName));
            if (!(await fsAsync.stat(root)).isDirectory()) {
                throw new ValidationError("Stack not found");
            }
        } catch (e) {
            throw new ValidationError("Stack not found");
        }

        return new StackFiles(
            root,
            isAdmin ? undefined : await ProtectedFiles.load(root, server.stacksDir),
            await fsAsync.stat(server.config.dataDir),
        );
    }

    async list(dir : unknown) : Promise<{ path : string, entries : StackFileEntry[], truncated : boolean }> {
        const dirPath = await this.resolve(dir);

        let nameList : string[];
        try {
            nameList = await fsAsync.readdir(dirPath);
        } catch (e) {
            throw new ValidationError("directoryNotFound");
        }

        const entries : StackFileEntry[] = [];
        for (const name of nameList.slice(0, MAX_LIST_ENTRIES)) {
            const file = path.join(dirPath, name);
            try {
                const stat = await fsAsync.lstat(file);
                const target = stat.isSymbolicLink() ? await fsAsync.stat(file).catch(() => stat) : stat;
                entries.push({
                    name,
                    isDirectory: target.isDirectory(),
                    isSymlink: stat.isSymbolicLink(),
                    size: stat.size,
                    mtime: Math.floor(stat.mtimeMs / 1000),
                    isProtected: this.isProtected(file) || this.isDataDir(target),
                });
            } catch (e) {
                // Deleted in the meantime
            }
        }

        // Directories first, then by name
        entries.sort((a, b) => {
            if (a.isDirectory !== b.isDirectory) {
                return a.isDirectory ? -1 : 1;
            }
            return a.name.localeCompare(b.name);
        });

        return {
            path: this.toUserPath(dirPath),
            entries,
            truncated: nameList.length > MAX_LIST_ENTRIES,
        };
    }

    /**
     * Open a file for reading. The caller must close it.
     */
    async openFile(file : unknown) : Promise<{ handle : fsAsync.FileHandle, size : number }> {
        const filePath = await this.resolve(file);
        let handle : fsAsync.FileHandle;
        try {
            // The path is already resolved, so a link was created in the meantime. Do not wait for the writer of a named pipe.
            handle = await fsAsync.open(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        } catch (e) {
            throw new ValidationError("fileNotFound");
        }

        const stat = await handle.stat();
        if (!stat.isFile()) {
            await handle.close();
            throw new ValidationError("notRegularFile");
        }
        return {
            handle,
            size: stat.size,
        };
    }

    /**
     * Check if a file can be uploaded
     * @returns Absolute path of the target
     */
    async checkUpload(dir : unknown, fileName : unknown, overwrite : boolean) : Promise<string> {
        const target = await this.resolveNew(dir, fileName);
        const stat = await this.lstat(target);
        if (stat && !stat.isFile()) {
            // Also for a link: it is not clear if the link or its target should be replaced
            throw new ValidationError("notRegularFile");
        }
        if (stat && !overwrite) {
            throw new ValidationError("fileExists");
        }
        return target;
    }

    /**
     * Write a file completely or not at all. The mode and the owner of a replaced file are kept.
     */
    async upload(dir : unknown, fileName : unknown, overwrite : boolean, size : number, source : Readable) {
        const target = await this.checkUpload(dir, fileName, overwrite);
        const temp = path.join(path.dirname(target), `.dockge-upload-${randomBytes(8).toString("hex")}`);

        let received = 0;
        const counter = new Transform({
            transform(chunk : Buffer, _encoding, callback) {
                received += chunk.length;
                callback(received > size ? new Error("uploadFailed") : null, chunk);
            },
        });

        try {
            await pipeline(source, counter, fs.createWriteStream(temp, {
                flags: "wx",
                mode: 0o600,
            }));
            if (received !== size) {
                throw new Error("uploadFailed");
            }

            // The upload may have taken a while
            await this.checkUpload(dir, fileName, overwrite);
            const old = await this.lstat(target);
            if (old) {
                await fsAsync.chown(temp, old.uid, old.gid);
            } else {
                await this.applyOwner(temp);
            }
            // After chown, which may reset some bits
            await fsAsync.chmod(temp, old ? old.mode & 0o7777 : 0o644);
            await fsAsync.rename(temp, target);
        } catch (e) {
            await fsAsync.rm(temp, { force: true });
            throw e;
        }
    }

    async createDirectory(dir : unknown, name : unknown) {
        const target = await this.resolveNew(dir, name);
        try {
            await fsAsync.mkdir(target);
        } catch (e) {
            throw isErrorCode(e, "EEXIST") ? new ValidationError("fileExists") : e;
        }
        await this.applyOwner(target);
    }

    /**
     * Delete a file, a link (not its target) or an empty directory
     */
    async delete(file : unknown) {
        const userPath = this.normalize(file);
        if (userPath === "/") {
            throw new ValidationError("invalidPath");
        }
        const target = await this.resolveNew(path.posix.dirname(userPath), path.posix.basename(userPath));
        const stat = await this.lstat(target);
        if (!stat) {
            throw new ValidationError("fileNotFound");
        }

        if (!stat.isDirectory()) {
            await fsAsync.unlink(target);
            return;
        }
        this.checkDataDir(stat);
        try {
            await fsAsync.rmdir(target);
        } catch (e) {
            throw isErrorCode(e, "ENOTEMPTY", "EEXIST") ? new ValidationError("directoryNotEmpty") : e;
        }
    }

    private normalize(userPath : unknown) : string {
        if (typeof(userPath) !== "string" || !userPath.startsWith("/") || userPath.includes("\0") || userPath.length > 4096) {
            throw new ValidationError("invalidPath");
        }
        // Also removes ".." at the beginning
        const result = path.posix.normalize(userPath);
        return result.length > 1 ? result.replace(/\/$/, "") : result;
    }

    private toUserPath(realPath : string) : string {
        return "/" + path.relative(this.root, realPath).split(path.sep).join("/");
    }

    /**
     * Real path of an existing file or directory which the user can access
     */
    private async resolve(userPath : unknown) : Promise<string> {
        const requested = path.join(this.root, this.normalize(userPath));
        let realPath : string;
        try {
            realPath = await fsAsync.realpath(requested);
        } catch (e) {
            throw new ValidationError("fileNotFound");
        }

        const relative = path.relative(this.root, realPath);
        if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
            throw new ValidationError("pathOutsideStack");
        }
        if (this.isProtected(requested) || this.isProtected(realPath)) {
            throw new ValidationError("fileProtected");
        }

        // Every directory between the stack folder and the file
        let current = this.root;
        this.checkDataDir(await fsAsync.stat(current));
        for (const part of relative.split(path.sep)) {
            current = path.join(current, part);
            this.checkDataDir(await fsAsync.stat(current));
        }
        return realPath;
    }

    /**
     * Absolute path of a direct child of an existing directory. The child may not exist, and is not resolved if it is a link.
     */
    private async resolveNew(dir : unknown, name : unknown) : Promise<string> {
        if (typeof(name) !== "string" || name === "" || name === "." || name === ".." || /[/\\\0]/.test(name) || Buffer.byteLength(name) > 255) {
            throw new ValidationError("invalidStackFileName");
        }
        const dirPath = await this.resolve(dir);
        if (!(await fsAsync.stat(dirPath)).isDirectory()) {
            throw new ValidationError("directoryNotFound");
        }
        const target = path.join(dirPath, name);
        if (this.isProtected(target)) {
            throw new ValidationError("fileProtected");
        }
        return target;
    }

    private isProtected(absolutePath : string) : boolean {
        return this.protectedFiles?.has(absolutePath) ?? false;
    }

    /**
     * Compared by inode, because the paths differ if Dockge runs in a container
     */
    private isDataDir(stat : fs.Stats) : boolean {
        return this.protectedFiles !== undefined && stat.dev === this.dataDir.dev && stat.ino === this.dataDir.ino;
    }

    private checkDataDir(stat : fs.Stats) {
        if (this.isDataDir(stat)) {
            throw new ValidationError("fileProtected");
        }
    }

    private async lstat(file : string) : Promise<fs.Stats | undefined> {
        try {
            return await fsAsync.lstat(file);
        } catch (e) {
            if (isErrorCode(e, "ENOENT")) {
                return undefined;
            }
            throw e;
        }
    }

    /**
     * Same as for compose.yaml, see Stack.save()
     */
    private async applyOwner(file : string) {
        if (process.env.PUID && process.env.PGID) {
            await fsAsync.lchown(file, Number(process.env.PUID), Number(process.env.PGID));
        }
    }
}
