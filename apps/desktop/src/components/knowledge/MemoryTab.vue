<template>
    <div class="tab-panel">
        <div v-if="!enabled" class="disabled-hint">记忆模块未开启（features.memory=false）</div>

        <template v-else>
            <div class="toolbar">
                <select
                    v-model="statusFilter"
                    class="select"
                    aria-label="记忆状态筛选"
                    @change="reload"
                >
                    <option value="active">活跃</option>
                    <option value="archived">归档</option>
                    <option value="superseded">已取代</option>
                    <option value="deleted">已删除</option>
                    <option value="">全部</option>
                </select>

                <BaseButton :disabled="loading" :loading="loading" @click="reload">
                    {{ loading ? "加载中..." : "刷新" }}
                </BaseButton>

                <button
                    type="button"
                    class="diagnostic-toggle"
                    :class="{ active: diagnosticsOpen }"
                    :aria-expanded="diagnosticsOpen"
                    @click="toggleDiagnostics"
                >
                    召回诊断
                </button>

                <button
                    type="button"
                    class="diagnostic-toggle"
                    :class="{ active: conflictsOpen }"
                    :aria-expanded="conflictsOpen"
                    @click="toggleConflicts"
                >
                    冲突复核
                    <span v-if="conflictTotal > 0" class="conflict-count">{{ conflictTotal }}</span>
                </button>

                <span class="count">共 {{ total }} 条</span>
            </div>

            <MemoryRecallDiagnostics v-if="diagnosticsOpen" />

            <MemoryConflictReview
                v-if="conflictsOpen"
                ref="conflictReview"
                @count-change="conflictTotal = $event"
                @resolved="reload"
            />

            <div v-if="error" class="error" role="alert">{{ error }}</div>

            <div class="list">
                <div v-if="items.length === 0 && !loading" class="empty">暂无记忆</div>

                <TransitionGroup name="knowledge-item" tag="div" class="item-stack">
                    <div
                        v-for="(item, index) in items"
                        :key="item.id"
                        v-reveal="{ delay: Math.min(index, 8) * 35 }"
                        class="item"
                    >
                        <div class="item-header">
                            <span class="badge" :class="`badge-${item.type}`">
                                {{ item.type }}
                            </span>
                            <span class="status" :class="`status-${item.status}`">
                                {{ statusLabel(item.status) }}
                            </span>
                            <span v-if="item.pinned" class="pinned-badge">固定</span>
                            <span v-if="item.subject" class="subject">
                                {{ item.subject }}
                            </span>
                            <span class="importance">
                                重要性 {{ item.importance.toFixed(2) }}
                            </span>
                            <span class="time">{{ formatTime(item.created_at) }}</span>
                        </div>

                        <div v-if="editingId === item.id" class="edit-area">
                            <BaseField label="记忆内容">
                                <template #default="{ controlId }">
                                    <textarea
                                        :id="controlId"
                                        v-model="editContent"
                                        class="edit-input"
                                        aria-label="记忆内容"
                                        rows="3"
                                    />
                                </template>
                            </BaseField>
                            <div class="edit-actions">
                                <BaseButton size="small" @click="saveEdit(item)">保存</BaseButton>
                                <BaseButton size="small" @click="cancelEdit">取消</BaseButton>
                            </div>
                        </div>

                        <div v-else class="content">{{ item.content }}</div>

                        <blockquote v-if="item.evidence" class="evidence">
                            “{{ item.evidence }}”
                        </blockquote>

                        <div class="item-meta">
                            <span>置信度 {{ item.confidence.toFixed(2) }}</span>
                            <span>最近确认 {{ formatTime(item.last_confirmed_at) }}</span>
                            <span v-if="item.superseded_by" class="superseded-note">
                                已由较新的同主题记忆取代
                            </span>
                        </div>

                        <div class="item-actions">
                            <button
                                v-if="item.status === 'active'"
                                class="link-btn"
                                @click="startEdit(item)"
                            >
                                编辑
                            </button>

                            <button
                                v-if="item.status === 'active'"
                                class="link-btn"
                                @click="togglePin(item)"
                            >
                                {{ item.pinned ? "取消固定" : "固定" }}
                            </button>

                            <button
                                v-if="item.status === 'active'"
                                class="link-btn danger"
                                @click="removeItem(item)"
                            >
                                删除
                            </button>

                            <button
                                v-if="item.status === 'deleted' || item.status === 'superseded'"
                                class="link-btn"
                                @click="restoreItem(item)"
                            >
                                恢复
                            </button>
                        </div>
                    </div>
                </TransitionGroup>
            </div>
        </template>
    </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";

import BaseButton from "@/components/base/BaseButton.vue";
import BaseField from "@/components/base/BaseField.vue";
import MemoryConflictReview from "./MemoryConflictReview.vue";
import MemoryRecallDiagnostics from "./MemoryRecallDiagnostics.vue";
import vReveal from "@/directives/reveal";
import { memoryApi } from "@/api/memory";
import { isApiError } from "@/api/http";
import type { MemoryFact } from "@/types/knowledge";

const props = defineProps<{
    enabled: boolean;
}>();

const items = ref<MemoryFact[]>([]);
const total = ref(0);
const loading = ref(false);
const error = ref<string | null>(null);
const statusFilter = ref<string>("active");
const diagnosticsOpen = ref(false);
const conflictsOpen = ref(false);
const conflictTotal = ref(0);
const conflictReview = ref<{ reload: () => Promise<void> } | null>(null);

const editingId = ref<string | null>(null);
const editContent = ref("");
let refreshTimer: ReturnType<typeof setInterval> | null = null;

async function reload() {
    if (!props.enabled) return;

    loading.value = true;
    error.value = null;

    try {
        const res = await memoryApi.list({
            status: statusFilter.value || null,
            limit: 200,
        });
        items.value = res.items;
        total.value = res.total;
    } catch (err) {
        if (isApiError(err)) {
            error.value = err.message;
        } else {
            error.value = String(err);
        }
    } finally {
        loading.value = false;
    }
}

function toggleDiagnostics() {
    diagnosticsOpen.value = !diagnosticsOpen.value;
    if (diagnosticsOpen.value) {
        conflictsOpen.value = false;
    }
}

function toggleConflicts() {
    conflictsOpen.value = !conflictsOpen.value;
    if (conflictsOpen.value) {
        diagnosticsOpen.value = false;
    }
}

function startEdit(item: MemoryFact) {
    editingId.value = item.id;
    editContent.value = item.content;
}

function cancelEdit() {
    editingId.value = null;
    editContent.value = "";
}

async function saveEdit(item: MemoryFact) {
    const content = editContent.value.trim();
    if (!content) {
        return;
    }

    try {
        const updated = await memoryApi.update(item.id, { content });
        const idx = items.value.findIndex((x) => x.id === item.id);
        if (idx >= 0) {
            items.value[idx] = updated;
        }
        cancelEdit();
    } catch (err) {
        error.value = isApiError(err) ? err.message : String(err);
    }
}

async function togglePin(item: MemoryFact) {
    try {
        const updated = await memoryApi.update(item.id, { pinned: !item.pinned });
        const idx = items.value.findIndex((entry) => entry.id === item.id);
        if (idx >= 0) items.value[idx] = updated;
        if (conflictsOpen.value) void conflictReview.value?.reload();
    } catch (err) {
        error.value = isApiError(err) ? err.message : String(err);
    }
}

async function removeItem(item: MemoryFact) {
    if (!confirm(`确定删除这条记忆？\n\n${item.content}`)) {
        return;
    }

    try {
        await memoryApi.remove(item.id);

        // 只有当前筛选不再包含它时，才从列表移除并调整总数。
        // 在"全部"筛选下，软删后条目仍在列表里（status 变成 deleted），
        // 不能移除，否则用户会以为它消失了。
        if (statusFilter.value === "active" || statusFilter.value === "archived") {
            items.value = items.value.filter((x) => x.id !== item.id);
            total.value -= 1;
        } else {
            item.status = "deleted";
        }
    } catch (err) {
        error.value = isApiError(err) ? err.message : String(err);
    }
}

async function restoreItem(item: MemoryFact) {
    try {
        const restored = await memoryApi.restore(item.id);

        if (statusFilter.value === "deleted" || statusFilter.value === "superseded") {
            items.value = items.value.filter((x) => x.id !== item.id);
            total.value -= 1;
        } else {
            // 全部筛选：原地更新状态
            const idx = items.value.findIndex((x) => x.id === item.id);
            if (idx >= 0) {
                items.value[idx] = restored;
            }
        }
    } catch (err) {
        error.value = isApiError(err) ? err.message : String(err);
    }
}

function formatTime(iso: string): string {
    try {
        const d = new Date(iso);
        return d.toLocaleString("zh-CN", {
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
        });
    } catch {
        return iso;
    }
}

function statusLabel(status: string): string {
    if (status === "active") return "活跃";
    if (status === "archived") return "归档";
    if (status === "superseded") return "已取代";
    if (status === "deleted") return "已删除";
    return status;
}

function startAutoRefresh() {
    if (refreshTimer) return;
    refreshTimer = setInterval(() => {
        if (props.enabled && !loading.value && document.visibilityState === "visible") {
            void reload();
        }
    }, 5_000);
}

function stopAutoRefresh() {
    if (!refreshTimer) return;
    clearInterval(refreshTimer);
    refreshTimer = null;
}

onMounted(() => {
    void reload();
    startAutoRefresh();
});

onBeforeUnmount(stopAutoRefresh);

watch(
    () => props.enabled,
    (v) => {
        if (v) {
            void reload();
            startAutoRefresh();
        } else {
            stopAutoRefresh();
        }
    },
);
</script>

<style scoped>
.tab-panel {
    display: flex;
    flex-direction: column;
    flex: 1;
    overflow: hidden;
}

.disabled-hint {
    margin: auto;
    color: #8888aa;
    font-size: 14px;
}

.toolbar {
    display: flex;
    gap: 8px;
    align-items: center;
    padding: 12px 20px;
    border-bottom: 1px solid var(--hairline-soft);
}

.select {
    background: var(--surface-raised);
    color: #e8e8ec;
    border: 1px solid var(--hairline);
    border-radius: 6px;
    padding: 6px 10px;
    font-size: 13px;
    outline: none;
}

.select:focus {
    border-color: var(--accent-soft);
}

.count {
    margin-left: auto;
    color: #8888aa;
    font-size: 12px;
}

.diagnostic-toggle {
    padding: 5px 9px;
    border: 1px solid var(--hairline);
    border-radius: 6px;
    background: transparent;
    color: #9292b4;
    font: inherit;
    font-size: 12px;
    cursor: pointer;
}

.diagnostic-toggle:hover,
.diagnostic-toggle.active {
    border-color: var(--accent-soft);
    background: var(--accent-surface);
    color: var(--text-primary);
}

.conflict-count {
    display: inline-grid;
    place-items: center;
    min-width: 17px;
    height: 17px;
    margin-left: 4px;
    padding: 0 4px;
    border-radius: 999px;
    background: var(--tint-warn);
    color: #d0b080;
    font-size: 9px;
    font-variant-numeric: tabular-nums;
}

.pinned-badge {
    padding: 2px 7px;
    border-radius: 999px;
    background: rgba(118, 155, 235, 0.16);
    color: #9db8ff;
    font-size: 9.5px;
}

.error {
    padding: 8px 20px;
    background: var(--tint-danger);
    color: #e08080;
    font-size: 12px;
}

.list {
    flex: 1;
    overflow-y: auto;
    padding: 12px 20px;
}

.item-stack {
    display: flex;
    flex-direction: column;
}

.knowledge-item-enter-active {
    transition:
        opacity 180ms ease,
        transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.knowledge-item-enter-from {
    opacity: 0;
    transform: translateY(7px) scale(0.99);
}

.knowledge-item-leave-active {
    transition:
        opacity 140ms ease,
        transform 160ms ease;
}

.knowledge-item-leave-to {
    opacity: 0;
    transform: scale(0.985);
}

.knowledge-item-move {
    transition: transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.empty {
    text-align: center;
    padding: 40px;
    color: #555570;
    font-size: 14px;
}

.item {
    padding: 12px;
    margin-bottom: 10px;
    background: var(--surface-raised);
    border: 1px solid var(--hairline);
    border-radius: 8px;
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
}

.item-header {
    display: flex;
    gap: 10px;
    align-items: center;
    font-size: 11px;
    color: #8888aa;
    margin-bottom: 8px;
}

.badge {
    padding: 2px 8px;
    border-radius: 4px;
    font-size: 11px;
    background: var(--surface-strong);
    color: #b0b0c0;
}

.badge-preference {
    background: var(--tint-info);
    color: #80b0d0;
}

.badge-goal {
    background: rgba(118, 155, 235, 0.18);
    color: #9db8ff;
}

.badge-fact {
    background: var(--tint-success);
    color: #80d080;
}

.badge-event {
    background: var(--tint-warn);
    color: #d0b080;
}

.badge-emotion {
    background: var(--tint-pink);
    color: #d080b0;
}

.importance {
    margin-left: auto;
}

.status {
    padding: 2px 7px;
    border-radius: 999px;
    background: var(--surface-strong);
}

.status-active {
    color: #80d080;
}

.status-superseded,
.status-deleted {
    color: #b08080;
}

.subject {
    max-width: 180px;
    overflow: hidden;
    color: #b8b8d8;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.time {
    font-size: 11px;
}

.content {
    font-size: 14px;
    line-height: 1.5;
    color: #e8e8ec;
    white-space: pre-wrap;
    word-break: break-word;
}

.item-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 14px;
    margin-top: 9px;
    color: #777792;
    font-size: 11px;
}

.evidence {
    margin: 10px 0 0;
    padding: 7px 10px;
    border-left: 2px solid var(--accent-soft);
    background: var(--surface-sunken);
    color: #b8b8cc;
    font-size: 12px;
    line-height: 1.55;
}

.superseded-note {
    color: #b08080;
}

.item-actions {
    margin-top: 10px;
    display: flex;
    gap: 12px;
}

.link-btn {
    background: transparent;
    border: none;
    color: #8888cc;
    font-size: 12px;
    cursor: pointer;
    padding: 0;
    text-decoration: underline;
}

.link-btn:hover {
    color: #a0a0e0;
}

.link-btn.danger {
    color: #c08080;
}

.link-btn.danger:hover {
    color: #e0a0a0;
}

.edit-area {
    margin: 8px 0;
}

.edit-input {
    width: 100%;
    background: var(--surface-sunken);
    color: #e8e8ec;
    border: 1px solid var(--hairline);
    border-radius: 6px;
    padding: 8px 10px;
    font-family: inherit;
    font-size: 14px;
    line-height: 1.5;
    resize: vertical;
    outline: none;
}

.edit-input:focus {
    border-color: var(--accent-soft);
}

.edit-actions {
    margin-top: 8px;
    display: flex;
    gap: 8px;
}
</style>
