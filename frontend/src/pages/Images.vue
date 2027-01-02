<template>
    <transition name="slide-fade" appear>
        <div v-if="$root.isAdmin">
            <h1 class="mb-3">{{ $t("images") }}</h1>
            <p class="text-secondary">{{ $t("imagesDescription") }}</p>

            <!-- Toolbar -->
            <div class="d-flex flex-wrap gap-2 mb-3">
                <button class="btn btn-primary" :disabled="uploading !== null || archive !== null" @click="$refs.uploadFile.click()">
                    <font-awesome-icon icon="upload" class="me-1" />
                    {{ $t("loadImage") }}
                </button>
                <button class="btn btn-normal" :title="$t('refresh')" :disabled="loading" @click="loadList">
                    <font-awesome-icon icon="rotate" :spin="loading" />
                </button>
                <input v-model="filter" class="form-control flex-grow-1 filter" :placeholder="$t('imageFilter')" :aria-label="$t('imageFilter')" spellcheck="false" />
                <input ref="uploadFile" type="file" class="d-none" accept=".tar,.gz,.tgz" @change="selectFile">
            </div>

            <!-- Upload progress -->
            <div v-if="uploading" class="shadow-box big-padding mb-3">
                <div class="mb-2 name">{{ $t(uploading.percent < 100 ? "imageUploading" : "imageChecking", [ uploading.name ]) }}</div>
                <div class="d-flex align-items-center gap-3">
                    <div class="progress flex-grow-1">
                        <div class="progress-bar" :class="{ 'progress-bar-striped progress-bar-animated': uploading.percent === 100 }" :style="{ width: uploading.percent + '%' }">{{ uploading.percent }}%</div>
                    </div>
                    <button class="btn btn-sm btn-normal" @click="cancelUpload">{{ $t("cancel") }}</button>
                </div>
            </div>

            <!-- Image list -->
            <div class="shadow-box big-padding">
                <div v-if="error" class="text-danger">{{ error }}</div>
                <div v-else-if="loading && images.length === 0" class="text-secondary"><font-awesome-icon icon="spinner" spin /></div>
                <div v-else-if="filteredImages.length === 0" class="text-secondary">{{ $t("noImages") }}</div>

                <div v-else class="table-responsive">
                    <table class="table align-middle image-table mb-0">
                        <thead>
                            <tr>
                                <th>{{ $t("imageName") }}</th>
                                <th class="text-end">{{ $t("fileSize") }}</th>
                                <th>{{ $t("imageArch") }}</th>
                                <th>{{ $t("imageCreated") }}</th>
                                <th></th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr v-for="image in filteredImages" :key="image.id + image.name">
                                <td class="name">
                                    <template v-if="image.name">{{ image.name }}</template>
                                    <span v-else class="text-secondary">{{ shortID(image.id) }} ({{ $t("imageUntagged") }})</span>
                                    <div v-if="image.containers.length > 0" class="small text-secondary">{{ $t("imageContainers", [ image.containers.join(", ") ]) }}</div>
                                </td>
                                <td class="text-end text-nowrap">{{ formatSize(image.size) }}</td>
                                <td>{{ image.arch }}</td>
                                <td class="text-nowrap">{{ formatTime(image.created) }}</td>
                                <td class="text-end">
                                    <button class="btn btn-sm btn-normal" :title="$t('downloadImage')" :aria-label="$t('downloadImage')" @click="download(image)">
                                        <font-awesome-icon icon="download" />
                                    </button>
                                </td>
                            </tr>
                        </tbody>
                    </table>
                </div>
            </div>

            <!-- Content of the uploaded archive -->
            <BModal :model-value="archive !== null" :title="$t('loadImage')" no-close-on-backdrop :no-close-on-esc="loadingImage" :hide-header-close="loadingImage" @update:model-value="closeArchive">
                <template v-if="archive">
                    <p>{{ $t("imageArchiveContent") }}</p>
                    <div v-for="image in archive.images" :key="image.tag" class="mb-2 name">
                        <strong>{{ image.tag }}</strong>
                        <div class="small" :class="image.status === 'replace' ? 'text-danger' : 'text-secondary'">
                            {{ $t("imageStatus_" + image.status) }}<template v-if="image.usedBy.length > 0">, {{ $t("imageUsedBy", [ image.usedBy.join(", ") ]) }}</template>
                        </div>
                    </div>
                    <div v-if="archive.untagged > 0" class="mb-2">{{ $t("imageArchiveUntagged", [ archive.untagged ]) }}</div>

                    <div v-if="archive.foreignArch.length > 0" class="alert alert-warning mt-3 mb-0">{{ $t("imageForeignArch", [ archive.foreignArch.join(", "), archive.hostArch ]) }}</div>
                    <div v-if="archive.lowSpace" class="alert alert-warning mt-3 mb-0">{{ $t("imageLowSpace", [ formatSize(archive.unpackedSize), formatSize(archive.freeSpace) ]) }}</div>
                    <p v-if="replaces" class="mt-3 mb-0">{{ $t("imageReplaceHint") }}</p>
                    <div v-if="loadingImage" class="mt-3"><font-awesome-icon icon="spinner" spin class="me-2" />{{ $t("imageLoading") }}</div>
                </template>
                <template #footer>
                    <button class="btn btn-normal" :disabled="loadingImage" @click="closeArchive">{{ $t("cancel") }}</button>
                    <button class="btn" :class="replaces ? 'btn-danger' : 'btn-primary'" :disabled="loadingImage" @click="loadArchive">
                        {{ $t(replaces ? "imageReplaceConfirm" : "loadImage") }}
                    </button>
                </template>
            </BModal>
        </div>
    </transition>
</template>

<script>
import { markRaw } from "vue";
import dayjs from "dayjs";
import { BModal } from "bootstrap-vue-next";
import { formatSize, uploadToLink } from "../util-frontend";

export default {
    components: {
        BModal,
    },
    data() {
        return {
            images: [],
            loading: false,
            error: "",
            filter: "",
            // { name, percent, xhr }
            uploading: null,
            // Uploaded archive waiting for the confirmation, see ArchiveInfo in backend/image-upload.ts
            archive: null,
            loadingImage: false,
        };
    },
    computed: {
        filteredImages() {
            const filter = this.filter.trim().toLowerCase();
            return this.images.filter((image) => (image.name ?? image.id).toLowerCase().includes(filter));
        },
        replaces() {
            return this.archive?.images.some((image) => image.status === "replace") ?? false;
        },
    },
    watch: {
        // The socket may not be logged in yet after a page reload
        "$root.loggedIn"(loggedIn) {
            if (loggedIn) {
                this.loadList();
            }
        },
        "$root.socketIO.connected"(connected) {
            // The result will not arrive any more
            if (!connected && this.loadingImage) {
                this.loadingImage = false;
                this.archive = null;
                this.$root.toastError(this.$t("imageLoadInterrupted"));
            }
        },
    },
    mounted() {
        if (this.$root.loggedIn) {
            this.loadList();
        }
    },
    beforeUnmount() {
        this.cancelUpload();
        this.closeArchive();
    },
    methods: {
        formatSize,

        formatTime(time) {
            const date = dayjs(time);
            // Reproducible builds have no real date
            return date.isValid() && date.year() > 1980 ? date.format("YYYY-MM-DD HH:mm") : "";
        },

        shortID(id) {
            return id.replace("sha256:", "").slice(0, 12);
        },

        loadList() {
            this.loading = true;
            this.$root.getSocket().emit("listImages", (res) => {
                this.loading = false;
                if (res.ok) {
                    this.images = res.images;
                    this.error = "";
                } else {
                    this.error = res.msgi18n ? this.$t(res.msg) : res.msg;
                }
            });
        },

        download(image) {
            this.$root.getSocket().emit("createImageDownload", image.name ?? image.id, (res) => {
                if (res.ok) {
                    // Served with "Content-Disposition: attachment", so the page stays
                    window.location.href = this.$root.backendURL() + res.url;
                    this.$root.toastSuccess(this.$t("imageDownloadStarted"));
                } else {
                    this.$root.toastRes(res);
                }
            });
        },

        selectFile(event) {
            const file = event.target.files[0];

            // Reset, so the same file can be selected again
            event.target.value = "";
            if (file) {
                this.upload(file);
            }
        },

        upload(file) {
            this.uploading = {
                name: file.name,
                percent: 0,
                xhr: null,
            };
            const uploading = this.uploading;

            this.$root.getSocket().emit("createImageUpload", file.name, file.size, async (res) => {
                // Cancelled in the meantime
                if (this.uploading !== uploading) {
                    return;
                }
                if (!res.ok) {
                    this.uploading = null;
                    this.$root.toastRes(res);
                    return;
                }

                const { xhr, promise } = uploadToLink(this.$root.backendURL() + res.url, file, (percent) => {
                    uploading.percent = percent;
                });
                uploading.xhr = markRaw(xhr);
                const result = await promise;
                if (result.aborted) {
                    return;
                }
                this.uploading = null;
                if (result.ok) {
                    this.archive = result;
                } else {
                    this.$root.toastRes(result);
                }
            });
        },

        cancelUpload() {
            this.uploading?.xhr?.abort();
            this.uploading = null;
        },

        loadArchive() {
            this.loadingImage = true;
            this.$root.getSocket().emit("loadImageUpload", this.archive.id, (res) => {
                this.loadingImage = false;
                this.archive = null;
                if (res.ok) {
                    this.$root.toastSuccess(this.$t("imageLoaded", [ res.images.join(", ") ]));
                } else {
                    this.$root.toastRes(res);
                }
                this.loadList();
            });
        },

        closeArchive() {
            if (this.archive && !this.loadingImage) {
                this.$root.getSocket().emit("discardImageUpload", this.archive.id, () => {});
                this.archive = null;
            }
        },
    },
};
</script>

<style scoped lang="scss">
// Follow the page background / text color in both light and dark theme
.image-table {
    --bs-table-bg: transparent;
    --bs-table-color: inherit;
    --bs-table-border-color: rgba(128, 128, 128, 0.25);
}

.name {
    overflow-wrap: anywhere;
}

.filter {
    width: auto;
    min-width: 200px;
}
</style>
