import { R } from "redbean-node";
import { Knex } from "knex";
import { DockgeServer } from "./dockge-server";
import { DockgeSocket, ValidationError } from "./util-server";
import { log } from "./log";
import { Stack } from "./stack";
import { Terminal } from "./terminal";
import { canAccessStack } from "./stack-access";
import { hasRole, ROLE_OPERATOR } from "../common/roles";
import { getComposeTerminalName, RUNNING } from "../common/util-common";

/**
 * Groups of stacks
 *
 * A group is only a name and a list of local stacks: it does not change the folders or compose files,
 * and it does not give access to a stack. A stack is in one group at most.
 */

export const MAX_GROUP_NAME_LENGTH = 50;

// Stacks of a group processed at the same time
const CONCURRENCY = 3;

export const GROUP_ACTIONS = [ "start", "stop", "restart", "update" ] as const;
export type GroupAction = typeof GROUP_ACTIONS[number];

export interface StackGroup {
    id : number;
    name : string;
}

export interface GroupActionResult {
    stackName : string;
    status : "ok" | "skipped" | "failed";
    // Translation key
    msg : string;
    // Reason of a failure
    detail? : string;
}

// Groups with a running action
const busyGroups = new Set<number>();

export async function getStackGroups() : Promise<StackGroup[]> {
    const rows : StackGroup[] = await R.knex("stack_group").select("id", "name");
    return rows.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * @returns stackName => group ID
 */
export async function getStackGroupMap() : Promise<Map<string, number>> {
    const rows = await R.knex("stack_group_member").select("stack_name", "group_id");
    return new Map(rows.map((row : { stack_name : string, group_id : number }) => [ row.stack_name, row.group_id ]));
}

/**
 * Create a group (id null) or change the name and the stacks of a group.
 * Stacks of another group are moved to this one.
 * @returns ID of the group
 */
export async function saveStackGroup(server : DockgeServer, id : number | null, rawName : string, stackNames : string[]) : Promise<number> {
    const name = rawName.trim();
    if (name === "" || name.length > MAX_GROUP_NAME_LENGTH) {
        throw new ValidationError("invalidGroupName");
    }

    const groups = await getStackGroups();
    if (id !== null && !groups.some((group) => group.id === id)) {
        throw new ValidationError("groupNotFound");
    }
    // Compared here, because sqlite only ignores the case of latin letters
    if (groups.some((group) => group.id !== id && group.name.toLowerCase() === name.toLowerCase())) {
        throw new ValidationError("groupNameAlreadyExists");
    }

    // Only the stacks with a folder can be started and stopped by Dockge
    const stackList = await Stack.getStackList(server);
    const members = [ ...new Set(stackNames) ].filter((stackName) => stackList.get(stackName)?.isManagedByDockge);

    return await R.knex.transaction(async (trx : Knex.Transaction) => {
        let groupID = id;
        if (groupID === null) {
            [ groupID ] = await trx("stack_group").insert({ name });
        } else {
            await trx("stack_group").where("id", groupID).update({ name });
            await trx("stack_group_member").where("group_id", groupID).delete();
        }
        for (const stackName of members) {
            await trx("stack_group_member").where("stack_name", stackName).delete();
            await trx("stack_group_member").insert({
                group_id: groupID,
                stack_name: stackName,
            });
        }
        return groupID as number;
    });
}

/**
 * Delete a group, its stacks are kept
 */
export async function deleteStackGroup(id : number) {
    await R.knex.transaction(async (trx : Knex.Transaction) => {
        await trx("stack_group_member").where("group_id", id).delete();
        if (await trx("stack_group").where("id", id).delete() === 0) {
            throw new ValidationError("groupNotFound");
        }
    });
}

/**
 * Run an action for the stacks of a group the user has access to.
 * A failed stack does not stop the others.
 * @param onResult Called after each stack
 */
export async function runStackGroupAction(
    server : DockgeServer,
    socket : DockgeSocket,
    id : number,
    action : GroupAction,
    onResult : (result : GroupActionResult) => void
) : Promise<GroupActionResult[]> {
    if (!(await getStackGroups()).some((group) => group.id === id)) {
        throw new ValidationError("groupNotFound");
    }
    if (busyGroups.has(id)) {
        throw new ValidationError("groupBusy");
    }
    busyGroups.add(id);

    try {
        const stackList = await Stack.getStackList(server);
        const queue = [ ...await getStackGroupMap() ]
            .filter(([ stackName, groupID ]) => groupID === id && stackList.has(stackName) && canAccessStack(socket, "", stackName))
            .map(([ stackName ]) => stackName)
            .sort();
        if (queue.length === 0) {
            throw new ValidationError("groupHasNoStacks");
        }

        const ownProject = (await Stack.getOwnService())?.project;
        const activeStacks = await Stack.getActiveStackNames();
        const results : GroupActionResult[] = [];

        const worker = async () => {
            for (let stackName = queue.shift(); stackName !== undefined; stackName = queue.shift()) {
                const result = await runForStack(server, socket, stackName, action, ownProject, activeStacks);
                results.push(result);
                onResult(result);
            }
        };
        await Promise.all(Array.from({ length: CONCURRENCY }, worker));

        return results.sort((a, b) => a.stackName.localeCompare(b.stackName));
    } finally {
        busyGroups.delete(id);
    }
}

async function runForStack(
    server : DockgeServer,
    socket : DockgeSocket,
    stackName : string,
    action : GroupAction,
    ownProject : string | undefined,
    activeStacks : Set<string>
) : Promise<GroupActionResult> {
    const skipped = (msg : string) : GroupActionResult => ({
        stackName,
        status: "skipped",
        msg,
    });

    try {
        // The role or the access may have been changed while the previous stacks were processed
        if (!hasRole(socket.userRole, ROLE_OPERATOR) || !canAccessStack(socket, "", stackName)) {
            return skipped("permissionDenied");
        }
        // Dockge would be killed in the middle of the action
        if (stackName === ownProject) {
            return skipped("groupSkippedDockge");
        }

        const stack = await Stack.getStack(server, stackName);
        if (!stack.isManagedByDockge) {
            return skipped("groupSkippedNotManaged");
        }

        if (action === "start") {
            await stack.updateStatus();
            if (stack.status === RUNNING) {
                return skipped("groupSkippedRunning");
            }
            await stack.start(socket);
        } else if (action === "update") {
            await stack.update(socket);
        } else if (!activeStacks.has(stackName)) {
            // "docker compose restart" would start a stack that was stopped on purpose
            return skipped("groupSkippedStopped");
        } else if (action === "stop") {
            await stack.stop(socket);
        } else {
            await stack.restart(socket);
        }

        return {
            stackName,
            status: "ok",
            msg: {
                start: "Started",
                stop: "Stopped",
                restart: "Restarted",
                update: "Updated",
            }[action],
        };
    } catch (e) {
        log.warn("stack-groups", `Failed to ${action} ${stackName}: ${e}`);
        // Terminal.exec rejects with a string if another command of the stack is running
        if (!(e instanceof Error)) {
            return {
                stackName,
                status: "failed",
                msg: "groupStackBusy",
            };
        }
        return {
            stackName,
            status: "failed",
            msg: "groupStackFailed",
            detail: Terminal.takeFailedOutput(getComposeTerminalName(socket.endpoint, stackName)) || e.message,
        };
    }
}
