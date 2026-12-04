<template>
    <div class="tool-card" :class="`status-${tool.status}`">
        <button
            class="tool-header"
            type="button"
            :aria-expanded="expanded"
            :aria-controls="detailsId"
            @click="toggleExpanded"
        >
            <span
                class="tool-state-indicator"
                :class="`state-${tool.status}`"
                aria-hidden="true"
            ></span>
            <span class="tool-name">{{ tool.name }}</span>
            <span class="tool-status" role="status" aria-live="polite">{{ statusText }}</span>
            <span class="tool-chevron" :class="{ expanded }" aria-hidden="true"></span>
        </button>

        <p v-if="!expanded && collapsedSummary" class="tool-peek">
            {{ collapsedSummary }}
        </p>

        <div
            :id="detailsId"
            class="tool-details-grid"
            :class="{ expanded }"
            :aria-hidden="!expanded"
        >
            <div class="tool-details">
                <div class="tool-details-content">
                    <div v-if="isActive" class="tool-live">
                        <span class="tool-live-dot" aria-hidden="true"></span>
                        <span>
                            {{ tool.status === "confirm" ? "等待你的确认" : "正在执行工具调用" }}
                        </span>
                    </div>

                    <div v-if="hasArgs" class="tool-args">
                        <div v-for="(value, key) in tool.args" :key="key" class="arg-row">
                            <span class="arg-key">{{ key }}</span>
                            <span class="arg-value">{{ formatValue(value) }}</span>
                        </div>
                    </div>

                    <div v-if="tool.content" class="tool-content">
                        {{ tool.content }}
                    </div>

                    <div v-if="tool.error" class="tool-error">
                        {{ tool.error }}
                    </div>
                </div>
            </div>
        </div>
    </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";

import type { ChatMessage, ToolStatus } from "@/composables/useChat";

const props = defineProps<{
    message: ChatMessage;
}>();

const tool = computed(() => props.message.tool!);

const isActive = computed(() => tool.value.status === "running" || tool.value.status === "confirm");

const expanded = ref(isActive.value);

const detailsId = computed(
    () => `tool-details-${tool.value.toolCallId.replace(/[^a-zA-Z0-9_-]/g, "-")}`,
);

watch(
    () => tool.value.status,
    (status, previous) => {
        if (status === "running" || status === "confirm") {
            expanded.value = true;
        } else if (previous === "running" || previous === "confirm") {
            expanded.value = false;
        }
    },
);

const hasArgs = computed(() => {
    const args = tool.value.args;
    return args && Object.keys(args).length > 0;
});

const collapsedSummary = computed(() => {
    if (isActive.value) {
        return "";
    }
    const text = (tool.value.error || tool.value.content || "").trim();
    if (!text) {
        return "";
    }
    return text.length > 140 ? `${text.slice(0, 140)}…` : text;
});

const statusText = computed(() => {
    const map: Record<ToolStatus, string> = {
        running: "执行中",
        confirm: "等待回应",
        ok: "完成",
        error: "失败",
        denied: "被拒绝",
    };
    return map[tool.value.status];
});

function toggleExpanded(): void {
    expanded.value = !expanded.value;
}

function formatValue(value: unknown): string {
    if (typeof value === "string") {
        return value;
    }
    if (value === null) {
        return "null";
    }
    if (value === undefined) {
        return "undefined";
    }
    try {
        return JSON.stringify(value);
    } catch {
        return String(value);
    }
}
</script>

<style scoped>
.tool-card {
    align-self: flex-start;
    max-width: 80%;
    margin-bottom: 12px;
    padding: 10px 14px;
    background: var(--surface-raised);
    border: 1px solid var(--hairline);
    border-left: 3px solid var(--accent-surface-hover);
    border-radius: 8px;
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
    font-size: 13px;
    transition:
        background 220ms ease,
        border-color 220ms ease,
        box-shadow 220ms ease;
}

.tool-card.status-ok {
    animation: tool-settle 280ms ease-out;
}

.tool-card.status-ok {
    border-left-color: #40a060;
}

.tool-card.status-error,
.tool-card.status-denied {
    border-left-color: #c05050;
}

.tool-card.status-confirm {
    border-left-color: #d0a040;
}

@keyframes tool-settle {
    from {
        transform: translateY(1px);
    }
    to {
        transform: translateY(0);
    }
}

.tool-header {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 0;
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
}

.tool-state-indicator {
    position: relative;
    flex: 0 0 13px;
    width: 13px;
    height: 13px;
    border: 1.5px solid currentColor;
    border-radius: 50%;
    color: #b7a7eb;
}

.tool-state-indicator.state-running {
    border-right-color: transparent;
    animation: tool-state-spin 0.75s linear infinite;
}

.tool-state-indicator.state-confirm {
    color: #d0a040;
    animation: tool-state-breathe 1.4s ease-in-out infinite;
}

.tool-state-indicator.state-ok {
    border-color: #40a060;
    background: rgba(64, 160, 96, 0.22);
    color: #95dbb0;
}

.tool-state-indicator.state-error,
.tool-state-indicator.state-denied {
    border-color: #c05050;
    background: rgba(192, 80, 80, 0.18);
    color: #e0a0a0;
}

.tool-state-indicator.state-ok::after,
.tool-state-indicator.state-error::after,
.tool-state-indicator.state-denied::after {
    position: absolute;
    inset: -1px;
    display: grid;
    place-items: center;
    font-size: 9px;
    line-height: 1;
}

.tool-state-indicator.state-ok::after {
    content: "✓";
}

.tool-state-indicator.state-error::after,
.tool-state-indicator.state-denied::after {
    content: "×";
}

@keyframes tool-state-spin {
    to {
        transform: rotate(360deg);
    }
}

@keyframes tool-state-breathe {
    0%,
    100% {
        opacity: 0.55;
        transform: scale(0.9);
    }
    50% {
        opacity: 1;
        transform: scale(1.12);
    }
}

.tool-name {
    font-family: ui-monospace, monospace;
    font-size: 13px;
    color: #a0a0d0;
    font-weight: 500;
}

.tool-status {
    margin-left: auto;
    font-size: 11px;
    color: #8888aa;
}

.tool-chevron {
    flex: 0 0 auto;
    width: 6px;
    height: 6px;
    margin: 0 2px 3px 3px;
    border-right: 1px solid #8888aa;
    border-bottom: 1px solid #8888aa;
    transform: rotate(45deg);
    transition: transform 180ms ease;
}

.tool-chevron.expanded {
    margin-bottom: -1px;
    transform: rotate(225deg);
}

.tool-header:hover .tool-chevron {
    border-color: #c4b5fd;
}

.tool-peek {
    margin-top: 8px;
    color: #9a9ac0;
    font-size: 12px;
    line-height: 1.55;
    display: -webkit-box;
    overflow: hidden;
    -webkit-box-orient: vertical;
    line-clamp: 2;
    -webkit-line-clamp: 2;
}

.tool-details-grid {
    display: grid;
    grid-template-rows: 0fr;
    opacity: 0;
    transition:
        grid-template-rows 260ms cubic-bezier(0.2, 0.8, 0.2, 1),
        opacity 160ms ease;
}

.tool-details-grid.expanded {
    grid-template-rows: 1fr;
    opacity: 1;
}

.tool-details {
    min-height: 0;
    overflow: hidden;
}

.tool-details-content {
    padding-top: 8px;
}

.tool-live {
    display: flex;
    align-items: center;
    gap: 7px;
    margin-bottom: 8px;
    color: #b8acd9;
    font-size: 11px;
}

.tool-live-dot {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: currentColor;
    box-shadow: 0 0 7px currentColor;
}

.tool-args {
    margin: 0 0 6px;
    padding: 6px 8px;
    background: var(--surface-sunken);
    border-radius: 4px;
}

.arg-row {
    display: flex;
    gap: 8px;
    font-size: 12px;
    font-family: ui-monospace, monospace;
    line-height: 1.5;
}

.arg-key {
    color: #8888aa;
    flex: 0 0 auto;
}

.arg-value {
    color: #c0c0d0;
    word-break: break-all;
}

.tool-content {
    margin-top: 6px;
    padding: 6px 8px;
    background: var(--surface-sunken);
    border-radius: 4px;
    font-size: 12px;
    color: #b0b0c0;
    white-space: pre-wrap;
    word-break: break-word;
}

.tool-error {
    margin-top: 6px;
    padding: 6px 8px;
    background: var(--tint-danger);
    border-radius: 4px;
    font-size: 12px;
    color: #e08080;
    white-space: pre-wrap;
    word-break: break-word;
}
</style>
