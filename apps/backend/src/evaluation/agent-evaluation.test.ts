import type {
  AgentEvent,
  AgentKernel,
} from "@soul-mate/agent-contracts";
import { describe, expect, it } from "vitest";
import { KernelConversationExecutor } from "./agent-evaluation.js";
import type { ConversationScenario } from "./conversations.js";

const scenario: ConversationScenario = {
  id: "kernel-test",
  category: "routing",
  intent: "chat",
  user: "你好",
  expectations: { maxChars: 100 },
};

function kernel(events: AgentEvent[]): AgentKernel {
  return {
    id: "test",
    contractVersion: 1,
    async *run() {
      for (const event of events) yield event;
    },
    async close() {},
  };
}

describe("KernelConversationExecutor", () => {
  it("collects the selected route, text, and token usage from Agent events", async () => {
    const executor = new KernelConversationExecutor({
      kernel: kernel([
        { type: "run_started", data: {} },
        { type: "expert_selected", data: { expert: "chat" } },
        { type: "emotion", data: { emotion: "happy" } },
        { type: "text_delta", data: { text: "你" } },
        { type: "text_delta", data: { text: "好" } },
        {
          type: "run_finished",
          data: { tokens_in: 12, tokens_out: 3 },
        },
      ]),
      kernelLabel: "test-kernel",
      model: {
        async *stream() {},
      },
      modelName: "fake-model",
      systemPrompt: "测试人格",
      historyTurns: 6,
      maxToolSteps: 0,
      runTimeoutMs: 1_000,
    });

    await expect(executor.execute(scenario, 1)).resolves.toEqual({
      response: "你好",
      selectedIntent: "chat",
      kernel: "test-kernel",
      tokensIn: 12,
      tokensOut: 3,
    });
  });

  it("turns Agent error events into a failed evaluation run", async () => {
    const executor = new KernelConversationExecutor({
      kernel: kernel([
        {
          type: "error",
          data: { code: "model_error", message: "模型不可用" },
        },
      ]),
      kernelLabel: "test-kernel",
      model: {
        async *stream() {},
      },
      modelName: "fake-model",
      systemPrompt: "测试人格",
      historyTurns: 6,
      maxToolSteps: 0,
      runTimeoutMs: 1_000,
    });

    await expect(executor.execute(scenario, 1)).rejects.toThrow("模型不可用");
  });
});
