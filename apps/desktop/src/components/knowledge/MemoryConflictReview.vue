<template>
    <section class="conflict-panel" aria-label="记忆冲突复核">
        <header class="conflict-panel-head">
            <div>
                <strong>冲突复核</strong>
                <span>同主题多条活跃记忆，或不同主题下高度相似的内容</span>
            </div>
            <BaseButton size="small" :loading="loading" @click="loadConflicts">
                重新扫描
            </BaseButton>
        </header>

        <p v-if="error" class="conflict-error" role="alert">{{ error }}</p>
        <p v-else-if="!loading && items.length === 0" class="conflict-empty">
            当前没有需要复核的记忆冲突。
        </p>

        <article v-for="conflict in items" :key="conflict.id" class="conflict-card">
            <header>
                <span class="conflict-severity" :class="conflict.severity">
                    {{ conflict.severity === "high" ? "高优先级" : "建议复核" }}
                </span>
                <span>{{ conflict.reason }}</span>
            </header>

            <div class="conflict-items">
                <div
                    v-for="item in conflict.items"
                    :key="item.id"
                    class="conflict-item"
                    :class="{ recommended: item.id === conflict.recommended_keep_id }"
                >
                    <div class="conflict-item-head">
                        <span class="recall-type">{{ item.type }}</span>
                        <span v-if="item.pinned" class="pinned-badge">固定</span>
                        <span
                            v-if="item.id === conflict.recommended_keep_id"
                            class="recommend-badge"
                        >
                            建议保留
                        </span>
                        <span v-if="item.subject" class="conflict-subject">
                            {{ item.subject }}
                        </span>
                    </div>
                    <p>{{ item.content }}</p>
                    <div class="conflict-item-foot">
                        <span>
                            置信度 {{ Math.round(item.confidence * 100) }}% · 重要性
                            {{ Math.round(item.importance * 100) }}%
                        </span>
                        <BaseButton
                            size="small"
                            :loading="resolvingId === item.id"
                            :disabled="resolvingId !== null"
                            @click="resolve(conflict, item)"
                        >
                            保留这一条
                        </BaseButton>
                    </div>
                </div>
            </div>
        </article>
    </section>
</template>

<script setup lang="ts">
import { onMounted, ref } from "vue";
import BaseButton from "@/components/base/BaseButton.vue";
import { memoryApi } from "@/api/memory";
import { isApiError } from "@/api/http";
import type { MemoryConflict, MemoryFact } from "@/types/knowledge";

const emit = defineEmits<{
    (event: "count-change", count: number): void;
    (event: "resolved"): void;
}>();

const items = ref<MemoryConflict[]>([]);
const total = ref(0);
const loading = ref(false);
const error = ref<string | null>(null);
const resolvingId = ref<string | null>(null);

async function loadConflicts() {
    loading.value = true;
    error.value = null;
    try {
        const result = await memoryApi.conflicts(50);
        items.value = result.items;
        total.value = result.total;
        emit("count-change", total.value);
    } catch (err) {
        error.value = isApiError(err) ? err.message : String(err);
    } finally {
        loading.value = false;
    }
}

async function resolve(conflict: MemoryConflict, keep: MemoryFact) {
    if (resolvingId.value) return;
    resolvingId.value = keep.id;
    error.value = null;
    try {
        await memoryApi.resolveConflict(
            keep.id,
            conflict.items.filter((item) => item.id !== keep.id).map((item) => item.id),
        );
        await loadConflicts();
        emit("resolved");
    } catch (err) {
        error.value = isApiError(err) ? err.message : String(err);
    } finally {
        resolvingId.value = null;
    }
}

onMounted(() => {
    void loadConflicts();
});

defineExpose({ reload: loadConflicts });
</script>

<style scoped>
.conflict-panel {
    display: flex;
    flex-direction: column;
    gap: 10px;
    max-height: 48vh;
    padding: 12px 20px;
    overflow-y: auto;
    border-bottom: 1px solid var(--hairline-soft);
    background: rgba(24, 20, 28, 0.76);
}

.conflict-panel-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
}

.conflict-panel-head > div {
    display: flex;
    flex-direction: column;
    gap: 3px;
}

.conflict-panel-head strong {
    color: var(--text-primary);
    font-size: 13px;
}

.conflict-panel-head span,
.conflict-empty {
    color: #8888aa;
    font-size: 11px;
}

.conflict-error {
    margin: 0;
    color: var(--status-danger);
    font-size: 12px;
}

.conflict-empty {
    margin: 0;
    padding: 16px;
    border-radius: 8px;
    background: var(--surface-sunken);
    text-align: center;
}

.conflict-card {
    padding: 10px;
    border: 1px solid rgba(208, 160, 128, 0.2);
    border-radius: 9px;
    background: rgba(32, 24, 30, 0.72);
}

.conflict-card > header,
.conflict-item-head,
.conflict-item-foot {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px 9px;
}

.conflict-card > header {
    margin-bottom: 8px;
    color: #c9b5aa;
    font-size: 11px;
}

.conflict-severity,
.pinned-badge,
.recommend-badge {
    padding: 2px 7px;
    border-radius: 999px;
    font-size: 9.5px;
}

.conflict-severity.high {
    background: rgba(224, 128, 128, 0.12);
    color: #e0a0a0;
}

.conflict-severity.medium {
    background: var(--tint-warn);
    color: #d0b080;
}

.pinned-badge {
    background: rgba(118, 155, 235, 0.16);
    color: #9db8ff;
}

.recommend-badge {
    background: var(--tint-success);
    color: #80d080;
}

.conflict-items {
    display: flex;
    flex-direction: column;
    gap: 7px;
}

.conflict-item {
    padding: 9px 10px;
    border: 1px solid var(--hairline);
    border-radius: 7px;
    background: var(--surface-raised);
}

.conflict-item.recommended {
    border-color: rgba(128, 208, 128, 0.28);
}

.conflict-item p {
    margin: 7px 0;
    color: #e0e0ea;
    font-size: 12px;
    line-height: 1.55;
}

.conflict-item-foot {
    justify-content: space-between;
    color: #777792;
    font-size: 10px;
}

.recall-type {
    padding: 2px 6px;
    border-radius: 4px;
    background: var(--surface-strong);
    color: #a8a8c8;
    font-size: 10px;
}

.conflict-subject {
    overflow: hidden;
    color: #9292b4;
    font-size: 11px;
    text-overflow: ellipsis;
    white-space: nowrap;
}
</style>
