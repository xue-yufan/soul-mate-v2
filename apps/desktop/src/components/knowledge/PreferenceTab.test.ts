import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import PreferenceTab from "./PreferenceTab.vue";
import { memoryApi } from "@/api/memory";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PreferenceTab", () => {
  it("shows inferred preference profiles and their sources", async () => {
    vi.spyOn(memoryApi, "preferences").mockResolvedValue({
      total: 1,
      items: [
        {
          topicKey: "preference:手作偏好",
          label: "手作偏好",
          type: "preference",
          score: 0.78,
          confidence: 0.9,
          signalCount: 2,
          sourceFactIds: ["fact-1"],
          sourceContents: ["用户喜欢羊毛毡。"],
          lastSignalAt: "2026-11-25T00:00:00.000Z",
          expiresAt: "2026-12-02T00:00:00.000Z",
          updatedAt: "2026-11-25T00:00:00.000Z",
        },
      ],
    });
    vi.spyOn(memoryApi, "recalculatePreferences").mockResolvedValue({
      total: 1,
      items: [],
    });

    const wrapper = mount(PreferenceTab, {
      props: { enabled: true },
    });
    await flushPromises();

    expect(wrapper.text()).toContain("静默偏好画像");
    expect(wrapper.text()).toContain("不会自动影响 Agent");
    expect(wrapper.text()).toContain("手作偏好");
    expect(wrapper.text()).toContain("78%");
    expect(wrapper.text()).toContain("用户喜欢羊毛毡");
    wrapper.unmount();
  });
});
