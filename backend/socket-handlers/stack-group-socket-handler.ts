import { SocketHandler } from "../socket-handler.js";
import { DockgeServer } from "../dockge-server";
import { log } from "../log";
import { callbackError, callbackResult, checkAdmin, checkRole, DockgeSocket, ValidationError } from "../util-server";
import { ROLE_OPERATOR } from "../../common/roles";
import { deleteStackGroup, GROUP_ACTIONS, GroupAction, runStackGroupAction, saveStackGroup } from "../stack-groups";

/**
 * Groups of stacks: an admin creates them, operators use them for the stacks assigned to them.
 * The list of the groups is sent together with the stack list, see DockgeServer.sendStackList()
 */
export class StackGroupSocketHandler extends SocketHandler {
    create(socket : DockgeSocket, server : DockgeServer) {

        socket.on("saveStackGroup", async (id : unknown, name : unknown, stackNames : unknown, callback : unknown) => {
            try {
                checkAdmin(socket);
                if (id !== null && !Number.isInteger(id)) {
                    throw new ValidationError("groupNotFound");
                }
                if (typeof(name) !== "string") {
                    throw new ValidationError("invalidGroupName");
                }
                if (!Array.isArray(stackNames) || !stackNames.every((stackName) => typeof(stackName) === "string")) {
                    throw new ValidationError("Stack names must be an array of strings");
                }

                const groupID = await saveStackGroup(server, id as number | null, name, stackNames);
                log.info("stack-groups", `User ${socket.userID} saved group ${groupID}`);
                await server.sendStackList(true);

                callbackResult({
                    ok: true,
                    msg: "groupSaved",
                    msgi18n: true,
                    id: groupID,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        socket.on("deleteStackGroup", async (id : unknown, callback : unknown) => {
            try {
                checkAdmin(socket);
                await deleteStackGroup(this.getID(id));
                log.info("stack-groups", `User ${socket.userID} deleted group ${id}`);
                await server.sendStackList(true);

                callbackResult({
                    ok: true,
                    msg: "groupDeleted",
                    msgi18n: true,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Emits "stackGroupProgress" after each stack, the callback gets the results of all stacks
        socket.on("runStackGroupAction", async (id : unknown, action : unknown, callback : unknown) => {
            try {
                checkRole(socket, ROLE_OPERATOR);
                const groupID = this.getID(id);
                if (!GROUP_ACTIONS.includes(action as GroupAction)) {
                    throw new ValidationError("Invalid action");
                }

                log.info("stack-groups", `User ${socket.userID} runs ${action} for group ${groupID}`);
                const results = await runStackGroupAction(server, socket, groupID, action as GroupAction, (result) => {
                    socket.emit("stackGroupProgress", groupID, result);
                    server.sendStackList(true);
                });

                callbackResult({
                    ok: true,
                    results,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });
    }

    getID(id : unknown) : number {
        if (!Number.isInteger(id)) {
            throw new ValidationError("groupNotFound");
        }
        return id as number;
    }
}
