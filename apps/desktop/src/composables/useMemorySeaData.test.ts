import { describe, expect, it } from "vitest";
import { ref } from "vue";
import type { MemoryGraphNode, MemoryGraphResponse } from "@/types/knowledge";
import { useMemorySeaData, type MemorySeaLens } from "./useMemorySeaData";

describe("useMemorySeaData", () => {
  it("derives filtered scene nodes, timeline state and lifecycle chains", () => {
    const coffee = node("memory-1", "用户喜欢咖啡。", {
      status: "superseded",
      created_at: "2026-11-01T00:00:00.000Z",
    });
    const tea = node("memory-2", "用户现在喜欢乌龙茶。", {
      status: "active",
      created_at: "2026-11-20T00:00:00.000Z",
    });
    const travel = node("memory-3", "用户想再去大理。", {
      type: "goal",
      subject: "旅行目的地",
      cluster_id: "goal:旅行目的地",
      created_at: "2026-11-25T00:00:00.000Z",
    });
    const graph = ref<MemoryGraphResponse>({
      nodes: [coffee, tea, travel],
      edges: [
        {
          id: "superseded:memory-1:memory-2",
          type: "superseded_by",
          source: coffee.id,
          target: tea.id,
        },
      ],
      clusters: [],
      stats: { total: 3, active: 2, superseded: 1, deleted: 0 },
    });
    const search = ref("");
    const typeFilter = ref("");
    const statusFilter = ref("");
    const lens = ref<MemorySeaLens>("all");
    const timelineValue = ref(Date.parse("2026-11-21T00:00:00.000Z"));
    const selectedId = ref<string | null>(tea.id);

    const data = useMemorySeaData({
      graph,
      search,
      typeFilter,
      statusFilter,
      lens,
      timelineValue,
      selectedId,
    });

    expect(data.sceneNodes.value).toHaveLength(3);
    expect(data.sceneEdges.value).toHaveLength(1);
    expect(data.nodesAtTime.value.map((item) => item.id)).toEqual([coffee.id, tea.id]);
    expect(data.selectedNode.value?.id).toBe(tea.id);
    expect(data.lifecycleChain.value.map((item) => item.id)).toEqual([coffee.id, tea.id]);

    search.value = "乌龙";
    expect(data.sceneNodes.value.map((item) => item.id)).toEqual([tea.id]);

    search.value = "";
    statusFilter.value = "active";
    expect(data.sceneNodes.value.map((item) => item.id)).toEqual([tea.id, travel.id]);

    typeFilter.value = "goal";
    expect(data.sceneNodes.value.map((item) => item.id)).toEqual([travel.id]);
  });
});

function node(
  id: string,
  content: string,
  overrides: Partial<MemoryGraphNode> = {},
): MemoryGraphNode {
  return {
    id,
    type: "preference",
    subject: "常喝饮品",
    content,
    evidence: content,
    importance: 0.8,
    confidence: 0.9,
    source: "conversation",
    source_user_message_id: `user-${id}`,
    source_assistant_message_id: `assistant-${id}`,
    status: "active",
    superseded_by: null,
    pinned: false,
    pinned_at: null,
    last_confirmed_at: "2026-11-20T00:00:00.000Z",
    created_at: "2026-11-20T00:00:00.000Z",
    updated_at: "2026-11-20T00:00:00.000Z",
    cluster_id: "preference:常喝饮品",
    ...overrides,
  };
}
