import { fileURLToPath } from "node:url";
import type {
  ChatMessage,
  ModelStreamChunk,
} from "@soul-mate/agent-contracts";
import { describe, expect, it } from "vitest";
import {
  evaluateConversationResponse,
  readConversationSuite,
  runConversationPlan,
  runConversationSuite,
  type ConversationScenario,
} from "./conversations.js";

const suiteFile = fileURLToPath(
  new URL("../../evals/conversations.yaml", import.meta.url),
);

describe("conversation evaluation suite", () => {
  it("loads unique scenarios and validates expectations", () => {
    const suite = readConversationSuite(suiteFile);
    expect(suite.schemaVersion).toBe(1);
    expect(suite.scenarios.length).toBeGreaterThanOrEqual(10);
    expect(new Set(suite.scenarios.map((scenario) => scenario.id)).size).toBe(
      suite.scenarios.length,
    );
    expect(suite.scenarios.some((scenario) => scenario.intent === "info")).toBe(
      true,
    );
  });

  it("scores concrete friend-style replies and catches assistant boilerplate", () => {
    const scenario: ConversationScenario = {
      id: "test",
      category: "casual",
      intent: "chat",
      user: "我淋雨回家了。",
      expectations: {
        minChars: 20,
        maxChars: 200,
        minParagraphs: 2,
        requiredConcepts: ["雨"],
        allowLists: false,
      },
    };
    const good = evaluateConversationResponse(
      scenario,
      "<emotion>sad</emotion>\n你淋着雨回来，这一路肯定不好受。\n\n先换掉湿鞋吧，我在听。",
    );
    expect(good.passed).toBe(true);

    const bad = evaluateConversationResponse(
      scenario,
      "- 首先，你应该换鞋。\n- 希望这能帮到你。",
    );
    expect(bad.passed).toBe(false);
    expect(bad.metrics.listLines).toBe(2);
    expect(bad.metrics.assistantPhraseHits).toContain("希望这能帮到你");
  });

  it("runs scenarios with a model and strips the emotion tag", async () => {
    const suite = {
      schemaVersion: 1 as const,
      name: "test",
      scenarios: [
        {
          id: "single",
          category: "greeting",
          intent: "chat" as const,
          user: "你好",
          expectations: { minChars: 2, maxChars: 100 },
        },
      ],
    };
    const model = {
      async *stream(
        messages: readonly ChatMessage[],
      ): AsyncIterable<ModelStreamChunk> {
        expect(messages[0]?.role).toBe("system");
        expect(messages.at(-1)?.content).toBe("你好");
        yield {
          delta: "<emotion>happy</emotion>\n你来啦。",
          tokensIn: 3,
          tokensOut: 4,
        };
      },
    };
    const results = await runConversationSuite({
      suite,
      model,
      systemPrompt: "你是测试角色。",
    });
    expect(results[0]).toMatchObject({
      scenarioId: "single",
      response: "你来啦。",
      passed: true,
      tokensIn: 3,
      tokensOut: 4,
    });
  });

  it("repeats scenarios and records the route selected by the agent", async () => {
    const suite = {
      schemaVersion: 1 as const,
      name: "repeat-test",
      scenarios: [
        {
          id: "repeat",
          category: "routing",
          intent: "chat" as const,
          user: "聊一会儿",
          expectations: { minChars: 2, maxChars: 100 },
        },
      ],
    };
    const results = await runConversationPlan({
      suite,
      repetitions: 2,
      execute: async (_scenario, repetition) => ({
        response: "我在。",
        selectedIntent: "chat",
        kernel: "test-kernel",
        tokensIn: repetition,
        tokensOut: repetition + 1,
      }),
    });

    expect(results).toHaveLength(2);
    expect(results.map((result) => result.run)).toEqual([1, 2]);
    expect(results.every((result) => result.selectedIntent === "chat")).toBe(
      true,
    );
    expect(results[1]).toMatchObject({
      kernel: "test-kernel",
      tokensIn: 2,
      tokensOut: 3,
    });
  });

  it("fails the route check when the agent chooses the wrong expert", () => {
    const scenario: ConversationScenario = {
      id: "route",
      category: "routing",
      intent: "info",
      user: "今天天气如何？",
      expectations: { maxChars: 100 },
    };
    const evaluation = evaluateConversationResponse(scenario, "我查不到。", {
      selectedIntent: "chat",
    });
    expect(evaluation.checks.find((check) => check.name === "intent_route"))
      .toMatchObject({
        passed: false,
        detail: "期望 info，实际 chat",
      });
  });
});
