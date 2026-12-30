import fs, { promises as fsAsync } from "fs";
import path from "path";
import yaml from "yaml";
import dotenv from "dotenv";
import { acceptedComposeFileNames, envsubst, LooseObject } from "../common/util-common";
import { log } from "./log";

/**
 * Files of a stack folder which only an admin can read, replace or delete
 *
 * Docker compose runs on the host with full access to docker, so whoever can write a file read by compose controls the host.
 * Protected are therefore:
 * - the compose files, including the names compose picks up by itself (compose.override.yaml, ...) even if they do not exist yet
 * - the files they load: "include", "extends" and COMPOSE_FILE
 * - the files with secrets: .env files, "env_file" and the files of "secrets"
 */

const COMPOSE_FILE_NAMES = new Set([
    ...acceptedComposeFileNames,
    "compose.override.yaml",
    "compose.override.yml",
    "docker-compose.override.yaml",
    "docker-compose.override.yml",
]);

export class ProtectedFiles {
    // Absolute paths in lower case, as the file system may be case-insensitive
    private pathSet = new Set<string>();
    private visited = new Set<string>();
    private env : LooseObject = {};

    // A compose file cannot be understood completely, so any YAML file may be a part of it
    private protectAllYAML = false;

    private constructor(private root : string) {
    }

    /**
     * @param root Real path of the stack folder
     * @param stacksDir Folder with global.env
     */
    static async load(root : string, stacksDir : string) : Promise<ProtectedFiles> {
        const result = new ProtectedFiles(root);

        for (const file of [ path.join(stacksDir, "global.env"), path.join(root, ".env") ]) {
            try {
                Object.assign(result.env, dotenv.parse(await fsAsync.readFile(file)));
            } catch (e) {
                if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
                    result.protectAllYAML = true;
                }
            }
        }
        // The environment of Dockge is passed to docker compose and has priority
        Object.assign(result.env, process.env);

        for (const name of COMPOSE_FILE_NAMES) {
            await result.addComposeFile(name, root);
        }
        for (const name of (result.env.COMPOSE_FILE ?? "").split(/[:;,]/)) {
            if (name) {
                await result.addComposeFile(name, root);
            }
        }
        return result;
    }

    has(absolutePath : string) : boolean {
        const name = path.basename(absolutePath).toLowerCase();

        if (name === ".env" || name.startsWith(".env.") || name.endsWith(".env")) {
            return true;
        }
        if (this.protectAllYAML && /\.ya?ml$/.test(name)) {
            return true;
        }
        return this.pathSet.has(absolutePath.toLowerCase());
    }

    /**
     * Protect a file named in a compose file
     * @returns The possible absolute paths. Depending on the option, compose resolves it from the file or from the project folder.
     */
    private add(value : unknown, dir : string) : string[] {
        if (typeof(value) !== "string" || value === "") {
            return [];
        }

        let file = value;
        try {
            file = envsubst(value, this.env);
        } catch (e) {
            // Handled below, the variable is still there
        }
        if (file.includes("$")) {
            this.protectAllYAML = true;
            return [];
        }

        const list = [ ...new Set([ path.resolve(dir, file), path.resolve(this.root, file) ]) ];
        for (const item of list) {
            this.pathSet.add(item.toLowerCase());
            try {
                this.pathSet.add(fs.realpathSync(item).toLowerCase());
            } catch (e) {
                // Does not exist
            }
        }
        return list;
    }

    private async addComposeFile(value : unknown, dir : string) {
        for (const file of this.add(value, dir)) {
            if (this.visited.has(file)) {
                continue;
            }
            this.visited.add(file);

            let content : string;
            try {
                content = await fsAsync.readFile(file, "utf-8");
            } catch (e) {
                // Not existing, or a folder
                continue;
            }

            try {
                // Merge keys (<<) may contain any of the options below
                await this.addReferences(yaml.parse(content, { merge: true }), path.dirname(file));
            } catch (e) {
                log.warn("protected-files", `Unable to parse ${file}, all YAML files of the stack are protected`);
                this.protectAllYAML = true;
            }
        }
    }

    private async addReferences(config : LooseObject | null, dir : string) {
        for (const include of toList(config?.include)) {
            const item = typeof(include) === "string" ? { path: include } : include as LooseObject;
            for (const file of toList(item?.path)) {
                await this.addComposeFile(file, dir);
            }
            this.addEnvFiles(item?.env_file, dir);
        }

        for (const service of Object.values(config?.services ?? {}) as LooseObject[]) {
            await this.addComposeFile(service?.extends?.file, dir);
            this.addEnvFiles(service?.env_file, dir);
        }

        for (const secret of Object.values(config?.secrets ?? {}) as LooseObject[]) {
            this.add(secret?.file, dir);
        }
    }

    private addEnvFiles(value : unknown, dir : string) {
        for (const item of toList(value)) {
            this.add(typeof(item) === "string" ? item : (item as LooseObject)?.path, dir);
        }
    }
}

function toList(value : unknown) : unknown[] {
    if (value === undefined || value === null) {
        return [];
    }
    return Array.isArray(value) ? value : [ value ];
}
