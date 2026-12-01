import { nextTick } from "vue";
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";

import ToolCallCard from "@/components/chat/ToolCallCard.vue";
import type { ChatMessage, ToolStatus } from "@/composables/useChat";

function toolMessage(status: ToolStatus, content = ""): ChatMessage {
  return {
    id: "tool-message-1",
    role: "tool",
    content: "",
    streaming: false,
    createdAt: 1,
    tool: {
      toolCallId: "call-1",
      name: "read_file",
      args: { path: "notes.txt" },
      status,
      content,
    },
  };
}

describe("ToolCallCard", () => {
  it("执行中展开，完成后收起，并允许手动查看详情", async () => {
    const wrapper = mount(ToolCallCard, {
      props: {
        message: toolMessage("running"),
      },
    });

    expect(wrapper.get(".tool-header").attributes("aria-expanded")).toBe("true");
    expect(wrapper.get(".tool-details-grid").attributes("aria-hidden")).toBe("false");
    expect(wrapper.text()).toContain("正在执行工具调用");

    await wrapper.setProps({ message: toolMessage("ok", "读取完成") });
    await nextTick();

    expect(wrapper.get(".tool-header").attributes("aria-expanded")).toBe("false");
    expect(wrapper.get(".tool-details-grid").attributes("aria-hidden")).toBe("true");
    expect(wrapper.text()).toContain("读取完成");

    await wrapper.get(".tool-header").trigger("click");
    await nextTick();

    expect(wrapper.get(".tool-header").attributes("aria-expanded")).toBe("true");
    expect(wrapper.get(".tool-details-grid").attributes("aria-hidden")).toBe("false");
  });
});
