<template>
    <transition name="slide-fade" appear>
        <div>
            <h1 class="mb-3">{{ $t("stackGroups") }}</h1>
            <p class="text-secondary">{{ $t("stackGroupsDescription") }}</p>

            <button v-if="$root.isAdmin && !editing" class="btn btn-primary mb-3" @click="editGroup(null)">
                <font-awesome-icon icon="plus" class="me-1" />
                {{ $t("addStackGroup") }}
            </button>

            <!-- Editor (admin) -->
            <form v-if="editing" class="shadow-box big-padding mb-3" @submit.prevent="saveGroup">
                <div class="mb-3">
                    <label for="group-name" class="form-label">{{ $t("groupName") }}</label>
                    <input id="group-name" v-model="editing.name" type="text" class="form-control" maxlength="50" required>
                </div>
                <div class="mb-3">
                    <label class="form-label">{{ $t("groupStacks") }}</label>
                    <div v-if="selectableStacks.length === 0" class="form-text">{{ $t("groupNoStacksToAdd") }}</div>
                    <div v-for="stack in selectableStacks" :key="stack.name" class="form-check">
                        <input :id="'group-stack-' + stack.name" v-model="editing.stackNames" class="form-check-input" type="checkbox" :value="stack.name">
                        <label class="form-check-label" :for="'group-stack-' + stack.name">
                            {{ stack.name }}
                            <span v-if="otherGroupName(stack)" class="text-secondary small ms-1">{{ $t("groupMoveHint", [ otherGroupName(stack) ]) }}</span>
                        </label>
                    </div>
                </div>
                <button type="submit" class="btn btn-primary me-2" :disabled="processing">
                    <font-awesome-icon icon="save" class="me-1" />
                    {{ $t("Save") }}
                </button>
                <button type="button" class="btn btn-normal" :disabled="processing" @click="editing = null">{{ $t("cancel") }}</button>
            </form>

            <template v-else>
                <div v-if="groups.length === 0" class="shadow-box big-padding text-secondary">
                    {{ $root.isAdmin ? $t("noStackGroupsAdmin") : $t("noStackGroups") }}
                </div>

                <div v-for="group in groups" :key="group.id" class="shadow-box big-padding mb-3">
                    <div class="d-flex flex-wrap align-items-center gap-2 mb-3">
                        <h5 class="mb-0 me-2 group-name">{{ group.name }}</h5>
                        <span class="text-secondary">{{ $t("groupRunningCount", [ group.running, group.stacks.length ]) }}</span>
                    </div>

                    <div v-if="group.stacks.length === 0" class="text-secondary mb-3">{{ $t("groupEmpty") }}</div>
                    <div v-for="stack in group.stacks" :key="stack.name" class="mb-2 d-flex align-items-center">
                        <Uptime :stack="stack" :fixed-width="true" class="me-2" />
                        <router-link :to="'/compose/' + stack.name" class="group-name">{{ stack.name }}</router-link>
                    </div>

                    <div class="d-flex flex-wrap gap-2 mt-3">
                        <template v-if="group.stacks.length > 0 && $root.canOperate">
                            <button v-for="(item, action) in actions" :key="action" class="btn btn-normal" :disabled="run?.running" @click="showAction(group, action)">
                                <font-awesome-icon :icon="item.icon" class="me-1" />
                                {{ $t(item.label) }}
                            </button>
                        </template>
                        <template v-if="$root.isAdmin">
                            <button class="btn btn-normal" @click="editGroup(group)">
                                <font-awesome-icon icon="pen" class="me-1" />
                                {{ $t("editStack") }}
                            </button>
                            <button class="btn btn-danger" @click="deleteTarget = group; showDelete = true">
                                <font-awesome-icon icon="trash" class="me-1" />
                                {{ $t("Delete") }}
                            </button>
                        </template>
                    </div>
                </div>
            </template>

            <!-- Confirmation, then progress and results of an action -->
            <BModal v-model="showRun" :title="run ? $t('groupActionTitle', [ $t(actions[run.action].label), run.name ]) : ''">
                <template v-if="run">
                    <p>{{ $t(actions[run.action].message) }}</p>
                    <div v-for="stackName in run.stackNames" :key="stackName" class="mb-2">
                        <font-awesome-icon v-if="run.started" v-bind="resultIcon(stackName)" fixed-width class="me-2" />
                        <span class="group-name">{{ stackName }}</span>
                        <div v-if="run.results[stackName]" class="small ms-4" :class="run.results[stackName].status === 'failed' ? 'text-danger' : 'text-secondary'">
                            {{ $t(run.results[stackName].msg) }}
                            <div v-if="run.results[stackName].detail" class="detail">{{ run.results[stackName].detail }}</div>
                        </div>
                    </div>
                    <div v-if="run.running" class="text-secondary mt-3">{{ $t("groupActionBackground") }}</div>
                </template>
                <template #footer>
                    <button class="btn btn-normal" @click="showRun = false">{{ run?.started ? $t("close") : $t("cancel") }}</button>
                    <button v-if="run && !run.started" class="btn" :class="run.action === 'stop' ? 'btn-danger' : 'btn-primary'" @click="runAction">
                        {{ $t(actions[run.action].label) }}
                    </button>
                </template>
            </BModal>

            <BModal v-model="showDelete" :cancelTitle="$t('cancel')" :okTitle="$t('Delete')" okVariant="danger" @ok="deleteGroup">
                {{ $t("deleteGroupMsg", [ deleteTarget?.name ]) }}
            </BModal>
        </div>
    </transition>
</template>

<script>
import { BModal } from "bootstrap-vue-next";
import Uptime from "../components/Uptime.vue";
import { RUNNING } from "../../../common/util-common";

export default {
    components: {
        BModal,
        Uptime,
    },
    data() {
        return {
            processing: false,
            editing: null,
            deleteTarget: null,
            showDelete: false,
            showRun: false,
            // { groupID, name, action, stackNames, results: { stackName: result }, started, running }
            run: null,
            actions: {
                start: {
                    label: "startStack",
                    icon: "play",
                    message: "groupStartMsg",
                },
                restart: {
                    label: "restartStack",
                    icon: "rotate",
                    message: "groupRestartMsg",
                },
                update: {
                    label: "updateStack",
                    icon: "cloud-arrow-down",
                    message: "groupUpdateMsg",
                },
                stop: {
                    label: "stopStack",
                    icon: "stop",
                    message: "groupStopMsg",
                },
            },
        };
    },
    computed: {
        localStacks() {
            return Object.values(this.$root.stackList).sort((a, b) => a.name.localeCompare(b.name));
        },

        // Stacks without a folder cannot be started or stopped by Dockge
        selectableStacks() {
            return this.localStacks.filter((stack) => stack.isManagedByDockge);
        },

        groups() {
            return this.$root.stackGroupList.map((group) => {
                const stacks = this.localStacks.filter((stack) => stack.groupID === group.id);
                return {
                    ...group,
                    stacks,
                    running: stacks.filter((stack) => stack.status === RUNNING).length,
                };
            });
        },
    },
    watch: {
        "$root.socketIO.connected"(connected) {
            // The result will not arrive any more, the server finishes the action by itself
            if (!connected && this.run?.running) {
                this.run.running = false;
                this.showRun = false;
            }
        },
    },
    mounted() {
        this.$root.getSocket().on("stackGroupProgress", this.onProgress);
    },
    beforeUnmount() {
        this.$root.getSocket().off("stackGroupProgress", this.onProgress);
    },
    methods: {
        otherGroupName(stack) {
            if (stack.groupID === undefined || stack.groupID === this.editing.id) {
                return "";
            }
            return this.$root.stackGroupList.find((group) => group.id === stack.groupID)?.name ?? "";
        },

        editGroup(group) {
            this.editing = {
                id: group?.id ?? null,
                name: group?.name ?? "",
                stackNames: group?.stacks.map((stack) => stack.name) ?? [],
            };
            window.scrollTo(0, 0);
        },

        saveGroup() {
            this.processing = true;
            this.$root.getSocket().emit("saveStackGroup", this.editing.id, this.editing.name, this.editing.stackNames, (res) => {
                this.processing = false;
                this.$root.toastRes(res);
                if (res.ok) {
                    this.editing = null;
                }
            });
        },

        deleteGroup() {
            this.$root.getSocket().emit("deleteStackGroup", this.deleteTarget.id, (res) => {
                this.$root.toastRes(res);
            });
        },

        showAction(group, action) {
            this.run = {
                groupID: group.id,
                name: group.name,
                action,
                stackNames: group.stacks.map((stack) => stack.name),
                results: {},
                started: false,
                running: false,
            };
            this.showRun = true;
        },

        runAction() {
            const run = this.run;
            run.started = true;
            run.running = true;

            this.$root.getSocket().emit("runStackGroupAction", run.groupID, run.action, (res) => {
                run.running = false;
                if (!res.ok) {
                    this.showRun = false;
                    this.$root.toastRes(res);
                    return;
                }

                for (const result of res.results) {
                    run.results[result.stackName] = result;
                }
                const count = (status) => res.results.filter((result) => result.status === status).length;
                const msg = this.$t("groupActionDone", [ run.name, count("ok"), count("skipped"), count("failed") ]);
                if (count("failed") > 0) {
                    this.$root.toastError(msg);
                } else {
                    this.$root.toastSuccess(msg);
                }
            });
        },

        onProgress(groupID, result) {
            if (this.run?.running && this.run.groupID === groupID) {
                this.run.results[result.stackName] = result;
            }
        },

        resultIcon(stackName) {
            switch (this.run.results[stackName]?.status) {
                case "ok":
                    return {
                        icon: "check-circle",
                        class: "text-primary",
                    };
                case "failed":
                    return {
                        icon: "times-circle",
                        class: "text-danger",
                    };
                case "skipped":
                    return {
                        icon: "info-circle",
                        class: "text-secondary",
                    };
                default:
                    return {
                        icon: this.run.running ? "spinner" : "info-circle",
                        spin: this.run.running,
                        class: "text-secondary",
                    };
            }
        },
    },
};
</script>

<style scoped lang="scss">
.group-name {
    overflow-wrap: anywhere;
}

.detail {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
}
</style>
