<template>
    <section class="recall-diagnostics" aria-label="召回诊断">
        <form class="recall-form" @submit.prevent="runRecall">
            <input
                v-model.trim="query"
                class="recall-input"
                type="search"
                placeholder="输入一句话，查看会调用哪些记忆以及原因"
                aria-label="测试记忆召回"
            />
            <BaseButton type="submit" :loading="loading" :disabled="!query"> 测试召回 </BaseButton>
        </form>

        <p v-if="error" class="recall-error" role="alert">{{ error }}</p>

        <div v-if="metrics" class="recall-metrics">
            <span>请求 {{ metrics.requests }}</span>
            <span>平均 {{ metrics.average_duration_ms.toFixed(1) }} ms</span>
            <span>空结果 {{ metrics.empty_results }}</span>
            <span v-if="metrics.semantic_requests > 0">
                语义回退 {{ metrics.semantic_fallbacks }}
            </span>
        </div>

        <div v-if="trace" class="recall-result">
            <div class="recall-summary">
                <strong>{{ trace.duration_ms.toFixed(1) }} ms</strong>
                <span>{{ trace.semantic_used ? "语义 + 词项" : "词项检索" }}</span>
                <span v-if="trace.semantic_fallback" class="fallback"> 语义不可用，已回退 </span>
            </div>

            <p v-if="trace.groups.length === 0" class="recall-empty">
                当前没有满足阈值的记忆，Agent 本轮不会收到相关召回。
            </p>

            <section v-for="group in trace.groups" :key="group.kind" class="recall-group">
                <header>
                    <span>{{ group.title }}</span>
                    <small
                        >候选 {{ group.candidate_count }} · 选中 {{ group.selected_count }}</small
                    >
                </header>
                <article v-for="item in group.items" :key="item.id" class="recall-item">
                    <div class="recall-item-head">
                        <span class="recall-type">{{ item.type }}</span>
                        <span v-if="item.subject" class="recall-subject">{{ item.subject }}</span>
                        <span class="recall-score">
                            {{ Math.round(Math.min(1, item.final_score) * 100) }}%
                        </span>
                    </div>
                    <p>{{ item.content }}</p>
                    <div class="recall-reasons">
                        <span v-for="reason in item.reasons" :key="reason">{{ reason }}</span>
                    </div>
                    <small class="recall-scores">
                        词项 {{ Math.round(item.lexical_score * 100) }}% · 语义
                        {{ Math.round(item.semantic_score * 100) }}%
                    </small>
                </article>
            </section>
        </div>
    </section>
</template>

<script setup lang="ts">
import { onMounted, ref } from "vue";
import BaseButton from "@/components/base/BaseButton.vue";
import { memoryApi } from "@/api/memory";
import { isApiError } from "@/api/http";
import type { MemoryRecallMetrics, MemoryRecallTrace } from "@/types/knowledge";

const query = ref("");
const loading = ref(false);
const error = ref<string | null>(null);
const trace = ref<MemoryRecallTrace | null>(null);
const metrics = ref<MemoryRecallMetrics | null>(null);

async function loadMetrics() {
    try {
        metrics.value = await memoryApi.recallMetrics();
    } catch (err) {
        error.value = isApiError(err) ? err.message : String(err);
    }
}

async function runRecall() {
    const value = query.value.trim();
    if (!value || loading.value) return;
    loading.value = true;
    error.value = null;
    try {
        trace.value = await memoryApi.recall(value);
        await loadMetrics();
    } catch (err) {
        error.value = isApiError(err) ? err.message : String(err);
    } finally {
        loading.value = false;
    }
}

onMounted(() => {
    void loadMetrics();
});
</script>

<style scoped>
.recall-diagnostics {
    display: flex;
    flex-direction: column;
    gap: 9px;
    max-height: 42vh;
    padding: 12px 20px;
    overflow-y: auto;
    border-bottom: 1px solid var(--hairline-soft);
    background: rgba(20, 20, 32, 0.72);
}

.recall-form {
    display: flex;
    gap: 8px;
}

.recall-input {
    flex: 1;
    min-width: 0;
    padding: 7px 10px;
    border: 1px solid var(--hairline);
    border-radius: 6px;
    background: var(--surface-sunken);
    color: var(--text-primary);
    font: inherit;
    font-size: 13px;
    outline: none;
}

.recall-input:focus {
    border-color: var(--accent-soft);
}

.recall-error {
    margin: 0;
    color: var(--status-danger);
    font-size: 12px;
}

.recall-metrics,
.recall-summary,
.recall-item-head,
.recall-reasons,
.recall-scores {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 10px;
    align-items: center;
}

.recall-metrics {
    color: #777792;
    font-size: 11px;
}

.recall-result {
    display: flex;
    flex-direction: column;
    gap: 10px;
}

.recall-summary {
    color: #a8a8c8;
    font-size: 11px;
}

.recall-summary strong {
    color: var(--text-primary);
}

.fallback {
    color: #d0a080;
}

.recall-empty {
    margin: 0;
    padding: 12px;
    border-radius: 7px;
    background: var(--surface-sunken);
    color: #8888aa;
    font-size: 12px;
}

.recall-group {
    display: flex;
    flex-direction: column;
    gap: 7px;
}

.recall-group > header {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    color: #b8b8d8;
    font-size: 12px;
}

.recall-group > header small {
    color: #777792;
    font-size: 10px;
}

.recall-item {
    padding: 10px 11px;
    border: 1px solid var(--hairline);
    border-radius: 8px;
    background: var(--surface-raised);
}

.recall-item p {
    margin: 7px 0;
    color: #e0e0ea;
    font-size: 12px;
    line-height: 1.55;
    white-space: pre-wrap;
}

.recall-type {
    padding: 2px 6px;
    border-radius: 4px;
    background: var(--surface-strong);
    color: #a8a8c8;
    font-size: 10px;
}

.recall-subject {
    overflow: hidden;
    color: #9292b4;
    font-size: 11px;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.recall-score {
    margin-left: auto;
    color: var(--text-primary);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
}

.recall-reasons span {
    padding: 3px 7px;
    border-radius: 999px;
    background: var(--tint-info);
    color: #94b8d4;
    font-size: 10px;
}

.recall-scores {
    margin-top: 7px;
    color: #777792;
    font-size: 10px;
    font-variant-numeric: tabular-nums;
}
</style>
