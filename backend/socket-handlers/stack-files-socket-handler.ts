import path from "path";
import { SocketHandler } from "../socket-handler.js";
import { DockgeServer } from "../dockge-server";
import { callbackError, callbackResult, checkRole, DockgeSocket, ValidationError } from "../util-server";
import { checkStackAccess } from "../stack-access";
import { hasRole, ROLE_ADMIN, ROLE_OPERATOR } from "../../common/roles";
import { createOneTimeToken } from "../one-time-link";
import { MAX_STACK_FILE_SIZE, StackFiles } from "../stack-files";
import { log } from "../log";

export const STACK_FILE_DOWNLOAD_LINK = "stack-file-download";
export const STACK_FILE_UPLOAD_LINK = "stack-file-upload";

export interface StackFileDownload {
    stackName : string;
    isAdmin : boolean;
    path : string;
}

export interface StackFileUpload {
    stackName : string;
    isAdmin : boolean;
    dir : string;
    fileName : string;
    overwrite : boolean;
    size : number;
}

/**
 * Files in the folder of a stack on this host. Operators can only access the stacks assigned to them,
 * and not the files listed in protected-files.ts.
 * Downloads and uploads are done via HTTP with one-time links, see routers/main-router.ts
 */
export class StackFilesSocketHandler extends SocketHandler {
    create(socket : DockgeSocket, server : DockgeServer) {

        const open = async (stackName : unknown) => {
            checkRole(socket, ROLE_OPERATOR);
            checkStackAccess(socket, "", stackName);
            return await StackFiles.open(server, stackName, isAdmin());
        };
        const isAdmin = () => hasRole(socket.userRole, ROLE_ADMIN);

        socket.on("listStackFiles", async (stackName : unknown, dir : unknown, callback : unknown) => {
            try {
                const files = await open(stackName);
                callbackResult({
                    ok: true,
                    ...await files.list(dir),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        socket.on("createStackFileDownload", async (stackName : unknown, filePath : unknown, callback : unknown) => {
            try {
                const files = await open(stackName);
                await (await files.openFile(filePath)).handle.close();

                const download : StackFileDownload = {
                    stackName: stackName as string,
                    isAdmin: isAdmin(),
                    path: filePath as string,
                };
                callbackResult({
                    ok: true,
                    url: "/api/stack-files/download/" + createOneTimeToken(STACK_FILE_DOWNLOAD_LINK, download),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        socket.on("createStackFileUpload", async (stackName : unknown, dir : unknown, fileName : unknown, size : unknown, overwrite : unknown, callback : unknown) => {
            try {
                const files = await open(stackName);

                if (typeof(size) !== "number" || !Number.isInteger(size) || size < 0) {
                    throw new ValidationError("Size must be a number");
                }
                if (size > MAX_STACK_FILE_SIZE) {
                    throw new ValidationError("stackFileTooLarge");
                }
                await files.checkUpload(dir, fileName, overwrite === true);

                const upload : StackFileUpload = {
                    stackName: stackName as string,
                    isAdmin: isAdmin(),
                    dir: dir as string,
                    fileName: fileName as string,
                    overwrite: overwrite === true,
                    size,
                };
                log.info("stack-files", `User ${socket.userID} uploads ${path.posix.join(upload.dir, upload.fileName)} to ${upload.stackName}`);
                callbackResult({
                    ok: true,
                    url: "/api/stack-files/upload/" + createOneTimeToken(STACK_FILE_UPLOAD_LINK, upload),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        socket.on("createStackDirectory", async (stackName : unknown, dir : unknown, name : unknown, callback : unknown) => {
            try {
                const files = await open(stackName);
                await files.createDirectory(dir, name);
                callbackResult({
                    ok: true,
                    msg: "directoryCreated",
                    msgi18n: true,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        socket.on("deleteStackFile", async (stackName : unknown, filePath : unknown, callback : unknown) => {
            try {
                const files = await open(stackName);
                await files.delete(filePath);
                log.info("stack-files", `User ${socket.userID} deleted ${filePath} of ${stackName}`);
                callbackResult({
                    ok: true,
                    msg: "fileDeleted",
                    msgi18n: true,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });
    }
}
