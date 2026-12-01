<template>
    <BaseModal
        :open="open"
        label="意识海"
        fullscreen
        chromeless
        :close-on-backdrop="false"
        @update:open="emit('update:open', $event)"
    >
        <div class="sea">
            <div class="sea-stage">
                <ConsciousnessSea3D
                    ref="sea3d"
                    :nodes="sceneNodes"
                    :edges="sceneEdges"
                    :clusters="displayClusters"
                    :selected-id="selectedId"
                    :focused-cluster="focusedCluster"
                    :timeline-value="timelineValue"
                    :show-debug="debug"
                    @select="selectNodeById"
                    @select-cluster="focusCluster"
                />
            </div>
            <div class="sea-vignette" aria-hidden="true" />
            <div class="sea-grain" aria-hidden="true" />

            <header class="sea-top">
                <div class="sea-brand">
                    <span class="sea-eyebrow">MEMORY SEA</span>
                    <div class="sea-title-row">
                        <h1>意识海</h1>
                        <span class="sea-subtitle">记忆星图</span>
                    </div>
                </div>

                <div class="sea-stats" aria-label="记忆统计">
                    <span class="stat">
                        <strong>{{ stats.active }}</strong>
                        <small>活跃</small>
                    </span>
                    <span class="stat">
                        <strong>{{ stats.superseded }}</strong>
                        <small>已取代</small>
                    </span>
                    <span class="stat">
                        <strong>{{ displayClusters.length }}</strong>
                        <small>主题</small>
                    </span>
                </div>

                <div class="sea-actions">
                    <div
                        class="sea-search"
                        :class="{ 'is-open': searchOpen || search.length > 0 }"
                        @focusout="onSearchFocusOut"
                    >
                        <svg class="search-icon" viewBox="0 0 24 24" aria-hidden="true">
                            <circle cx="10.8" cy="10.8" r="6.2" />
                            <path d="m15.4 15.4 4.2 4.2" />
                        </svg>
                        <input
                            ref="searchInput"
                            v-model.trim="search"
                            type="search"
                            placeholder="搜索记忆、主题或证据"
                            aria-label="搜索意识海"
                            @focus="searchOpen = true"
                            @keydown.esc.stop="searchOpen = false"
                        />
                        <kbd v-if="!search" class="search-kbd">/</kbd>
                        <Transition name="sea-pop">
                            <div
                                v-if="searchOpen && search.length > 0"
                                class="search-pop"
                                role="listbox"
                                aria-label="搜索结果"
                            >
                                <button
                                    v-for="node in searchResults.slice(0, 6)"
                                    :key="node.id"
                                    type="button"
                                    class="search-result"
                                    role="option"
                                    @mousedown.prevent
                                    @click="pickSearchResult(node)"
                                >
                                    <i
                                        class="result-dot"
                                        :style="{ background: memoryTypeColor(node.type) }"
                                    />
                                    <span class="result-content">{{ node.content }}</span>
                                    <small>{{ memoryTypeLabel(node.type) }}</small>
                                </button>
                                <p v-if="searchResults.length === 0" class="search-empty">
                                    没有匹配的记忆
                                </p>
                                <p v-else class="search-summary">
                                    共 {{ searchResults.length }} 条 · 点击定位星点
                                </p>
                            </div>
                        </Transition>
                    </div>

                    <button
                        type="button"
                        class="hud-btn"
                        :aria-label="isOsFullscreen ? '退出系统全屏' : '进入系统全屏'"
                        :title="isOsFullscreen ? '退出系统全屏' : '进入系统全屏'"
                        @click="toggleOsFullscreen"
                    >
                        <svg
                            v-if="!isOsFullscreen"
                            class="hud-icon"
                            viewBox="0 0 24 24"
                            aria-hidden="true"
                        >
                            <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
                        </svg>
                        <svg v-else class="hud-icon" viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
                        </svg>
                    </button>

                    <button
                        type="button"
                        class="hud-btn"
                        aria-label="更多选项"
                        :aria-expanded="menuOpen"
                        @click="menuOpen = !menuOpen"
                    >
                        <span class="dots" aria-hidden="true">···</span>
                    </button>

                    <button
                        type="button"
                        class="hud-btn is-close"
                        aria-label="关闭意识海"
                        @click="close"
                    >
                        <span aria-hidden="true">×</span>
                    </button>
                </div>
            </header>

            <div v-if="menuOpen" class="menu-scrim" @click="menuOpen = false" />
            <div v-if="menuOpen" class="sea-menu" role="menu" aria-label="意识海选项">
                <p class="menu-label">显示状态</p>
                <div class="menu-segmented">
                    <button
                        v-for="option in STATUS_OPTIONS"
                        :key="option.value"
                        type="button"
                        :class="{ active: statusFilter === option.value }"
                        @click="statusFilter = option.value"
                    >
                        {{ option.label }}
                    </button>
                </div>
                <button
                    type="button"
                    class="menu-row"
                    role="menuitemcheckbox"
                    :aria-checked="includeDeleted"
                    @click="includeDeleted = !includeDeleted"
                >
                    <span>含已删除记忆</span>
                    <span class="switch" :class="{ on: includeDeleted }" aria-hidden="true" />
                </button>
                <div class="menu-divider" />
                <button type="button" class="menu-row" role="menuitem" @click="reloadFromMenu">
                    刷新记忆
                </button>
                <button type="button" class="menu-row" role="menuitem" @click="resetFromMenu">
                    重置镜头
                </button>
                <button type="button" class="menu-row" role="menuitem" @click="debug = !debug">
                    <span>性能调试</span>
                    <span class="menu-value">{{ debug ? "开" : "关" }}</span>
                </button>
            </div>

            <aside v-if="spotlightNodes.length > 0" class="sea-left" aria-label="最近点亮的记忆">
                <div class="rail-head">
                    <span>最近点亮</span>
                    <small>{{ spotlightNodes.length }} 条</small>
                </div>
                <button
                    v-for="node in spotlightNodes"
                    :key="node.id"
                    type="button"
                    class="memory-card"
                    :class="{ selected: node.id === selectedId }"
                    @click="selectNodeById(node.id)"
                >
                    <span class="card-meta">
                        <i class="type-dot" :style="{ background: memoryTypeColor(node.type) }" />
                        <span class="card-type">{{ memoryTypeLabel(node.type) }}</span>
                        <time>{{ formatCardTime(node.created_at) }}</time>
                    </span>
                    <strong>{{ node.content }}</strong>
                    <span
                        v-if="node.evidence && node.evidence !== node.content"
                        class="card-evidence"
                        >{{ node.evidence }}</span
                    >
                    <span class="card-arrow" aria-hidden="true">→</span>
                </button>
                <button type="button" class="rail-all" @click="showAll">
                    查看全部记忆
                    <span aria-hidden="true">→</span>
                </button>
            </aside>

            <aside class="sea-right" :class="{ 'has-detail': selectedNode }" aria-label="记忆详情">
                <template v-if="selectedNode">
                    <div class="detail-head">
                        <button
                            type="button"
                            class="icon-ghost"
                            aria-label="返回记忆流"
                            title="返回记忆流"
                            @click="clearSelection"
                        >
                            ←
                        </button>
                        <span
                            class="badge"
                            :style="{
                                color: memoryTypeColor(selectedNode.type),
                                background: memoryTypeMeta(selectedNode.type).tint,
                                borderColor: `${memoryTypeColor(selectedNode.type)}44`,
                            }"
                        >
                            {{ memoryTypeLabel(selectedNode.type) }}
                        </span>
                        <span class="status" :class="`status-${selectedNode.status}`">
                            {{ statusLabel(selectedNode.status) }}
                        </span>
                        <span v-if="selectedNode.pinned" class="sea-pinned">固定</span>
                        <span v-if="selectedNode.subject" class="subject">
                            {{ selectedNode.subject }}
                        </span>
                        <button
                            type="button"
                            class="icon-ghost detail-close"
                            aria-label="关闭详情"
                            title="关闭详情"
                            @click="clearSelection"
                        >
                            ×
                        </button>
                    </div>

                    <div class="detail-scroll">
                        <h2>{{ selectedNode.content }}</h2>
                        <blockquote
                            v-if="
                                selectedNode.evidence &&
                                selectedNode.evidence !== selectedNode.content
                            "
                            class="evidence"
                        >
                            “{{ selectedNode.evidence }}”
                        </blockquote>

                        <dl class="facts">
                            <div>
                                <dt>重要性</dt>
                                <dd>{{ selectedNode.importance.toFixed(2) }}</dd>
                            </div>
                            <div>
                                <dt>置信度</dt>
                                <dd>{{ selectedNode.confidence.toFixed(2) }}</dd>
                            </div>
                            <div>
                                <dt>最近确认</dt>
                                <dd>{{ formatTime(selectedNode.last_confirmed_at) }}</dd>
                            </div>
                            <div>
                                <dt>形成时间</dt>
                                <dd>{{ formatTime(selectedNode.created_at) }}</dd>
                            </div>
                        </dl>

                        <p class="detail-source">来源 · {{ sourceLabel(selectedNode.source) }}</p>
                        <p v-if="selectedNode.superseded_by" class="superseded-note">
                            这条记忆已经被同主题的新记忆取代。
                        </p>

                        <section v-if="lifecycleChain.length > 0" class="lifecycle">
                            <h3>记忆轨迹</h3>
                            <button
                                v-for="node in lifecycleChain"
                                :key="node.id"
                                type="button"
                                class="chain-step"
                                :class="{
                                    current: node.id === selectedNode.id,
                                    superseded: node.status === 'superseded',
                                }"
                                @click="selectNodeById(node.id)"
                            >
                                <span class="chain-time">{{
                                    formatCardTime(node.created_at)
                                }}</span>
                                <span class="chain-content">{{ node.content }}</span>
                            </button>
                        </section>

                        <div class="detail-actions">
                            <BaseButton
                                v-if="selectedNode.status === 'active'"
                                size="small"
                                :disabled="acting"
                                @click="togglePinnedSelected"
                            >
                                {{ selectedNode.pinned ? "取消固定" : "固定记忆" }}
                            </BaseButton>
                            <BaseButton
                                v-if="
                                    selectedNode.status === 'superseded' ||
                                    selectedNode.status === 'deleted'
                                "
                                size="small"
                                :disabled="acting"
                                @click="restoreSelected"
                            >
                                恢复记忆
                            </BaseButton>
                            <BaseButton
                                v-if="selectedNode.status === 'active'"
                                variant="danger"
                                size="small"
                                :disabled="acting"
                                @click="deleteSelected"
                            >
                                删除记忆
                            </BaseButton>
                        </div>
                    </div>
                </template>

                <template v-else>
                    <div class="rail-head">
                        <span>记忆流</span>
                        <small>{{ streamNodes.length }} 条</small>
                    </div>
                    <div class="stream">
                        <button
                            v-for="node in streamNodes"
                            :key="node.id"
                            type="button"
                            class="stream-item"
                            @click="selectNodeById(node.id)"
                        >
                            <i
                                class="type-dot"
                                :style="{ background: memoryTypeColor(node.type) }"
                            />
                            <span class="stream-main">
                                <strong>{{ node.content }}</strong>
                                <small>
                                    {{ memoryTypeLabel(node.type) }} ·
                                    {{ formatTime(node.created_at) }}
                                </small>
                            </span>
                            <span class="stream-arrow" aria-hidden="true">→</span>
                        </button>
                        <p v-if="streamNodes.length === 0" class="stream-empty">
                            当前时间点还没有记忆
                        </p>
                    </div>
                </template>
            </aside>

            <footer class="sea-bottom">
                <div class="chip-row" role="group" aria-label="按记忆类型筛选">
                    <button
                        type="button"
                        class="chip"
                        :class="{ active: typeFilter === '' }"
                        @click="typeFilter = ''"
                    >
                        全部
                    </button>
                    <button
                        v-for="type in MEMORY_TYPE_META"
                        :key="type.value"
                        type="button"
                        class="chip"
                        :class="{ active: typeFilter === type.value }"
                        :style="{ '--chip-color': type.color }"
                        @click="toggleType(type.value)"
                    >
                        <i class="type-dot" :style="{ background: type.color }" />
                        {{ type.label }}
                    </button>
                    <span class="chip-divider" aria-hidden="true" />
                    <button
                        type="button"
                        class="chip chip-lens"
                        :class="{ active: lens === 'important' }"
                        @click="toggleLens('important')"
                    >
                        高重要性
                    </button>
                    <button
                        type="button"
                        class="chip chip-lens"
                        :class="{ active: lens === 'recent' }"
                        @click="toggleLens('recent')"
                    >
                        最近 7 天
                    </button>
                </div>

                <div class="timeline">
                    <button
                        type="button"
                        class="timeline-play"
                        :aria-label="playing ? '暂停演化' : '播放记忆演化'"
                        :title="playing ? '暂停演化' : '播放记忆演化'"
                        @click="togglePlayback"
                    >
                        {{ playing ? "Ⅱ" : "▶" }}
                    </button>
                    <input
                        v-model.number="timelineValue"
                        class="timeline-range"
                        type="range"
                        :min="timelineMin"
                        :max="timelineMax"
                        :step="60_000"
                        aria-label="记忆时间轴"
                        :style="{ '--progress': `${timelineProgress}%` }"
                        @input="playing = false"
                    />
                    <span class="timeline-label">{{ formatTimeline(timelineValue) }}</span>
                    <button
                        type="button"
                        class="timeline-reset"
                        aria-label="回到全览"
                        title="回到全览"
                        @click="showAll"
                    >
                        ⤢
                    </button>
                </div>
            </footer>

            <div v-if="loading && !graph" class="sea-overlay">
                <span class="loader-ring" aria-hidden="true" />
                <span>正在连接意识海…</span>
            </div>
            <div v-else-if="error" class="sea-overlay is-error">
                <strong>意识海连接失败</strong>
                <span>{{ error }}</span>
                <button type="button" class="overlay-retry" @click="reload">重试</button>
            </div>
            <div v-else-if="graph && nodesAtTime.length === 0" class="sea-overlay is-empty">
                <strong>这片海域暂时没有星点</strong>
                <span v-if="graph.nodes.length === 0">
                    聊聊你最近在意的事，记忆会慢慢在这里亮起来。
                </span>
                <span v-else>当前筛选或时间点下没有记忆，试试放宽条件。</span>
            </div>
        </div>
    </BaseModal>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import BaseButton from "@/components/base/BaseButton.vue";
import BaseModal from "@/components/base/BaseModal.vue";
import { memoryApi } from "@/api/memory";
import { isApiError } from "@/api/http";
import type { MemoryGraphCluster, MemoryGraphNode, MemoryGraphResponse } from "@/types/knowledge";
import {
    MEMORY_TYPE_META,
    memoryTypeColor,
    memoryTypeLabel,
    memoryTypeMeta,
} from "@/utils/memorySeaTheme";
import ConsciousnessSea3D from "./ConsciousnessSea3D.vue";

const props = defineProps<{
    open: boolean;
    enabled: boolean;
}>();
const emit = defineEmits<{
    (event: "update:open", value: boolean): void;
}>();

const STATUS_OPTIONS = [
    { value: "", label: "全部" },
    { value: "active", label: "活跃" },
    { value: "superseded", label: "已取代" },
] as const;

const searchInput = ref<HTMLInputElement | null>(null);
const sea3d = ref<{
    resetView: () => void;
    focusNode: (id: string) => void;
    focusCluster: (id: string) => void;
} | null>(null);
const graph = ref<MemoryGraphResponse | null>(null);
const loading = ref(false);
const acting = ref(false);
const error = ref<string | null>(null);
const search = ref("");
const searchOpen = ref(false);
const typeFilter = ref("");
const statusFilter = ref("");
const includeDeleted = ref(false);
const lens = ref<"all" | "important" | "recent">("all");
const selectedId = ref<string | null>(null);
const focusedCluster = ref<string | null>(null);
const timelineValue = ref(Date.now());
const playing = ref(false);
const debug = ref(false);
const menuOpen = ref(false);
const isOsFullscreen = ref(false);
let playbackTimer: ReturnType<typeof setInterval> | null = null;
let searchCloseTimer: ReturnType<typeof setTimeout> | null = null;

const nodeById = computed(() => new Map((graph.value?.nodes ?? []).map((node) => [node.id, node])));
const nodeTimeById = computed(
    () =>
        new Map(
            (graph.value?.nodes ?? []).map(
                (node) => [node.id, parseTime(node.created_at)] as const,
            ),
        ),
);

const searchableNodes = computed(() => {
    const query = search.value.toLocaleLowerCase();
    return (graph.value?.nodes ?? []).filter((node) => {
        if (typeFilter.value && node.type !== typeFilter.value) return false;
        if (!query) return true;
        return [node.content, node.subject ?? "", node.evidence ?? "", node.type, node.status].some(
            (text) => text.toLocaleLowerCase().includes(query),
        );
    });
});

const sceneNodes = computed(() => {
    let nodes = searchableNodes.value;
    if (statusFilter.value) {
        nodes = nodes.filter((node) => node.status === statusFilter.value);
    }
    if (lens.value === "important") {
        nodes = nodes.filter((node) => node.importance >= 0.72);
    } else if (lens.value === "recent") {
        const cutoff = Date.now() - 7 * 86_400_000;
        nodes = nodes.filter((node) => parseTime(node.created_at) >= cutoff);
    }
    return nodes;
});

const sceneNodeIds = computed(() => new Set(sceneNodes.value.map((node) => node.id)));
const sceneEdges = computed(() =>
    (graph.value?.edges ?? []).filter(
        (edge) => sceneNodeIds.value.has(edge.source) && sceneNodeIds.value.has(edge.target),
    ),
);

const displayClusters = computed<MemoryGraphCluster[]>(() => {
    const grouped = new Map<string, MemoryGraphCluster>();
    for (const node of sceneNodes.value) {
        const existing = grouped.get(node.cluster_id);
        if (existing) {
            existing.count += 1;
        } else {
            grouped.set(node.cluster_id, {
                id: node.cluster_id,
                type: node.type,
                label: node.subject ?? "未分类",
                count: 1,
            });
        }
    }
    return [...grouped.values()];
});

const timelineMin = computed(() => {
    let earliest = Number.POSITIVE_INFINITY;
    for (const node of sceneNodes.value) {
        earliest = Math.min(earliest, nodeTimeById.value.get(node.id) ?? Number.POSITIVE_INFINITY);
    }
    return Number.isFinite(earliest) ? Math.max(0, earliest - 60_000) : Date.now() - 86_400_000;
});
const timelineMax = computed(() => {
    let latest = Number.NEGATIVE_INFINITY;
    for (const node of sceneNodes.value) {
        latest = Math.max(latest, nodeTimeById.value.get(node.id) ?? Number.NEGATIVE_INFINITY);
    }
    return Number.isFinite(latest) ? latest + 60_000 : Date.now();
});
const timelineProgress = computed(() => {
    const span = Math.max(1, timelineMax.value - timelineMin.value);
    return Math.min(100, Math.max(0, ((timelineValue.value - timelineMin.value) / span) * 100));
});
const nodesAtTime = computed(() =>
    sceneNodes.value.filter(
        (node) => (nodeTimeById.value.get(node.id) ?? 0) <= timelineValue.value,
    ),
);
const searchResults = computed(() => searchableNodes.value);
const selectedNode = computed(() =>
    selectedId.value ? (nodeById.value.get(selectedId.value) ?? null) : null,
);
const spotlightNodes = computed(() =>
    [...nodesAtTime.value]
        .filter((node) => node.status === "active")
        .sort(
            (left, right) =>
                parseTime(right.created_at) - parseTime(left.created_at) ||
                right.importance - left.importance,
        )
        .slice(0, 3),
);
const streamNodes = computed(() =>
    [...nodesAtTime.value]
        .sort((left, right) => parseTime(right.created_at) - parseTime(left.created_at))
        .slice(0, 40),
);
const stats = computed(
    () => graph.value?.stats ?? { total: 0, active: 0, superseded: 0, deleted: 0 },
);
const lifecycleChain = computed(() => {
    if (!selectedNode.value) return [];
    return (graph.value?.nodes ?? [])
        .filter(
            (node) =>
                node.type === selectedNode.value?.type &&
                node.cluster_id === selectedNode.value?.cluster_id,
        )
        .sort((left, right) => parseTime(left.created_at) - parseTime(right.created_at));
});

async function reload(): Promise<void> {
    if (!props.open || !props.enabled) return;
    loading.value = true;
    error.value = null;
    try {
        graph.value = await memoryApi.graph({
            includeDeleted: includeDeleted.value,
            limit: 500,
        });
        let latest = Number.NEGATIVE_INFINITY;
        for (const node of graph.value.nodes) {
            latest = Math.max(latest, parseTime(node.created_at));
        }
        timelineValue.value = Number.isFinite(latest) ? latest + 60_000 : Date.now();
        if (selectedId.value && !graph.value.nodes.some((node) => node.id === selectedId.value)) {
            selectedId.value = null;
            focusedCluster.value = null;
        }
        if (
            focusedCluster.value &&
            !graph.value.clusters.some((cluster) => cluster.id === focusedCluster.value)
        ) {
            focusedCluster.value = null;
        }
        await nextTick();
    } catch (err) {
        error.value = isApiError(err) ? err.message : String(err);
    } finally {
        loading.value = false;
    }
}

function close(): void {
    stopPlayback();
    menuOpen.value = false;
    searchOpen.value = false;
    if (typeof document !== "undefined" && document.fullscreenElement) {
        void document.exitFullscreen().catch(() => undefined);
    }
    emit("update:open", false);
}

function showAll(): void {
    selectedId.value = null;
    focusedCluster.value = null;
    if (typeof sea3d.value?.resetView === "function") sea3d.value.resetView();
}

function clearSelection(): void {
    selectedId.value = null;
    focusedCluster.value = null;
}

function focusCluster(id: string): void {
    focusedCluster.value = id;
    selectedId.value = null;
    searchOpen.value = false;
    void nextTick(() => {
        const api = sea3d.value;
        if (api && typeof api.focusCluster === "function") api.focusCluster(id);
    });
}

function selectNodeById(id: string): void {
    const node = nodeById.value.get(id);
    if (!node) return;
    if (lens.value !== "all") lens.value = "all";
    if (statusFilter.value && statusFilter.value !== node.status) statusFilter.value = "";
    if (typeFilter.value && typeFilter.value !== node.type) typeFilter.value = "";
    if (parseTime(node.created_at) > timelineValue.value) {
        timelineValue.value = Math.max(timelineMax.value, parseTime(node.created_at) + 60_000);
    }
    search.value = "";
    selectedId.value = id;
    focusedCluster.value = node.cluster_id;
    searchOpen.value = false;
    menuOpen.value = false;
    // 先让筛选变化触发一次重建，再聚焦，避免镜头飞向旧的布局坐标
    void nextTick(() => {
        void nextTick(() => {
            const api = sea3d.value;
            if (api && typeof api.focusNode === "function") api.focusNode(id);
        });
    });
}

function pickSearchResult(node: MemoryGraphNode): void {
    selectNodeById(node.id);
}

function toggleType(value: string): void {
    typeFilter.value = typeFilter.value === value ? "" : value;
}

function toggleLens(value: "important" | "recent"): void {
    lens.value = lens.value === value ? "all" : value;
}

function togglePlayback(): void {
    if (playing.value) {
        stopPlayback();
        return;
    }
    if (timelineValue.value >= timelineMax.value) timelineValue.value = timelineMin.value;
    playing.value = true;
    playbackTimer = setInterval(() => {
        const span = Math.max(1, timelineMax.value - timelineMin.value);
        timelineValue.value = Math.min(timelineMax.value, timelineValue.value + span / 60);
        if (timelineValue.value >= timelineMax.value) stopPlayback();
    }, 100);
}

function stopPlayback(): void {
    playing.value = false;
    if (playbackTimer) clearInterval(playbackTimer);
    playbackTimer = null;
}

function reloadFromMenu(): void {
    menuOpen.value = false;
    void reload();
}

function resetFromMenu(): void {
    menuOpen.value = false;
    showAll();
}

async function restoreSelected(): Promise<void> {
    const node = selectedNode.value;
    if (!node) return;
    acting.value = true;
    try {
        await memoryApi.restore(node.id);
        await reload();
    } catch (err) {
        error.value = isApiError(err) ? err.message : String(err);
    } finally {
        acting.value = false;
    }
}

async function togglePinnedSelected(): Promise<void> {
    const node = selectedNode.value;
    if (!node) return;
    acting.value = true;
    try {
        await memoryApi.update(node.id, { pinned: !node.pinned });
        await reload();
    } catch (err) {
        error.value = isApiError(err) ? err.message : String(err);
    } finally {
        acting.value = false;
    }
}

async function deleteSelected(): Promise<void> {
    const node = selectedNode.value;
    if (!node || !confirm(`确定删除这条记忆？\n\n${node.content}`)) return;
    acting.value = true;
    try {
        await memoryApi.remove(node.id);
        selectedId.value = null;
        focusedCluster.value = null;
        await reload();
    } catch (err) {
        error.value = isApiError(err) ? err.message : String(err);
    } finally {
        acting.value = false;
    }
}

function onSearchFocusOut(event: FocusEvent): void {
    const current = event.currentTarget as HTMLElement | null;
    const next = event.relatedTarget as Node | null;
    if (current && next && current.contains(next)) return;
    if (searchCloseTimer) clearTimeout(searchCloseTimer);
    searchCloseTimer = setTimeout(() => {
        searchOpen.value = false;
    }, 140);
}

async function toggleOsFullscreen(): Promise<void> {
    try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await document.documentElement.requestFullscreen();
    } catch {
        // Electron/浏览器可能因为窗口策略拒绝；失败时保持窗口内全屏即可
    }
}

function syncFullscreenState(): void {
    isOsFullscreen.value = Boolean(document.fullscreenElement);
}

function onDocumentKeydown(event: KeyboardEvent): void {
    if (!props.open) return;
    if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (target?.matches("input, textarea, select, [contenteditable='true']")) return;
    event.preventDefault();
    searchInput.value?.focus();
}

function parseTime(iso: string): number {
    const value = Date.parse(iso);
    return Number.isFinite(value) ? value : 0;
}

function formatTimeline(timestamp: number): string {
    return new Date(timestamp).toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
    });
}

function formatTime(iso: string): string {
    return new Date(parseTime(iso)).toLocaleString("zh-CN", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
    });
}

function formatCardTime(iso: string): string {
    const date = new Date(parseTime(iso));
    const now = new Date();
    if (date.getFullYear() === now.getFullYear()) {
        return date.toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" });
    }
    return date.toLocaleDateString("zh-CN", {
        year: "2-digit",
        month: "2-digit",
        day: "2-digit",
    });
}

function statusLabel(status: string): string {
    if (status === "active") return "活跃";
    if (status === "superseded") return "已取代";
    if (status === "deleted") return "已删除";
    return status;
}

function sourceLabel(source: string | null): string {
    if (!source) return "未知来源";
    if (source === "conversation") return "对话提取";
    if (source === "manual") return "手动记录";
    return source;
}

watch(
    () => props.open,
    (open) => {
        if (open) {
            void reload();
        } else {
            stopPlayback();
            menuOpen.value = false;
            searchOpen.value = false;
            if (typeof document !== "undefined" && document.fullscreenElement) {
                void document.exitFullscreen().catch(() => undefined);
            }
        }
    },
    { immediate: true },
);

watch(includeDeleted, () => {
    if (props.open) void reload();
});

watch([timelineMin, timelineMax], ([min, max]) => {
    if (timelineValue.value < min) timelineValue.value = min;
    if (timelineValue.value > max) timelineValue.value = max;
});

onMounted(() => {
    document.addEventListener("fullscreenchange", syncFullscreenState);
    document.addEventListener("keydown", onDocumentKeydown);
});

onBeforeUnmount(() => {
    stopPlayback();
    if (searchCloseTimer) clearTimeout(searchCloseTimer);
    document.removeEventListener("fullscreenchange", syncFullscreenState);
    document.removeEventListener("keydown", onDocumentKeydown);
    if (typeof document !== "undefined" && document.fullscreenElement) {
        void document.exitFullscreen().catch(() => undefined);
    }
});
</script>

<style scoped>
.sea {
    --sea-ink: #f4edff;
    --sea-muted: #b3a3cf;
    --sea-dim: #8574a3;
    --sea-line: rgba(190, 160, 255, 0.14);
    --sea-glass: rgba(7, 17, 32, 0.55);
    --sea-glass-strong: rgba(8, 21, 38, 0.78);
    --sea-accent: #c4a7ff;
    position: absolute;
    inset: 0;
    overflow: hidden;
    color: var(--sea-ink);
    font-family:
        system-ui,
        -apple-system,
        "Segoe UI",
        sans-serif;
    background: #08040f;
}

.sea-stage {
    position: absolute;
    inset: 0;
    z-index: 0;
}

.sea-vignette,
.sea-grain {
    position: absolute;
    inset: 0;
    z-index: 2;
    pointer-events: none;
}

.sea-vignette {
    background:
        radial-gradient(ellipse 78% 70% at 50% 43%, transparent 28%, rgba(6, 3, 12, 0.55) 100%),
        linear-gradient(
            180deg,
            rgba(6, 3, 12, 0.72) 0%,
            transparent 17%,
            transparent 76%,
            rgba(6, 3, 12, 0.82) 100%
        );
}

.sea-grain {
    background-image: var(--noise);
    background-size: 160px 160px;
    opacity: 0.045;
    mix-blend-mode: overlay;
}

/* ---------- 顶部 HUD ---------- */

.sea-top {
    position: absolute;
    z-index: 10;
    top: 0;
    left: 0;
    right: 0;
    display: flex;
    align-items: flex-start;
    gap: 28px;
    padding: 22px 28px 0;
    pointer-events: none;
}

.sea-top::before {
    content: "";
    position: absolute;
    inset: 0 0 auto;
    height: 150px;
    background: linear-gradient(180deg, rgba(6, 3, 12, 0.66), transparent);
    pointer-events: none;
}

.sea-brand,
.sea-stats,
.sea-actions {
    position: relative;
    pointer-events: auto;
}

.sea-brand {
    flex: 0 0 auto;
    min-width: 196px;
}

.sea-eyebrow {
    display: block;
    margin-bottom: 7px;
    color: #a78bc4;
    font-size: 8.5px;
    font-weight: 500;
    letter-spacing: 0.42em;
}

.sea-title-row {
    display: flex;
    align-items: baseline;
    gap: 12px;
}

.sea-title-row h1 {
    margin: 0;
    color: #fbf7ff;
    font-size: 27px;
    font-weight: 300;
    letter-spacing: 0.24em;
    line-height: 1.1;
    text-shadow: 0 0 28px rgba(170, 130, 255, 0.25);
}

.sea-subtitle {
    color: var(--sea-muted);
    font-size: 10.5px;
    letter-spacing: 0.16em;
    white-space: nowrap;
}

.sea-stats {
    display: flex;
    align-items: center;
    gap: 18px;
    margin-top: 22px;
    padding: 0 4px;
}

.stat {
    display: flex;
    align-items: baseline;
    gap: 5px;
    color: var(--sea-muted);
    white-space: nowrap;
}

.stat strong {
    color: #dcefff;
    font-size: 14px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
}

.stat small {
    color: var(--sea-dim);
    font-size: 9.5px;
    letter-spacing: 0.08em;
}

.sea-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-left: auto;
}

.sea-search {
    position: relative;
    display: flex;
    align-items: center;
    width: 206px;
    height: 34px;
    padding: 0 10px;
    border: 1px solid rgba(190, 160, 255, 0.13);
    border-radius: 999px;
    background: rgba(14, 8, 26, 0.52);
    backdrop-filter: blur(16px) saturate(140%);
    -webkit-backdrop-filter: blur(16px) saturate(140%);
    transition:
        width 0.28s cubic-bezier(0.2, 0.8, 0.2, 1),
        border-color 0.2s ease,
        background 0.2s ease;
}

.sea-search:focus-within,
.sea-search.is-open {
    width: 274px;
    border-color: rgba(205, 175, 255, 0.32);
    background: rgba(7, 20, 36, 0.78);
}

.search-icon {
    flex: 0 0 auto;
    width: 14px;
    height: 14px;
    margin-right: 7px;
    fill: none;
    stroke: var(--sea-dim);
    stroke-linecap: round;
    stroke-width: 1.7;
}

.sea-search:focus-within .search-icon {
    stroke: var(--sea-accent);
}

.sea-search input {
    width: 100%;
    min-width: 0;
    border: 0;
    background: transparent;
    color: var(--sea-ink);
    font: inherit;
    font-size: 11.5px;
    outline: none;
}

.sea-search input::placeholder {
    color: #65809c;
}

.sea-search input::-webkit-search-cancel-button {
    display: none;
}

.search-kbd {
    flex: 0 0 auto;
    padding: 1px 5px;
    border: 1px solid rgba(190, 160, 255, 0.16);
    border-radius: 5px;
    color: #6e88a4;
    font:
        500 9px/1.4 ui-monospace,
        monospace;
}

.search-pop {
    position: absolute;
    top: calc(100% + 9px);
    right: 0;
    width: 360px;
    max-width: min(360px, 72vw);
    padding: 7px;
    border: 1px solid rgba(195, 165, 255, 0.18);
    border-radius: 14px;
    background: rgba(16, 9, 28, 0.9);
    box-shadow:
        0 22px 60px rgba(0, 0, 0, 0.44),
        inset 0 1px 0 rgba(255, 255, 255, 0.06);
    backdrop-filter: blur(24px) saturate(150%);
    -webkit-backdrop-filter: blur(24px) saturate(150%);
}

.search-result {
    display: flex;
    align-items: center;
    gap: 9px;
    width: 100%;
    padding: 8px 9px;
    border: 0;
    border-radius: 9px;
    background: transparent;
    color: var(--sea-ink);
    font: inherit;
    text-align: left;
    cursor: pointer;
}

.search-result:hover,
.search-result:focus-visible {
    background: rgba(165, 140, 235, 0.1);
}

.result-dot {
    flex: 0 0 auto;
    width: 5px;
    height: 5px;
    border-radius: 50%;
}

.result-content {
    flex: 1;
    overflow: hidden;
    font-size: 11.5px;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.search-result small {
    flex: 0 0 auto;
    color: var(--sea-dim);
    font-size: 9px;
}

.search-empty,
.search-summary {
    margin: 2px 0 0;
    padding: 7px 9px;
    color: var(--sea-dim);
    font-size: 10px;
}

.search-summary {
    border-top: 1px solid rgba(190, 160, 255, 0.08);
}

.hud-btn {
    display: inline-grid;
    place-items: center;
    width: 34px;
    height: 34px;
    flex: 0 0 auto;
    border: 1px solid rgba(190, 160, 255, 0.13);
    border-radius: 999px;
    background: rgba(14, 8, 26, 0.52);
    color: #c3b2dd;
    font: inherit;
    cursor: pointer;
    backdrop-filter: blur(16px) saturate(140%);
    -webkit-backdrop-filter: blur(16px) saturate(140%);
    transition:
        color 0.18s ease,
        border-color 0.18s ease,
        background 0.18s ease,
        transform 0.18s ease;
}

.hud-btn:hover,
.hud-btn:focus-visible {
    border-color: rgba(205, 175, 255, 0.4);
    background: rgba(14, 38, 60, 0.78);
    color: #f6edff;
}

.hud-btn:active {
    transform: scale(0.94);
}

.hud-btn.is-close {
    color: #e0d0f5;
    font-size: 21px;
    line-height: 1;
}

.hud-btn.is-close:hover {
    border-color: rgba(255, 170, 170, 0.4);
    background: rgba(80, 28, 36, 0.6);
    color: #ffe8e8;
}

.hud-icon {
    width: 15px;
    height: 15px;
    fill: none;
    stroke: currentColor;
    stroke-linecap: round;
    stroke-linejoin: round;
    stroke-width: 1.6;
}

.dots {
    margin-top: -5px;
    font-size: 17px;
    letter-spacing: 0;
    line-height: 1;
}

/* ---------- 更多菜单 ---------- */

.menu-scrim {
    position: absolute;
    inset: 0;
    z-index: 11;
}

.sea-menu {
    position: absolute;
    z-index: 12;
    top: 68px;
    right: 28px;
    width: 236px;
    padding: 10px;
    border: 1px solid rgba(195, 165, 255, 0.17);
    border-radius: 15px;
    background: rgba(16, 9, 28, 0.92);
    box-shadow:
        0 24px 64px rgba(0, 0, 0, 0.45),
        inset 0 1px 0 rgba(255, 255, 255, 0.06);
    backdrop-filter: blur(26px) saturate(150%);
    -webkit-backdrop-filter: blur(26px) saturate(150%);
}

.menu-label {
    margin: 2px 4px 8px;
    color: #9a86b8;
    font-size: 9px;
    letter-spacing: 0.16em;
}

.menu-segmented {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 3px;
    padding: 3px;
    border: 1px solid rgba(190, 160, 255, 0.1);
    border-radius: 9px;
    background: rgba(0, 0, 0, 0.22);
}

.menu-segmented button {
    padding: 6px 0;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: #b3a3cf;
    font: inherit;
    font-size: 10.5px;
    cursor: pointer;
}

.menu-segmented button.active {
    background: rgba(165, 140, 235, 0.16);
    color: #f3eaff;
}

.menu-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    margin-top: 4px;
    padding: 9px 5px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: #d4c2e8;
    font: inherit;
    font-size: 11.5px;
    text-align: left;
    cursor: pointer;
}

.menu-row:hover {
    background: rgba(165, 140, 235, 0.09);
    color: #f8f0ff;
}

.menu-value {
    color: #9a86b8;
    font-size: 10px;
}

.menu-divider {
    height: 1px;
    margin: 6px 3px;
    background: rgba(190, 160, 255, 0.09);
}

.switch {
    position: relative;
    width: 28px;
    height: 15px;
    border: 1px solid rgba(190, 160, 255, 0.2);
    border-radius: 999px;
    background: rgba(0, 0, 0, 0.24);
    transition: background 0.2s ease;
}

.switch::after {
    content: "";
    position: absolute;
    top: 2px;
    left: 2px;
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: #9a86b8;
    transition:
        transform 0.2s ease,
        background 0.2s ease;
}

.switch.on {
    border-color: rgba(196, 167, 255, 0.5);
    background: rgba(140, 105, 220, 0.32);
}

.switch.on::after {
    background: #f0e2ff;
    transform: translateX(13px);
}

/* ---------- 左侧记忆卡 ---------- */

.sea-left {
    position: absolute;
    z-index: 8;
    left: 26px;
    top: 108px;
    bottom: 138px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    width: 224px;
    padding-right: 3px;
    overflow-y: auto;
    scrollbar-width: none;
}

.sea-left::-webkit-scrollbar {
    display: none;
}

.rail-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    padding: 0 2px 2px;
    color: #8fb0cc;
    font-size: 10px;
    letter-spacing: 0.14em;
}

.rail-head small {
    color: #7a6a96;
    font-size: 9px;
    letter-spacing: 0.04em;
}

.memory-card {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 7px;
    width: 100%;
    padding: 12px 13px 13px;
    overflow: hidden;
    border: 1px solid rgba(190, 160, 255, 0.11);
    border-radius: 14px;
    background:
        linear-gradient(150deg, rgba(255, 255, 255, 0.055), rgba(255, 255, 255, 0.012)),
        rgba(13, 7, 24, 0.66);
    color: var(--sea-ink);
    font: inherit;
    text-align: left;
    cursor: pointer;
    backdrop-filter: blur(18px) saturate(140%);
    -webkit-backdrop-filter: blur(18px) saturate(140%);
    transition:
        border-color 0.2s ease,
        background 0.2s ease,
        transform 0.24s cubic-bezier(0.2, 0.8, 0.2, 1);
}

.memory-card::before {
    content: "";
    position: absolute;
    inset: 0 auto 0 0;
    width: 2px;
    background: linear-gradient(180deg, rgba(196, 167, 255, 0.8), transparent);
    opacity: 0;
    transition: opacity 0.2s ease;
}

.memory-card:hover,
.memory-card.selected {
    border-color: rgba(205, 175, 255, 0.3);
    background:
        linear-gradient(150deg, rgba(255, 255, 255, 0.08), rgba(255, 255, 255, 0.02)),
        rgba(9, 24, 42, 0.68);
    transform: translateX(3px);
}

.memory-card:hover::before,
.memory-card.selected::before {
    opacity: 1;
}

.card-meta {
    display: flex;
    align-items: center;
    gap: 6px;
    color: #7290ab;
    font-size: 9px;
    letter-spacing: 0.03em;
}

.card-type {
    color: #9dbad4;
    font-size: 9.5px;
    letter-spacing: 0.1em;
}

.card-meta time {
    margin-left: auto;
    color: #7a6a96;
    font-variant-numeric: tabular-nums;
}

.memory-card strong {
    display: -webkit-box;
    overflow: hidden;
    color: #ede0ff;
    font-size: 12.5px;
    font-weight: 450;
    line-height: 1.65;
    word-break: break-word;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
}

.card-evidence {
    display: -webkit-box;
    overflow: hidden;
    padding-top: 7px;
    border-top: 1px solid rgba(190, 160, 255, 0.08);
    color: #7e9cb7;
    font-size: 10px;
    line-height: 1.55;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
}

.card-arrow {
    position: absolute;
    right: 12px;
    bottom: 11px;
    color: rgba(200, 175, 255, 0.5);
    font-size: 12px;
    opacity: 0;
    transform: translateX(-3px);
    transition:
        opacity 0.2s ease,
        transform 0.2s ease;
}

.memory-card:hover .card-arrow {
    opacity: 1;
    transform: translateX(0);
}

.rail-all {
    align-self: flex-start;
    margin-top: 2px;
    padding: 6px 2px;
    border: 0;
    background: transparent;
    color: #7e9cb7;
    font: inherit;
    font-size: 10.5px;
    letter-spacing: 0.06em;
    cursor: pointer;
    transition: color 0.18s ease;
}

.rail-all:hover {
    color: #f0e2ff;
}

.rail-all span {
    margin-left: 5px;
}

/* ---------- 右侧记忆流 / 详情 ---------- */

.sea-right {
    position: absolute;
    z-index: 9;
    top: 92px;
    right: 26px;
    bottom: 138px;
    display: flex;
    flex-direction: column;
    width: 330px;
    padding: 16px;
    overflow: hidden;
    border: 1px solid rgba(190, 160, 255, 0.12);
    border-radius: 18px;
    background:
        linear-gradient(160deg, rgba(255, 255, 255, 0.055), rgba(255, 255, 255, 0.012)),
        rgba(14, 8, 26, 0.72);
    box-shadow:
        0 24px 70px rgba(0, 0, 0, 0.34),
        inset 0 1px 0 rgba(255, 255, 255, 0.05);
    backdrop-filter: blur(24px) saturate(145%);
    -webkit-backdrop-filter: blur(24px) saturate(145%);
}

.sea-right.has-detail {
    background:
        linear-gradient(160deg, rgba(255, 255, 255, 0.07), rgba(255, 255, 255, 0.015)),
        rgba(6, 17, 32, 0.72);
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

.sea-right h2 {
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
    background: var(--sea-accent);
    box-shadow: 0 0 8px var(--sea-accent);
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

.stream {
    flex: 1;
    min-height: 0;
    margin: 0 -6px;
    padding: 0 6px;
    overflow-y: auto;
    scrollbar-color: rgba(160, 140, 210, 0.24) transparent;
    scrollbar-width: thin;
}

.stream::-webkit-scrollbar {
    width: 4px;
}

.stream::-webkit-scrollbar-thumb {
    border-radius: 999px;
    background: rgba(160, 140, 210, 0.24);
}

.stream-item {
    display: flex;
    align-items: flex-start;
    gap: 9px;
    width: 100%;
    padding: 11px 8px;
    border: 0;
    border-bottom: 1px solid rgba(190, 160, 255, 0.055);
    border-radius: 8px;
    background: transparent;
    color: var(--sea-ink);
    font: inherit;
    text-align: left;
    cursor: pointer;
    transition: background 0.18s ease;
}

.stream-item:hover {
    background: rgba(165, 140, 235, 0.07);
}

.stream-item .type-dot {
    margin-top: 5px;
}

.stream-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
}

.stream-main strong {
    display: -webkit-box;
    overflow: hidden;
    color: #e2d6f5;
    font-size: 11.5px;
    font-weight: 450;
    line-height: 1.55;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
}

.stream-main small {
    color: #7a6a96;
    font-size: 9px;
    font-variant-numeric: tabular-nums;
}

.stream-arrow {
    margin-top: 2px;
    color: rgba(200, 175, 255, 0.4);
    font-size: 11px;
    opacity: 0;
    transition: opacity 0.18s ease;
}

.stream-item:hover .stream-arrow {
    opacity: 1;
}

.stream-empty {
    padding: 24px 8px;
    color: #607e9a;
    font-size: 11px;
    line-height: 1.7;
    text-align: center;
}

.type-dot {
    display: inline-block;
    flex: 0 0 auto;
    width: 5px;
    height: 5px;
    border-radius: 50%;
    box-shadow: 0 0 7px currentColor;
}

/* ---------- 底部筛选与时间轴 ---------- */

.sea-bottom {
    position: absolute;
    z-index: 10;
    left: 50%;
    bottom: 18px;
    width: min(900px, calc(100vw - 48px));
    padding: 11px 14px 10px;
    border: 1px solid rgba(190, 160, 255, 0.13);
    border-radius: 18px;
    background:
        linear-gradient(160deg, rgba(255, 255, 255, 0.055), rgba(255, 255, 255, 0.01)),
        rgba(4, 12, 24, 0.74);
    box-shadow:
        0 22px 60px rgba(0, 0, 0, 0.38),
        inset 0 1px 0 rgba(255, 255, 255, 0.06);
    backdrop-filter: blur(24px) saturate(145%);
    -webkit-backdrop-filter: blur(24px) saturate(145%);
    transform: translateX(-50%);
}

.chip-row {
    display: flex;
    align-items: center;
    gap: 6px;
    overflow-x: auto;
    padding-bottom: 2px;
    scrollbar-width: none;
}

.chip-row::-webkit-scrollbar {
    display: none;
}

.chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex: 0 0 auto;
    height: 27px;
    padding: 0 10px;
    border: 1px solid rgba(190, 160, 255, 0.11);
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.025);
    color: #b3a3cf;
    font: inherit;
    font-size: 10.5px;
    letter-spacing: 0.03em;
    cursor: pointer;
    transition:
        color 0.18s ease,
        border-color 0.18s ease,
        background 0.18s ease;
}

.chip .type-dot {
    color: var(--chip-color, #c4a7ff);
    background: var(--chip-color, #c4a7ff) !important;
    box-shadow: 0 0 7px var(--chip-color, #c4a7ff);
}

.chip:hover {
    border-color: rgba(205, 175, 255, 0.26);
    color: #f0e2ff;
}

.chip.active {
    border-color: rgba(196, 167, 255, 0.46);
    background: rgba(140, 105, 220, 0.16);
    color: #f8f0ff;
}

.chip-lens {
    border-style: dashed;
}

.chip-lens.active {
    border-style: solid;
    border-color: rgba(255, 209, 138, 0.4);
    background: rgba(255, 209, 138, 0.1);
    color: #ffe4b4;
}

.chip-divider {
    flex: 0 0 1px;
    width: 1px;
    height: 16px;
    margin: 0 3px;
    background: rgba(190, 160, 255, 0.1);
}

.timeline {
    display: flex;
    align-items: center;
    gap: 9px;
    margin-top: 8px;
    padding-top: 8px;
    border-top: 1px solid rgba(190, 160, 255, 0.07);
}

.timeline-play,
.timeline-reset {
    display: inline-grid;
    place-items: center;
    width: 25px;
    height: 25px;
    flex: 0 0 auto;
    border: 1px solid rgba(190, 160, 255, 0.13);
    border-radius: 7px;
    background: rgba(255, 255, 255, 0.03);
    color: #a9c6de;
    font: inherit;
    font-size: 9px;
    line-height: 1;
    cursor: pointer;
    transition:
        color 0.18s ease,
        border-color 0.18s ease,
        background 0.18s ease;
}

.timeline-play:hover,
.timeline-reset:hover {
    border-color: rgba(205, 175, 255, 0.34);
    background: rgba(140, 105, 220, 0.12);
    color: #f8f0ff;
}

.timeline-range {
    flex: 1;
    min-width: 80px;
    height: 2px;
    margin: 0;
    appearance: none;
    border-radius: 999px;
    background: linear-gradient(
        90deg,
        rgba(196, 167, 255, 0.7) 0%,
        rgba(196, 167, 255, 0.7) var(--progress, 50%),
        rgba(190, 160, 255, 0.14) var(--progress, 50%),
        rgba(190, 160, 255, 0.14) 100%
    );
    outline: none;
}

.timeline-range::-webkit-slider-thumb {
    width: 11px;
    height: 11px;
    appearance: none;
    border: 2px solid #f0e2ff;
    border-radius: 50%;
    background: #6fc8ff;
    box-shadow: 0 0 12px rgba(180, 140, 255, 0.7);
    cursor: pointer;
}

.timeline-range::-moz-range-thumb {
    width: 9px;
    height: 9px;
    border: 2px solid #f0e2ff;
    border-radius: 50%;
    background: #6fc8ff;
    box-shadow: 0 0 12px rgba(180, 140, 255, 0.7);
    cursor: pointer;
}

.timeline-label {
    flex: 0 0 auto;
    color: #9a86b8;
    font-size: 9.5px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
}

/* ---------- 空态 / 加载 ---------- */

.sea-overlay {
    position: absolute;
    inset: 0;
    z-index: 14;
    display: grid;
    place-content: center;
    justify-items: center;
    gap: 9px;
    padding: 24px;
    background: rgba(6, 3, 12, 0.34);
    color: #8fb0cc;
    font-size: 12px;
    text-align: center;
    pointer-events: none;
}

.sea-overlay.is-error {
    background: rgba(6, 3, 12, 0.6);
}

.sea-overlay strong {
    color: #f2e9ff;
    font-size: 15px;
    font-weight: 500;
    letter-spacing: 0.06em;
}

.sea-overlay span {
    max-width: 360px;
    line-height: 1.7;
}

.overlay-retry {
    margin-top: 4px;
    padding: 6px 14px;
    border: 1px solid rgba(190, 160, 255, 0.28);
    border-radius: 999px;
    background: rgba(140, 105, 220, 0.14);
    color: #f3eaff;
    font: inherit;
    font-size: 11px;
    cursor: pointer;
    pointer-events: auto;
}

.loader-ring {
    width: 28px;
    height: 28px;
    border: 1px solid rgba(196, 167, 255, 0.18);
    border-top-color: #c4a7ff;
    border-radius: 50%;
    animation: sea-spin 1.1s linear infinite;
}

@keyframes sea-spin {
    to {
        transform: rotate(360deg);
    }
}

/* ---------- 过渡 ---------- */

.sea-pop-enter-active,
.sea-pop-leave-active {
    transition:
        opacity 0.16s ease,
        transform 0.16s ease;
}

.sea-pop-enter-from,
.sea-pop-leave-to {
    opacity: 0;
    transform: translateY(-4px);
}

/* ---------- 响应式 ---------- */

@media (max-width: 1180px) {
    .sea-left {
        display: none;
    }

    .sea-right {
        width: 310px;
    }

    .sea-stats {
        gap: 12px;
    }
}

@media (max-width: 980px) {
    .sea-top {
        gap: 16px;
        padding: 16px 16px 0;
    }

    .sea-brand {
        min-width: 0;
    }

    .sea-title-row h1 {
        font-size: 23px;
    }

    .sea-subtitle {
        display: none;
    }

    .sea-stats {
        display: none;
    }

    .sea-actions {
        gap: 6px;
    }

    .sea-search {
        width: 172px;
    }

    .sea-search:focus-within,
    .sea-search.is-open {
        width: 236px;
    }

    .sea-right {
        top: 82px;
        right: 12px;
        bottom: 132px;
        width: min(300px, calc(100vw - 24px));
    }

    .sea-bottom {
        bottom: 12px;
        width: calc(100vw - 24px);
        padding: 10px 11px 9px;
    }

    .search-pop {
        width: 300px;
    }

    .sea-menu {
        top: 60px;
        right: 16px;
    }
}

@media (max-width: 760px) {
    .sea-right {
        display: none;
    }

    .sea-search {
        width: 34px;
        padding: 0 9px;
    }

    .sea-search input,
    .search-kbd {
        display: none;
    }

    .sea-search:focus-within,
    .sea-search.is-open {
        position: absolute;
        right: 0;
        top: 0;
        z-index: 2;
        width: min(280px, calc(100vw - 120px));
        padding: 0 10px;
    }

    .sea-search:focus-within input,
    .sea-search.is-open input,
    .sea-search:focus-within .search-kbd,
    .sea-search.is-open .search-kbd {
        display: block;
    }

    .sea-search:focus-within + .hud-btn,
    .sea-search.is-open + .hud-btn {
        opacity: 0;
        pointer-events: none;
    }
}

@media (prefers-reduced-motion: reduce) {
    .loader-ring {
        animation: none;
    }

    .memory-card,
    .hud-btn,
    .chip,
    .search-result,
    .sea-search {
        transition: none;
    }
}
</style>
