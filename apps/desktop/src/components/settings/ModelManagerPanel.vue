<template>
    <div class="model-manager">
        <div v-if="!backendReady" class="model-hint">后端未就绪，暂时无法扫描模型。</div>
        <template v-else>
            <div class="manager-head">
                <div>
                    <strong>本地模型</strong>
                    <span v-if="snapshot">{{ hardwareText }}</span>
                </div>
                <BaseButton size="small" :loading="loading" @click="reload">重新扫描</BaseButton>
            </div>

            <p v-if="error" class="model-error" role="alert">{{ error }}</p>
            <p v-else-if="notice" class="model-notice" role="status">{{ notice }}</p>

            <div class="model-grid">
                <article
                    v-for="item in snapshot?.items ?? []"
                    :key="item.kind"
                    class="model-card"
                    :class="`state-${item.state}`"
                >
                    <header>
                        <div>
                            <strong>{{ item.label }}</strong>
                            <span class="state-pill">{{ stateLabel(item.state) }}</span>
                        </div>
                        <small>{{ item.recommended_device }}</small>
                    </header>

                    <p class="model-message">{{ item.message }}</p>

                    <dl>
                        <div>
                            <dt>版本</dt>
                            <dd>{{ item.version ?? "未标记" }}</dd>
                        </div>
                        <div>
                            <dt>占用</dt>
                            <dd>{{ formatBytes(item.size_bytes) }}</dd>
                        </div>
                        <div class="path-row">
                            <dt>目录</dt>
                            <dd :title="item.configured_path ?? ''">
                                {{ item.configured_path ?? "未配置" }}
                            </dd>
                        </div>
                    </dl>

                    <div v-if="item.missing.length > 0" class="missing">
                        缺少：{{ item.missing.join("、") }}
                    </div>

                    <div v-if="validations[item.kind]" class="validation">
                        <span>{{ validations[item.kind]!.valid ? "校验通过" : "校验失败" }}</span>
                        <code>{{ shortHash(validations[item.kind]!.package_sha256) }}</code>
                    </div>

                    <div class="card-actions">
                        <BaseButton
                            size="small"
                            :loading="busyKind === item.kind && action === 'validate'"
                            :disabled="!item.configured_path"
                            @click="validate(item)"
                        >
                            校验
                        </BaseButton>
                        <BaseButton
                            v-if="item.can_install && item.kind !== 'vision'"
                            size="small"
                            variant="primary"
                            :loading="busyKind === item.kind && action === 'install'"
                            @click="install(item)"
                        >
                            导入并激活
                        </BaseButton>
                        <BaseButton
                            v-if="item.can_remove && item.kind !== 'vision'"
                            size="small"
                            variant="danger"
                            :loading="busyKind === item.kind && action === 'remove'"
                            @click="remove(item)"
                        >
                            删除受管模型
                        </BaseButton>
                    </div>
                </article>
            </div>
        </template>
    </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import BaseButton from "@/components/base/BaseButton.vue";
import { modelApi } from "@/api/models";
import { isApiError } from "@/api/http";
import type {
    ManagedModelKind,
    ModelManagerSnapshot,
    ModelPackageStatus,
    ModelValidationResult,
} from "@/types/models";

const props = defineProps<{ backendReady: boolean }>();
const snapshot = ref<ModelManagerSnapshot | null>(null);
const validations = ref<Partial<Record<string, ModelValidationResult>>>({});
const loading = ref(false);
const busyKind = ref<string | null>(null);
const action = ref<"validate" | "install" | "remove" | null>(null);
const error = ref<string | null>(null);
const notice = ref<string | null>(null);

const hardwareText = computed(() => {
    const hardware = snapshot.value?.hardware;
    if (!hardware) return "";
    return `${hardware.cpuModel} · ${hardware.logicalCores} 核 · ${hardware.memoryGb} GB 内存`;
});

async function reload() {
    if (!props.backendReady || loading.value) return;
    loading.value = true;
    error.value = null;
    try {
        snapshot.value = await modelApi.status();
    } catch (err) {
        error.value = message(err);
    } finally {
        loading.value = false;
    }
}

async function validate(item: ModelPackageStatus) {
    await run(item, "validate", async () => {
        const result = await modelApi.validate(item.kind, item.configured_path ?? undefined);
        validations.value[item.kind] = result;
        notice.value = `${item.label} ${result.valid ? "校验通过" : "校验失败"}`;
    });
}

async function install(item: ModelPackageStatus) {
    if (item.kind === "vision") return;
    const directory = await window.soulMate.openModelDirectory();
    if (!directory) return;
    await run(item, "install", async () => {
        const result = await modelApi.install(item.kind as ManagedModelKind, directory, {
            force: item.state !== "missing",
        });
        snapshot.value = result.snapshot;
        notice.value = `${item.label}已导入并激活：${result.path}`;
    });
}

async function remove(item: ModelPackageStatus) {
    if (item.kind === "vision" || !confirm(`确定删除受管${item.label}模型？`)) return;
    await run(item, "remove", async () => {
        const result = await modelApi.remove(item.kind as ManagedModelKind);
        notice.value = `已删除受管模型：${result.path}`;
        await reload();
    });
}

async function run(
    item: ModelPackageStatus,
    nextAction: "validate" | "install" | "remove",
    operation: () => Promise<void>,
) {
    if (busyKind.value) return;
    busyKind.value = item.kind;
    action.value = nextAction;
    error.value = null;
    notice.value = null;
    try {
        await operation();
    } catch (err) {
        error.value = message(err);
    } finally {
        busyKind.value = null;
        action.value = null;
    }
}

function stateLabel(state: ModelPackageStatus["state"]): string {
    switch (state) {
        case "ready":
            return "可用";
        case "incomplete":
            return "文件不完整";
        case "missing":
            return "未安装";
        case "external":
            return "外部服务";
        case "disabled":
            return "未启用";
    }
}

function formatBytes(bytes: number): string {
    if (bytes <= 0) return "0 B";
    if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
    if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
    return `${Math.ceil(bytes / 1024)} KB`;
}

function shortHash(hash: string | null): string {
    return hash ? `${hash.slice(0, 12)}…` : "无哈希";
}

function message(value: unknown): string {
    return isApiError(value) ? value.message : String(value);
}

watch(
    () => props.backendReady,
    (ready) => {
        if (ready) void reload();
    },
);

onMounted(() => {
    void reload();
});
</script>

<style scoped>
.model-manager {
    display: flex;
    flex-direction: column;
    gap: 12px;
}

.model-hint,
.model-error,
.model-notice {
    margin: 0;
    padding: 10px 12px;
    border-radius: 8px;
    background: var(--surface-sunken);
    color: #9999b8;
    font-size: 12px;
}

.model-error {
    color: var(--status-danger);
}

.model-notice {
    color: #80cfa0;
}

.manager-head,
.model-card header,
.card-actions,
.validation {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
}

.manager-head > div {
    display: flex;
    flex-direction: column;
    gap: 3px;
}

.manager-head span,
.model-card header small {
    color: #777792;
    font-size: 10.5px;
}

.model-grid {
    display: grid;
    gap: 10px;
}

.model-card {
    padding: 12px;
    border: 1px solid var(--hairline);
    border-radius: 10px;
    background: var(--surface-raised);
}

.model-card.state-ready {
    border-color: rgba(128, 208, 128, 0.24);
}

.model-card.state-incomplete {
    border-color: rgba(208, 160, 128, 0.24);
}

.model-card header > div {
    display: flex;
    align-items: center;
    gap: 8px;
}

.state-pill {
    padding: 2px 7px;
    border-radius: 999px;
    background: var(--surface-strong);
    color: #aaaac8;
    font-size: 9.5px;
}

.state-ready .state-pill {
    color: #80d080;
    background: var(--tint-success);
}

.state-incomplete .state-pill {
    color: #d0a080;
    background: var(--tint-warn);
}

.model-message {
    margin: 9px 0;
    color: #b8b8cc;
    font-size: 11.5px;
    line-height: 1.55;
}

dl {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 7px 12px;
    margin: 0;
}

dl > div {
    min-width: 0;
}

dt {
    color: #6f6f8c;
    font-size: 9px;
    letter-spacing: 0.08em;
}

dd {
    margin: 2px 0 0;
    overflow: hidden;
    color: #d7d7e4;
    font-size: 10.5px;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.path-row {
    grid-column: 1 / -1;
}

.missing,
.validation {
    margin-top: 9px;
    color: #b99070;
    font-size: 10.5px;
}

.validation {
    justify-content: flex-start;
    color: #80cfa0;
}

.validation code {
    color: #9595b3;
}

.card-actions {
    justify-content: flex-start;
    flex-wrap: wrap;
    margin-top: 11px;
}
</style>
