<template>
    <div class="tab-panel">
        <div v-if="!enabled" class="empty">记忆模块未开启（features.memory=false）</div>

        <template v-else>
            <div class="toolbar">
                <div>
                    <strong>静默偏好画像</strong>
                    <span>仅用于验证推断效果，不会自动影响 Agent。</span>
                </div>
                <BaseButton
                    size="small"
                    :loading="loading"
                    :disabled="loading"
                    @click="recalculate"
                >
                    重新计算
                </BaseButton>
                <span class="count">{{ total }} 个推断主题</span>
            </div>

            <div v-if="error" class="error" role="alert">{{ error }}</div>

            <div class="list">
                <div v-if="items.length === 0 && !loading" class="empty">
                    当前还没有足够的活跃记忆用于推断
                </div>

                <article v-for="item in items" :key="item.topicKey" class="profile">
                    <div class="profile-head">
                        <span class="badge" :class="`badge-${item.type}`">
                            {{ typeLabel(item.type) }}
                        </span>
                        <strong>{{ item.label }}</strong>
                        <span class="signal-count">{{ item.signalCount }} 条记忆</span>
                        <span class="confidence">置信度 {{ percent(item.confidence) }}</span>
                    </div>

                    <div class="score-row">
                        <span>兴趣分</span>
                        <div class="score-track" aria-hidden="true">
                            <i :style="{ width: percent(item.score) }" />
                        </div>
                        <strong>{{ percent(item.score) }}</strong>
                    </div>

                    <div class="profile-meta">
                        <span>最近信号 {{ formatTime(item.lastSignalAt) }}</span>
                        <span>画像有效期至 {{ formatTime(item.expiresAt) }}</span>
                    </div>

                    <details v-if="item.sourceContents.length > 0" class="sources">
                        <summary>查看推断依据</summary>
                        <ul>
                            <li v-for="(source, index) in item.sourceContents" :key="index">
                                {{ source }}
                            </li>
                        </ul>
                    </details>
                </article>
            </div>
        </template>
    </div>
</template>

<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import BaseButton from "@/components/base/BaseButton.vue";
import { memoryApi } from "@/api/memory";
import { isApiError } from "@/api/http";
import type { PreferenceProfile } from "@/types/knowledge";

const props = defineProps<{
    enabled: boolean;
}>();

const items = ref<PreferenceProfile[]>([]);
const total = ref(0);
const loading = ref(false);
const error = ref<string | null>(null);

async function load(): Promise<void> {
    if (!props.enabled) return;
    loading.value = true;
    error.value = null;
    try {
        const response = await memoryApi.preferences(50);
        items.value = response.items;
        total.value = response.total;
    } catch (err) {
        error.value = isApiError(err) ? err.message : String(err);
    } finally {
        loading.value = false;
    }
}

async function recalculate(): Promise<void> {
    if (!props.enabled || loading.value) return;
    loading.value = true;
    error.value = null;
    try {
        const response = await memoryApi.recalculatePreferences(50);
        items.value = response.items;
        total.value = response.total;
    } catch (err) {
        error.value = isApiError(err) ? err.message : String(err);
    } finally {
        loading.value = false;
    }
}

function typeLabel(type: string): string {
    if (type === "preference") return "偏好";
    if (type === "goal") return "目标";
    if (type === "event") return "事件";
    if (type === "state") return "状态";
    return "事实";
}

function percent(value: number): string {
    return `${Math.round(value * 100)}%`;
}

function formatTime(iso: string): string {
    const date = new Date(iso);
    return Number.isFinite(date.getTime())
        ? date.toLocaleString("zh-CN", {
              year: "numeric",
              month: "2-digit",
              day: "2-digit",
              hour: "2-digit",
              minute: "2-digit",
          })
        : iso;
}

onMounted(() => {
    void load();
});

watch(
    () => props.enabled,
    (enabled) => {
        if (enabled) void load();
    },
);
</script>

<style scoped>
.tab-panel {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
}

.toolbar {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 12px 20px;
    border-bottom: 1px solid var(--hairline-soft);
}

.toolbar > div {
    flex: 1;
    min-width: 0;
}

.toolbar strong {
    display: block;
    color: var(--text-primary);
    font-size: 13px;
}

.toolbar span {
    color: var(--text-tertiary);
    font-size: 10px;
}

.count {
    margin-left: auto;
}

.error {
    padding: 8px 20px;
    background: var(--tint-danger);
    color: var(--status-danger);
    font-size: 11px;
}

.list {
    flex: 1;
    overflow-y: auto;
    padding: 14px 20px 24px;
}

.empty {
    margin: auto;
    padding: 40px;
    color: var(--text-tertiary);
    text-align: center;
    font-size: 13px;
}

.profile {
    padding: 14px;
    margin-bottom: 11px;
    border: 1px solid var(--hairline);
    border-radius: 9px;
    background: var(--surface-raised);
}

.profile-head {
    display: flex;
    align-items: center;
    gap: 9px;
}

.profile-head strong {
    color: var(--text-primary);
    font-size: 14px;
}

.badge {
    padding: 3px 7px;
    border-radius: 999px;
    background: var(--surface-strong);
    color: var(--text-tertiary);
    font-size: 9px;
}

.badge-preference {
    color: #80b0d0;
}

.badge-goal {
    color: #9db8ff;
}

.badge-event {
    color: #d0b080;
}

.badge-state {
    color: #d080b0;
}

.badge-fact {
    color: #80d080;
}

.signal-count,
.confidence {
    color: var(--text-tertiary);
    font-size: 10px;
}

.signal-count {
    margin-left: auto;
}

.score-row {
    display: grid;
    grid-template-columns: 48px minmax(0, 1fr) 42px;
    align-items: center;
    gap: 8px;
    margin-top: 12px;
    color: var(--text-tertiary);
    font-size: 10px;
}

.score-row strong {
    color: var(--text-secondary);
    text-align: right;
}

.score-track {
    height: 5px;
    overflow: hidden;
    border-radius: 999px;
    background: var(--surface-sunken);
}

.score-track i {
    display: block;
    height: 100%;
    border-radius: inherit;
    background: linear-gradient(90deg, #6f8ee8, #9fb7ff);
}

.profile-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 16px;
    margin-top: 10px;
    color: var(--text-tertiary);
    font-size: 9px;
}

.sources {
    margin-top: 10px;
    color: var(--text-tertiary);
    font-size: 10px;
}

.sources summary {
    cursor: pointer;
}

.sources ul {
    margin: 7px 0 0;
    padding: 8px 10px 8px 24px;
    border-radius: 7px;
    background: var(--surface-sunken);
    color: var(--text-secondary);
    line-height: 1.6;
}
</style>
