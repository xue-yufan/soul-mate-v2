import { TypeScriptAgentKernel } from "@soul-mate/agent-ts";
import type {
  ChatMessage,
  ModelStreamChunk,
} from "@soul-mate/agent-contracts";
import { describe, expect, it } from "vitest";
import { loadSettings } from "../config/settings.js";
import {
  readMemorySuite,
  runMemoryEvaluation,
  summarizeMemoryResults,
  type MemorySuite,
} from "./memory-evaluation.js";
import { fileURLToPath } from "node:url";

const suiteFile = fileURLToPath(
  new URL("../../evals/memory.yaml", import.meta.url),
);

describe("memory end-to-end evaluation", () => {
  it("loads the memory suite", () => {
    const suite = readMemorySuite(suiteFile);
    expect(suite.schemaVersion).toBe(1);
    expect(suite.scenarios).toHaveLength(9);
    expect(
      suite.scenarios.some((scenario) => scenario.category === "restore"),
    ).toBe(true);
  });

  it("summarizes repeated scenarios by majority", () => {
    const summaries = summarizeMemoryResults([
      attempt("memory", 1, true),
      attempt("memory", 2, false),
      attempt("memory", 3, true),
    ]);
    expect(summaries[0]).toEqual({
      scenarioId: "memory",
      runs: 3,
      passes: 2,
      passRate: 2 / 3,
    });
  });

  it("writes, replaces, and recalls memory in an isolated database", async () => {
    const settings = loadSettings();
    settings.agent.history_turns = 4;
    settings.agent.max_tool_steps = 0;
    settings.agent.run_timeout_s = 5;
    const suite: MemorySuite = {
      schemaVersion: 1,
      name: "memory-test",
      scenarios: [
        {
          id: "preference-change",
          category: "preference",
          steps: [
            {
              kind: "turn",
              user: "请记住，我喜欢咖啡。",
              expectations: {
                facts: [
                  {
                    status: "active",
                    contentAny: ["咖啡"],
                  },
                ],
              },
            },
            {
              kind: "turn",
              user: "我现在不喝咖啡了，喜欢乌龙茶。",
              expectations: {
                facts: [
                  {
                    status: "active",
                    contentAny: ["乌龙茶"],
                  },
                  {
                    status: "superseded",
                    contentAny: ["咖啡"],
                  },
                ],
              },
            },
            {
              kind: "turn",
              user: "我现在喜欢喝什么？",
              session: "another-session",
              expectations: {
                responseIncludes: ["乌龙茶"],
              },
            },
          ],
        },
      ],
    };
    const model = {
      async *stream(
        messages: readonly ChatMessage[],
      ): AsyncIterable<ModelStreamChunk> {
        const system =
          messages.find((message) => message.role === "system")?.content ?? "";
        if (system.includes("只把用户")) {
          yield { delta: "chat" };
          return;
        }
        if (system.includes("从对话中提取")) {
          const turn = messages.at(-1)?.content ?? "";
          yield {
            delta: turn.includes("乌龙茶")
              ? JSON.stringify([
                  {
                    type: "preference",
                    subject: "常喝饮品",
                    content: "用户现在更喜欢乌龙茶。",
                    evidence: "我现在不喝咖啡了，喜欢乌龙茶。",
                    importance: 0.8,
                    confidence: 0.9,
                  },
                ])
              : JSON.stringify([
                  {
                    type: "preference",
                    subject: "常喝饮品",
                    content: "用户喜欢咖啡。",
                    evidence: "请记住，我喜欢咖啡。",
                    importance: 0.7,
                    confidence: 0.9,
                  },
                ]),
          };
          return;
        }
        yield {
          delta: system.includes("乌龙茶")
            ? "<emotion>happy</emotion>\n你现在喜欢乌龙茶。"
            : "<emotion>neutral</emotion>\n我记住了。",
        };
      },
    };
    const kernel = new TypeScriptAgentKernel();
    try {
      const results = await runMemoryEvaluation({
        suite,
        repetitions: 1,
        settings,
        kernelOptions: {
          kernel,
          kernelLabel: "typescript",
          model,
          modelName: "fake-model",
          systemPrompt: "你是测试角色。",
          historyTurns: 4,
          maxToolSteps: 0,
          runTimeoutMs: 5_000,
        },
      });
      expect(results).toHaveLength(1);
      expect(results[0]?.passed).toBe(true);
    } finally {
      await kernel.close();
    }
  });
});

function attempt(
  scenarioId: string,
  run: number,
  passed: boolean,
) {
  return {
    scenarioId,
    category: "test",
    run,
    passed,
    steps: [],
    tokensIn: 0,
    tokensOut: 0,
  };
}
