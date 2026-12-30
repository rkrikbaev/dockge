<template>
    <transition name="slide-fade" appear>
        <div>
            <h1 class="mb-3">
                {{ $t("containerFiles") }} -
                <template v-if="isStackFolder"><router-link :to="'/compose/' + stackName">{{ stackName }}</router-link></template>
                <template v-else>{{ serviceName }} ({{ stackName }})</template>
            </h1>
            <div v-if="isStackFolder" class="small text-secondary mb-3">{{ $t("stackFilesDescription") }}</div>

            <!-- Toolbar -->
            <div class="d-flex flex-wrap gap-2 mb-3">
                <button class="btn btn-normal" :title="$t('parentDirectory')" :disabled="loading || currentPath === '/'" @click="openPath(parentPath)">
                    <font-awesome-icon icon="arrow-up" />
                </button>
                <button class="btn btn-normal" :title="$t('refresh')" :disabled="loading" @click="openPath(currentPath)">
                    <font-awesome-icon icon="rotate" :spin="loading" />
                </button>
                <form class="flex-grow-1 path-form" @submit.prevent="openPath(pathInput)">
                    <input v-model="pathInput" class="form-control" spellcheck="false" />
                </form>
                <button class="btn btn-primary" :disabled="loading || uploading" @click="$refs.uploadFile.click()">
                    <font-awesome-icon icon="upload" class="me-1" />
                    {{ $t("uploadFiles") }}
                </button>
                <button v-if="isStackFolder" class="btn btn-normal" :disabled="loading || uploading" @click="showDirectoryDialog = true">
                    <font-awesome-icon icon="folder" class="me-1" />
                    {{ $t("newDirectory") }}
                </button>
                <input ref="uploadFile" type="file" class="d-none" multiple @change="uploadFiles">
            </div>

            <!-- Upload progress -->
            <div v-if="uploading" class="mb-3">
                <div class="small mb-1">{{ $t("uploadingFile", [ uploading.name, uploading.index, uploading.total ]) }}</div>
                <div class="progress">
                    <div class="progress-bar" :style="{ width: uploading.percent + '%' }">{{ uploading.percent }}%</div>
                </div>
            </div>

            <!-- File List -->
            <div class="shadow-box big-padding">
                <div v-if="error" class="text-danger">{{ error }}</div>
                <div v-else-if="!loading && entries.length === 0" class="text-secondary">{{ $t("emptyDirectory") }}</div>

                <div v-if="entries.length > 0" class="table-responsive">
                    <table class="table align-middle file-table mb-0">
                        <thead>
                            <tr>
                                <th>{{ $t("fileName") }}</th>
                                <th class="text-end">{{ $t("fileSize") }}</th>
                                <th>{{ $t("fileModified") }}</th>
                                <th></th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr v-for="entry in entries" :key="entry.name">
                                <td class="file-name">
                                    <font-awesome-icon :icon="entry.isDirectory ? 'folder' : 'file'" class="me-2 file-icon" :class="{ directory: entry.isDirectory }" />
                                    <a v-if="entry.isDirectory && !entry.isProtected" href="#" @click.prevent="openPath(join(currentPath, entry.name))">{{ entry.name }}</a>
                                    <span v-else>{{ entry.name }}</span>
                                    <font-awesome-icon v-if="entry.isSymlink" icon="link" class="ms-2 text-secondary" :title="$t('symlink')" />
                                </td>
                                <td class="text-end text-nowrap">{{ entry.isDirectory ? "" : formatSize(entry.size) }}</td>
                                <td class="text-nowrap">{{ formatTime(entry.mtime) }}</td>
                                <td v-if="entry.isProtected" class="text-end small text-secondary">{{ $t("adminOnly") }}</td>
                                <td v-else class="text-end text-nowrap">
                                    <button
                                        v-if="!isStackFolder || !entry.isDirectory"
                                        class="btn btn-sm btn-normal"
                                        :title="entry.isDirectory ? $t('downloadDirectory') : $t('downloadFile')"
                                        @click="download(entry)"
                                    >
                                        <font-awesome-icon icon="download" />
                                    </button>
                                    <button
                                        v-if="isStackFolder"
                                        class="btn btn-sm btn-danger ms-2"
                                        :title="$t('deleteFile')"
                                        @click="deleteEntry = entry"
                                    >
                                        <font-awesome-icon icon="trash" />
                                    </button>
                                </td>
                            </tr>
                        </tbody>
                    </table>
                </div>

                <div v-if="truncated" class="small text-secondary mt-2">{{ $t("directoryTruncated") }}</div>
            </div>

            <!-- Overwrite Dialog -->
            <BModal :model-value="overwriteFiles !== null" :cancelTitle="$t('cancel')" :okTitle="$t('uploadFiles')" okVariant="danger" @update:model-value="overwriteFiles = null" @ok="startUpload(overwriteFiles, true)">
                {{ $t("confirmOverwriteFiles", [ overwriteNames ]) }}
            </BModal>

            <!-- Delete Dialog -->
            <BModal :model-value="deleteEntry !== null" :cancelTitle="$t('cancel')" :okTitle="$t('deleteFile')" okVariant="danger" @update:model-value="deleteEntry = null" @ok="deleteFile(deleteEntry)">
                {{ $t("confirmDeleteFile", [ deleteEntry?.name ]) }}
            </BModal>

            <!-- New Directory Dialog -->
            <BModal v-model="showDirectoryDialog" :title="$t('newDirectory')" :cancelTitle="$t('cancel')" :okTitle="$t('createDirectory')" :okDisabled="directoryName.trim() === ''" @ok="createDirectory">
                <form @submit.prevent="createDirectory">
                    <input v-model="directoryName" class="form-control" :placeholder="$t('fileName')" spellcheck="false" />
                </form>
            </BModal>
        </div>
    </transition>
</template>

<script>
import dayjs from "dayjs";
import { BModal } from "bootstrap-vue-next";

export default {
    components: {
        BModal,
    },
    data() {
        return {
            currentPath: "/",
            pathInput: "/",
            entries: [],
            truncated: false,
            loading: false,
            error: "",
            uploading: null,
            // Files waiting for the overwrite confirmation
            overwriteFiles: null,
            deleteEntry: null,
            showDirectoryDialog: false,
            directoryName: "",
        };
    },
    computed: {
        stackName() {
            return this.$route.params.stackName;
        },
        serviceName() {
            return this.$route.params.serviceName;
        },
        /**
         * Files in the folder of the stack on the host, otherwise files of a container
         */
        isStackFolder() {
            return !this.serviceName;
        },
        overwriteNames() {
            return (this.overwriteFiles ?? [])
                .filter((file) => this.entries.some((entry) => entry.name === file.name))
                .map((file) => file.name)
                .join(", ");
        },
        parentPath() {
            const parts = this.currentPath.split("/").filter((part) => part !== "");
            parts.pop();
            return "/" + parts.join("/");
        },
    },
    watch: {
        // The socket may not be logged in yet after a page reload
        "$root.loggedIn"(loggedIn) {
            if (loggedIn) {
                this.openPath(this.currentPath);
            }
        },
    },
    mounted() {
        if (this.$root.loggedIn) {
            this.openPath(this.currentPath);
        }
    },
    methods: {
        join(dir, name) {
            return (dir.endsWith("/") ? dir : dir + "/") + name;
        },

        openPath(path) {
            this.loading = true;
            const request = this.isStackFolder
                ? [ "listStackFiles", this.stackName, path ]
                : [ "listContainerFiles", this.stackName, this.serviceName, path ];
            this.$root.getSocket().emit(...request, (res) => {
                this.loading = false;
                if (res.ok) {
                    this.currentPath = res.path;
                    this.pathInput = res.path;
                    this.entries = res.entries;
                    this.truncated = res.truncated;
                    this.error = "";
                } else {
                    this.pathInput = this.currentPath;
                    // Keep the current list if only the new path failed
                    if (this.entries.length > 0) {
                        this.$root.toastRes(res);
                    } else {
                        this.error = res.msgi18n ? this.$t(res.msg) : res.msg;
                    }
                }
            });
        },

        download(entry) {
            const path = this.join(this.currentPath, entry.name);
            const request = this.isStackFolder
                ? [ "createStackFileDownload", this.stackName, path ]
                : [ "createContainerFileDownload", this.stackName, this.serviceName, path ];
            this.$root.getSocket().emit(...request, (res) => {
                if (res.ok) {
                    // Served with "Content-Disposition: attachment", so the page stays
                    window.location.href = this.$root.backendURL() + res.url;
                } else {
                    this.$root.toastRes(res);
                }
            });
        },

        deleteFile(entry) {
            this.$root.getSocket().emit("deleteStackFile", this.stackName, this.join(this.currentPath, entry.name), (res) => {
                this.$root.toastRes(res);
                this.openPath(this.currentPath);
            });
        },

        createDirectory() {
            const name = this.directoryName.trim();
            this.showDirectoryDialog = false;
            this.directoryName = "";
            if (name === "") {
                return;
            }
            this.$root.getSocket().emit("createStackDirectory", this.stackName, this.currentPath, name, (res) => {
                this.$root.toastRes(res);
                this.openPath(this.currentPath);
            });
        },

        uploadFiles(event) {
            const files = [ ...event.target.files ];

            // Reset, so the same file can be selected again
            event.target.value = "";

            if (files.some((file) => this.entries.some((entry) => entry.name === file.name))) {
                this.overwriteFiles = files;
            } else {
                this.startUpload(files);
            }
        },

        async startUpload(files, overwrite = false) {
            let index = 0;
            for (const file of files) {
                index++;
                this.uploading = {
                    name: file.name,
                    index,
                    total: files.length,
                    percent: 0,
                };
                try {
                    await this.uploadFile(file, overwrite);
                    this.$root.toastSuccess(this.$t("fileUploaded", [ file.name ]));
                } catch (e) {
                    this.$root.toastError(`${file.name}: ${e.message}`);
                }
            }

            this.uploading = null;
            this.openPath(this.currentPath);
        },

        uploadFile(file, overwrite) {
            return new Promise((resolve, reject) => {
                const request = this.isStackFolder
                    ? [ "createStackFileUpload", this.stackName, this.currentPath, file.name, file.size, overwrite ]
                    : [ "createContainerFileUpload", this.stackName, this.serviceName, this.currentPath, file.name, file.size ];
                this.$root.getSocket().emit(...request, (res) => {
                    if (!res.ok) {
                        reject(new Error(res.msgi18n ? this.$t(res.msg) : res.msg));
                        return;
                    }

                    // XMLHttpRequest instead of fetch() for the upload progress
                    const xhr = new XMLHttpRequest();
                    xhr.open("PUT", this.$root.backendURL() + res.url);
                    xhr.upload.onprogress = (e) => {
                        if (e.lengthComputable) {
                            this.uploading.percent = Math.floor(e.loaded / e.total * 100);
                        }
                    };
                    xhr.onload = () => {
                        let result;
                        try {
                            result = JSON.parse(xhr.responseText);
                        } catch (e) {
                            result = {
                                ok: false,
                                msg: xhr.statusText,
                            };
                        }
                        if (result.ok) {
                            resolve();
                        } else {
                            reject(new Error(result.msgi18n ? this.$t(result.msg) : result.msg));
                        }
                    };
                    xhr.onerror = () => reject(new Error(this.$t("uploadFailed")));
                    xhr.send(file);
                });
            });
        },

        formatSize(size) {
            const units = [ "B", "KB", "MB", "GB", "TB" ];
            let i = 0;
            while (size >= 1024 && i < units.length - 1) {
                size /= 1024;
                i++;
            }
            return (i === 0 ? size : size.toFixed(1)) + " " + units[i];
        },

        formatTime(mtime) {
            return mtime ? dayjs.unix(mtime).format("YYYY-MM-DD HH:mm") : "";
        },
    },
};
</script>

<style scoped lang="scss">
@import "../styles/vars.scss";

// Follow the page background / text color in both light and dark theme
.file-table {
    --bs-table-bg: transparent;
    --bs-table-color: inherit;
    --bs-table-border-color: rgba(128, 128, 128, 0.25);
}

.file-name {
    word-break: break-all;
}

.file-icon {
    color: #888;

    &.directory {
        color: $primary;
    }
}

.path-form {
    min-width: 200px;
}
</style>
