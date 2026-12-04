<template>
    <div class="sea-detail">
        <div class="detail-head">
            <button
                type="button"
                class="icon-ghost"
                aria-label="返回记忆流"
                title="返回记忆流"
                @click="emit('close')"
            >
                ←
            </button>
            <span
                class="badge"
                :style="{
                    color: memoryTypeColor(node.type),
                    background: memoryTypeMeta(node.type).tint,
                    borderColor: `${memoryTypeColor(node.type)}44`,
                }"
            >
                {{ memoryTypeLabel(node.type) }}
            </span>
            <span class="status" :class="`status-${node.status}`">{{
                statusLabel(node.status)
            }}</span>
            <span v-if="node.pinned" class="sea-pinned">固定</span>
            <span v-if="node.subject" class="subject">{{ node.subject }}</span>
            <button
                type="button"
                class="icon-ghost detail-close"
                aria-label="关闭详情"
                title="关闭详情"
                @click="emit('close')"
            >
                ×
            </button>
        </div>

        <div class="detail-scroll">
            <h2>{{ node.content }}</h2>
            <blockquote v-if="node.evidence && node.evidence !== node.content" class="evidence">
                “{{ node.evidence }}”
            </blockquote>

            <dl class="facts">
                <div>
                    <dt>重要性</dt>
                    <dd>{{ node.importance.toFixed(2) }}</dd>
                </div>
                <div>
                    <dt>置信度</dt>
                    <dd>{{ node.confidence.toFixed(2) }}</dd>
                </div>
                <div>
                    <dt>最近确认</dt>
                    <dd>{{ formatTime(node.last_confirmed_at) }}</dd>
                </div>
                <div>
                    <dt>形成时间</dt>
                    <dd>{{ formatTime(node.created_at) }}</dd>
                </div>
            </dl>

            <p class="detail-source">来源 · {{ sourceLabel(node.source) }}</p>
            <p v-if="node.superseded_by" class="superseded-note">
                这条记忆已经被同主题的新记忆取代。
            </p>

            <section v-if="lifecycleChain.length > 0" class="lifecycle">
                <h3>记忆轨迹</h3>
                <button
                    v-for="item in lifecycleChain"
                    :key="item.id"
                    type="button"
                    class="chain-step"
                    :class="{
                        current: item.id === node.id,
                        superseded: item.status === 'superseded',
                    }"
                    @click="emit('select', item.id)"
                >
                    <span class="chain-time">{{ formatCardTime(item.created_at) }}</span>
                    <span class="chain-content">{{ item.content }}</span>
                </button>
            </section>

            <div class="detail-actions">
                <BaseButton
                    v-if="node.status === 'active'"
                    size="small"
                    :disabled="acting"
                    @click="emit('toggle-pin')"
                >
                    {{ node.pinned ? "取消固定" : "固定记忆" }}
                </BaseButton>
                <BaseButton
                    v-if="node.status === 'superseded' || node.status === 'deleted'"
                    size="small"
                    :disabled="acting"
                    @click="emit('restore')"
                >
                    恢复记忆
                </BaseButton>
                <BaseButton
                    v-if="node.status === 'active'"
                    variant="danger"
                    size="small"
                    :disabled="acting"
                    @click="emit('delete')"
                >
                    删除记忆
                </BaseButton>
            </div>
        </div>
    </div>
</template>

<script setup lang="ts">
import BaseButton from "@/components/base/BaseButton.vue";
import type { MemoryGraphNode } from "@/types/knowledge";
import { memoryTypeColor, memoryTypeLabel, memoryTypeMeta } from "@/utils/memorySeaTheme";
import { parseMemoryTime } from "@/composables/useMemorySeaData";

defineProps<{
    node: MemoryGraphNode;
    lifecycleChain: MemoryGraphNode[];
    acting: boolean;
}>();

const emit = defineEmits<{
    (event: "close"): void;
    (event: "restore"): void;
    (event: "delete"): void;
    (event: "toggle-pin"): void;
    (event: "select", id: string): void;
}>();

function statusLabel(status: string): string {
    if (status === "active") return "活跃";
    if (status === "archived") return "归档";
    if (status === "superseded") return "已取代";
    if (status === "deleted") return "已删除";
    return status;
}

function sourceLabel(source: string | null): string {
    if (source === "conversation") return "对话提取";
    if (source === "manual") return "手动创建";
    return source || "未知";
}

function formatTime(iso: string): string {
    return new Date(parseMemoryTime(iso)).toLocaleString("zh-CN", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
    });
}

function formatCardTime(iso: string): string {
    const date = new Date(parseMemoryTime(iso));
    return `${String(date.getMonth() + 1).padStart(2, "0")}.${String(date.getDate()).padStart(2, "0")}`;
}
</script>

<style scoped>
.sea-detail {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
}

.detail-head {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 7px;
    margin-bottom: 13px;
}

.icon-ghost {
    display: inline-grid;
    place-items: center;
    width: 24px;
    height: 24px;
    flex: 0 0 auto;
    border: 1px solid transparent;
    border-radius: 7px;
    background: transparent;
    color: #b3a3cf;
    font: inherit;
    font-size: 15px;
    line-height: 1;
    cursor: pointer;
    transition:
        color 0.18s ease,
        background 0.18s ease,
        border-color 0.18s ease;
}

.icon-ghost:hover {
    border-color: rgba(190, 160, 255, 0.16);
    background: rgba(165, 140, 235, 0.08);
    color: #f8f0ff;
}

.detail-close {
    margin-left: auto;
}

.badge,
.status,
.sea-pinned {
    padding: 3px 8px;
    border: 1px solid transparent;
    border-radius: 999px;
    font-size: 9.5px;
    letter-spacing: 0.06em;
    white-space: nowrap;
}

.status {
    color: #86c9a8;
    background: rgba(126, 200, 160, 0.09);
    border-color: rgba(126, 200, 160, 0.14);
}

.sea-pinned {
    color: #9db8ff;
    background: rgba(118, 155, 235, 0.12);
    border-color: rgba(118, 155, 235, 0.2);
}

.status-superseded,
.status-deleted {
    color: #d0a080;
    background: rgba(208, 160, 128, 0.08);
    border-color: rgba(208, 160, 128, 0.15);
}

.subject {
    max-width: 100%;
    overflow: hidden;
    color: #9a86b8;
    font-size: 9.5px;
    text-overflow: ellipsis;
    white-space: nowrap;
}

h2 {
    margin: 0;
    color: #eef8ff;
    font-size: 16px;
    font-weight: 450;
    line-height: 1.7;
    word-break: break-word;
}

.evidence {
    margin: 14px 0;
    padding: 10px 12px;
    border-left: 2px solid rgba(196, 167, 255, 0.55);
    border-radius: 0 8px 8px 0;
    background: rgba(0, 0, 0, 0.2);
    color: #a9c6de;
    font-size: 11.5px;
    line-height: 1.7;
}

.facts {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
    margin: 16px 0;
    padding: 13px 0;
    border-top: 1px solid rgba(190, 160, 255, 0.08);
    border-bottom: 1px solid rgba(190, 160, 255, 0.08);
}

.facts dt {
    margin-bottom: 4px;
    color: #607e9a;
    font-size: 9px;
    letter-spacing: 0.1em;
}

.facts dd {
    margin: 0;
    color: #e2d6f5;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
}

.detail-source {
    margin: 2px 0 12px;
    color: #7a6a96;
    font-size: 9.5px;
    letter-spacing: 0.06em;
}

.superseded-note {
    padding: 9px 11px;
    border: 1px solid rgba(208, 160, 128, 0.12);
    border-radius: 8px;
    background: rgba(208, 160, 128, 0.07);
    color: #d0a080;
    font-size: 10.5px;
    line-height: 1.6;
}

.lifecycle {
    margin-top: 16px;
    padding-top: 14px;
    border-top: 1px solid rgba(190, 160, 255, 0.08);
}

.lifecycle h3 {
    margin: 0 0 9px;
    color: #9a86b8;
    font-size: 9px;
    font-weight: 500;
    letter-spacing: 0.16em;
}

.chain-step {
    position: relative;
    width: 100%;
    display: grid;
    grid-template-columns: 54px minmax(0, 1fr);
    gap: 8px;
    padding: 7px 8px 7px 16px;
    border: 0;
    border-left: 1px solid rgba(190, 160, 255, 0.1);
    background: transparent;
    color: #c3b2dd;
    font: inherit;
    text-align: left;
    cursor: pointer;
}

.chain-step::before {
    content: "";
    position: absolute;
    left: -3px;
    top: 12px;
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: #6f9fc8;
}

.chain-step.superseded {
    opacity: 0.55;
}

.chain-step.current {
    border-left-color: rgba(196, 167, 255, 0.5);
    background: rgba(165, 140, 235, 0.06);
}

.chain-step.current::before {
    background: #c4a7ff;
    box-shadow: 0 0 8px #c4a7ff;
}

.chain-time {
    color: #7a6a96;
    font-size: 9px;
    font-variant-numeric: tabular-nums;
}

.chain-content {
    overflow: hidden;
    font-size: 10px;
    line-height: 1.5;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.detail-scroll {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
    overflow-y: auto;
    padding-right: 4px;
    scrollbar-color: rgba(160, 140, 210, 0.24) transparent;
    scrollbar-width: thin;
}

.detail-scroll::-webkit-scrollbar {
    width: 4px;
}

.detail-scroll::-webkit-scrollbar-thumb {
    border-radius: 999px;
    background: rgba(160, 140, 210, 0.24);
}

.detail-actions {
    display: flex;
    gap: 8px;
    margin-top: auto;
    padding-top: 16px;
    border-top: 1px solid rgba(190, 160, 255, 0.08);
}
</style>
