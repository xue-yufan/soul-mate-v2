import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent } from "vue";
import ConsciousnessSea from "./ConsciousnessSea3DShell.vue";
import { memoryApi } from "@/api/memory";

const wrappers: Array<{ unmount: () => void }> = [];

const Sea3DStub = defineComponent({
  name: "ConsciousnessSea3D",
  props: {
    nodes: { type: Array, default: () => [] },
    edges: { type: Array, default: () => [] },
    clusters: { type: Array, default: () => [] },
    selectedId: { type: String, default: null },
    focusedCluster: { type: String, default: null },
    timelineValue: { type: Number, default: 0 },
    showDebug: { type: Boolean, default: false },
  },
  emits: ["select", "select-cluster"],
  template: '<div data-testid="sea3d-stub" />',
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
});

describe("ConsciousnessSea", () => {
  it("默认以节点模式加载记忆星图，选中节点不会收窄场景", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn(() => 1),
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.spyOn(memoryApi, "graph").mockResolvedValue({
      nodes: [
        graphNode("memory-1", "active", "用户喜欢乌龙茶。"),
        graphNode("memory-2", "superseded", "用户以前喜欢咖啡。"),
      ],
      edges: [
        {
          id: "edge-1",
          type: "superseded_by",
          source: "memory-2",
          target: "memory-1",
        },
      ],
      clusters: [
        {
          id: "preference:常喝饮品",
          type: "preference",
          label: "常喝饮品",
          count: 2,
        },
      ],
      stats: { total: 2, active: 1, superseded: 1, deleted: 0 },
    });

    const wrapper = mount(ConsciousnessSea, {
      props: { open: true, enabled: true },
      global: {
        stubs: {
          BaseModal: {
            template: `
                            <div>
                                <slot name="header" />
                                <slot />
                            </div>
                        `,
          },
          ConsciousnessSea3D: Sea3DStub,
        },
      },
    });
    wrappers.push(wrapper);
    await flushPromises();

    expect(memoryApi.graph).toHaveBeenCalledWith({
      includeDeleted: false,
      limit: 500,
    });
    expect(wrapper.text()).toContain("意识海");
    expect(wrapper.text()).toContain("记忆星图");
    expect(wrapper.text()).toContain("1活跃");
    expect(wrapper.text()).toContain("1已取代");
    expect(wrapper.text()).toContain("记忆流");
    expect(wrapper.text()).toContain("偏好");
    expect(wrapper.text()).toContain("全部");

    const buttonTexts = wrapper.findAll("button").map((button) => button.text());
    expect(buttonTexts).not.toContain("主题");
    expect(buttonTexts).not.toContain("节点");
    expect(wrapper.find('input[type="range"]').exists()).toBe(true);

    const sea = wrapper.findComponent(Sea3DStub);
    expect(sea.props("nodes")).toHaveLength(2);

    // 从左侧卡片选中一个节点，场景仍然保留全部星点（不再按主题过滤）
    await wrapper.find(".memory-card").trigger("click");
    await flushPromises();
    expect(wrapper.find(".sea-right h2").text()).toContain("用户喜欢乌龙茶");
    expect(sea.props("nodes")).toHaveLength(2);
    expect(sea.props("selectedId")).toBe("memory-1");

    const search = wrapper.find('input[type="search"]');
    await search.trigger("focus");
    await search.setValue("乌龙茶");
    await flushPromises();
    expect(wrapper.findAll(".search-result")).toHaveLength(1);
    expect(wrapper.find(".search-result").text()).toContain("用户喜欢乌龙茶");

    await wrapper.find(".search-result").trigger("click");
    await flushPromises();
    expect(wrapper.find(".sea-right h2").text()).toContain("用户喜欢乌龙茶");
    expect(sea.props("selectedId")).toBe("memory-1");
    expect(sea.props("nodes")).toHaveLength(2);
  });
});

function graphNode(id: string, status: string, content: string) {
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
    status,
    superseded_by: status === "superseded" ? "memory-1" : null,
    pinned: false,
    pinned_at: null,
    last_confirmed_at: "2026-11-23T00:00:00.000Z",
    created_at: "2026-11-23T00:00:00.000Z",
    updated_at: "2026-11-23T00:00:00.000Z",
    cluster_id: "preference:常喝饮品",
  };
}
