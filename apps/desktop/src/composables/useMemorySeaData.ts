import { computed, type Ref } from "vue";
import type { MemoryGraphCluster, MemoryGraphNode, MemoryGraphResponse } from "@/types/knowledge";

export type MemorySeaLens = "all" | "important" | "recent";

interface MemorySeaDataOptions {
  graph: Ref<MemoryGraphResponse | null>;
  search: Ref<string>;
  typeFilter: Ref<string>;
  statusFilter: Ref<string>;
  lens: Ref<MemorySeaLens>;
  timelineValue: Ref<number>;
  selectedId: Ref<string | null>;
}

export function useMemorySeaData(options: MemorySeaDataOptions) {
  const nodeById = computed(
    () =>
      new Map<string, MemoryGraphNode>(
        (options.graph.value?.nodes ?? []).map((node) => [node.id, node]),
      ),
  );
  const nodeTimeById = computed(
    () =>
      new Map<string, number>(
        (options.graph.value?.nodes ?? []).map((node) => [
          node.id,
          parseMemoryTime(node.created_at),
        ]),
      ),
  );

  const searchableNodes = computed(() => {
    const query = options.search.value.toLocaleLowerCase();
    return (options.graph.value?.nodes ?? []).filter((node) => {
      if (options.typeFilter.value && node.type !== options.typeFilter.value) return false;
      if (!query) return true;
      return [node.content, node.subject ?? "", node.evidence ?? "", node.type, node.status].some(
        (text) => text.toLocaleLowerCase().includes(query),
      );
    });
  });

  const sceneNodes = computed(() => {
    let nodes = searchableNodes.value;
    if (options.statusFilter.value) {
      nodes = nodes.filter((node) => node.status === options.statusFilter.value);
    }
    if (options.lens.value === "important") {
      nodes = nodes.filter((node) => node.importance >= 0.72);
    } else if (options.lens.value === "recent") {
      const cutoff = Date.now() - 7 * 86_400_000;
      nodes = nodes.filter((node) => parseMemoryTime(node.created_at) >= cutoff);
    }
    return nodes;
  });

  const sceneNodeIds = computed(() => new Set(sceneNodes.value.map((node) => node.id)));
  const sceneEdges = computed(() =>
    (options.graph.value?.edges ?? []).filter(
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
    return Math.min(
      100,
      Math.max(0, ((options.timelineValue.value - timelineMin.value) / span) * 100),
    );
  });

  const nodesAtTime = computed(() =>
    sceneNodes.value.filter(
      (node) => (nodeTimeById.value.get(node.id) ?? 0) <= options.timelineValue.value,
    ),
  );
  const searchResults = computed(() => searchableNodes.value);
  const selectedNode = computed(() =>
    options.selectedId.value ? (nodeById.value.get(options.selectedId.value) ?? null) : null,
  );
  const spotlightNodes = computed(() =>
    [...nodesAtTime.value]
      .filter((node) => node.status === "active")
      .sort(
        (left, right) =>
          parseMemoryTime(right.created_at) - parseMemoryTime(left.created_at) ||
          right.importance - left.importance,
      )
      .slice(0, 3),
  );
  const streamNodes = computed(() =>
    [...nodesAtTime.value]
      .sort((left, right) => parseMemoryTime(right.created_at) - parseMemoryTime(left.created_at))
      .slice(0, 40),
  );
  const stats = computed(
    () =>
      options.graph.value?.stats ?? {
        total: 0,
        active: 0,
        superseded: 0,
        deleted: 0,
      },
  );
  const lifecycleChain = computed(() => {
    if (!selectedNode.value) return [];
    return (options.graph.value?.nodes ?? [])
      .filter(
        (node) =>
          node.type === selectedNode.value?.type &&
          node.cluster_id === selectedNode.value?.cluster_id,
      )
      .sort((left, right) => parseMemoryTime(left.created_at) - parseMemoryTime(right.created_at));
  });

  return {
    nodeById,
    sceneNodes,
    sceneEdges,
    displayClusters,
    timelineMin,
    timelineMax,
    timelineProgress,
    nodesAtTime,
    searchResults,
    selectedNode,
    spotlightNodes,
    streamNodes,
    stats,
    lifecycleChain,
  };
}

export function parseMemoryTime(iso: string): number {
  const value = Date.parse(iso);
  return Number.isFinite(value) ? value : 0;
}
