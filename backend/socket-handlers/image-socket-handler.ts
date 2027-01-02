import { SocketHandler } from "../socket-handler.js";
import { DockgeServer } from "../dockge-server";
import { callbackError, callbackResult, checkAdmin, DockgeSocket, ValidationError } from "../util-server";
import { checkImageExists, createDownloadToken, validateImageName } from "../image-download";
import { checkUploadSpace, discardImageUpload, IMAGE_UPLOAD_LINK, ImageUploadRequest, loadImageUpload } from "../image-upload";
import { getImageList } from "../images";
import { createOneTimeToken } from "../one-time-link";
import { log } from "../log";

/**
 * Images of this host (admin only: images may contain private code or secrets, and a loaded image can replace the one of any stack)
 */
export class ImageSocketHandler extends SocketHandler {
    create(socket : DockgeSocket, server : DockgeServer) {

        socket.on("listImages", async (callback : unknown) => {
            try {
                checkAdmin(socket);
                callbackResult({
                    ok: true,
                    images: await getImageList(),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Create a one-time link for downloading an image
        socket.on("createImageDownload", async (image : unknown, callback : unknown) => {
            try {
                checkAdmin(socket);
                const imageName = validateImageName(image);
                await checkImageExists(imageName);

                callbackResult({
                    ok: true,
                    url: "/api/image-download/" + createDownloadToken(imageName),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Create a one-time link for uploading an archive. It is only loaded by "loadImageUpload".
        socket.on("createImageUpload", async (fileName : unknown, size : unknown, callback : unknown) => {
            try {
                checkAdmin(socket);
                if (typeof(fileName) !== "string" || fileName.length > 255) {
                    throw new ValidationError("File name must be a string");
                }
                if (typeof(size) !== "number" || !Number.isSafeInteger(size) || size <= 0) {
                    throw new ValidationError("invalidImageArchive");
                }
                await checkUploadSpace(size);

                const upload : ImageUploadRequest = {
                    fileName,
                    size,
                };
                log.info("image-upload", `User ${socket.userID} uploads ${JSON.stringify(fileName)} (${size} bytes)`);
                callbackResult({
                    ok: true,
                    url: "/api/image-upload/" + createOneTimeToken(IMAGE_UPLOAD_LINK, upload),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        socket.on("loadImageUpload", async (id : unknown, callback : unknown) => {
            try {
                checkAdmin(socket);
                const images = await loadImageUpload(id);
                log.info("image-upload", `User ${socket.userID} loaded ${images.join(", ")}`);
                callbackResult({
                    ok: true,
                    images,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        socket.on("discardImageUpload", async (id : unknown, callback : unknown) => {
            try {
                checkAdmin(socket);
                await discardImageUpload(id);
                callbackResult({
                    ok: true,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });
    }
}
