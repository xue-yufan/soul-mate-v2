import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import MemoryTab from "./MemoryTab.vue";
import { memoryApi } from "@/api/memory";
import type { MemoryFact } from "@/types/knowledge";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("MemoryTab recall diagnostics", () => {
  it("shows selected memories and explains why recall chose them", async () => {
    vi.spyOn(memoryApi, "list").mockResolvedValue({ total: 0, items: [] });
    vi.spyOn(memoryApi, "recall").mockResolvedValue({
      query: "我想喝茶",
      text: "【相关记忆】\n- [preference] 用户喜欢乌龙茶。",
      duration_ms: 12.4,
      semantic_requested: true,
      semantic_used: false,
      semantic_fallback: true,
      groups: [
        {
          kind: "memory",
          title: "【相关记忆】",
          candidate_count: 3,
          selected_count: 1,
          items: [
            {
              id: "memory-1",
              content: "- [preference] 用户喜欢乌龙茶。",
              type: "preference",
              subject: "常喝饮品",
              lexical_score: 0.82,
              semantic_score: 0,
              final_score: 0.71,
              reasons: ["词项匹配 82%", "高置信度 90%"],
            },
          ],
        },
      ],
    });
    vi.spyOn(memoryApi, "recallMetrics").mockResolvedValue({
      requests: 1,
      empty_results: 0,
      failures: 0,
      semantic_requests: 1,
      semantic_fallbacks: 1,
      total_duration_ms: 12.4,
      average_duration_ms: 12.4,
      last_duration_ms: 12.4,
      last_selected_count: 1,
    });

    const wrapper = mount(MemoryTab, {
      props: { enabled: true },
    });
    await flushPromises();

    await wrapper.find(".diagnostic-toggle").trigger("click");
    await wrapper.find('input[aria-label="测试记忆召回"]').setValue("我想喝茶");
    await wrapper.find("form.recall-form").trigger("submit");
    await flushPromises();

    expect(memoryApi.recall).toHaveBeenCalledWith("我想喝茶");
    expect(wrapper.text()).toContain("用户喜欢乌龙茶");
    expect(wrapper.text()).toContain("词项匹配 82%");
    expect(wrapper.text()).toContain("语义不可用，已回退");
    expect(wrapper.text()).toContain("语义回退 1");
    wrapper.unmount();
  });

  it("pins a memory and resolves an active conflict from the detail actions", async () => {
    const first = memoryFact("memory-1", "用户喜欢咖啡。");
    const second = memoryFact("memory-2", "用户现在更喜欢乌龙茶。");
    vi.spyOn(memoryApi, "list").mockResolvedValue({ total: 1, items: [first] });
    vi.spyOn(memoryApi, "update").mockResolvedValue({
      ...first,
      pinned: true,
      pinned_at: "2026-12-01T00:00:00.000Z",
    });
    vi.spyOn(memoryApi, "conflicts").mockResolvedValue({
      total: 1,
      items: [
        {
          id: "same:preference:常喝饮品",
          kind: "same_subject",
          severity: "high",
          reason: "同一主题存在多条活跃记忆",
          similarity: 1,
          recommended_keep_id: first.id,
          items: [first, second],
        },
      ],
    });
    vi.spyOn(memoryApi, "resolveConflict").mockResolvedValue({
      keep: first,
      resolved_count: 1,
      resolved_ids: [second.id],
    });

    const wrapper = mount(MemoryTab, {
      props: { enabled: true },
    });
    await flushPromises();

    const pinButton = wrapper.findAll("button").find((button) => button.text() === "固定");
    await pinButton!.trigger("click");
    await flushPromises();
    expect(memoryApi.update).toHaveBeenCalledWith(first.id, { pinned: true });

    const conflictButton = wrapper
      .findAll("button.diagnostic-toggle")
      .find((button) => button.text().includes("冲突复核"));
    await conflictButton!.trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("同一主题存在多条活跃记忆");
    expect(wrapper.text()).toContain("建议保留");

    const keepButton = wrapper.findAll("button").find((button) => button.text() === "保留这一条");
    await keepButton!.trigger("click");
    await flushPromises();
    expect(memoryApi.resolveConflict).toHaveBeenCalledWith(first.id, [second.id]);
    wrapper.unmount();
  });
});

function memoryFact(id: string, content: string): MemoryFact {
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
    last_confirmed_at: "2026-12-01T00:00:00.000Z",
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
  };
}
