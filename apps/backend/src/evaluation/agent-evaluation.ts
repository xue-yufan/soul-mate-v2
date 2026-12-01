import crypto from "node:crypto";
import type {
  ChatMessage,
  AgentKernel,
  ModelPort,
} from "@soul-mate/agent-contracts";
import type {
  ConversationScenario,
  EvaluationIntent,
  ScenarioExecution,
} from "./conversations.js";

export interface KernelEvaluationOptions {
  kernel: AgentKernel;
  kernelLabel: string;
  model: ModelPort;
  modelName: string;
  systemPrompt: string;
  historyTurns: number;
  maxToolSteps: number;
  runTimeoutMs: number;
}

export interface KernelTurnOptions extends KernelEvaluationOptions {
  text: string;
  sessionId: string;
  history?: ChatMessage[];
  summary?: string | null;
  recall?: string;
  requestId?: string;
  signal?: AbortSignal;
}

export interface KernelTurnResult {
  response: string;
  selectedIntent: EvaluationIntent | null;
  kernel: string;
  tokensIn: number;
  tokensOut: number;
}

export async function runKernelTurn(
  options: KernelTurnOptions,
): Promise<KernelTurnResult> {
  let response = "";
  let selectedIntent: EvaluationIntent | null = null;
  let tokensIn = 0;
  let tokensOut = 0;
  const requestId =
    options.requestId ??
    `eval-turn-${crypto.randomUUID()}`;
  const context = {
    model: options.model,
    history: {
      async loadRecent() {
        return options.history ?? [];
      },
      async loadSummary() {
        return options.summary ?? null;
      },
    },
    recall: {
      async recall() {
        return options.recall ?? "";
      },
    },
    tools: {
      async listTools() {
        return [];
      },
      async *execute() {
        yield {
          type: "tool_result" as const,
          data: {
            request_id: requestId,
            tool_call_id: "",
            tool: "evaluation",
            ok: false,
            content: "",
            error: "评测不执行工具",
            meta: {},
          },
        };
      },
    },
    systemPrompt: options.systemPrompt,
    modelName: options.modelName,
    historyTurns: options.historyTurns,
    maxToolSteps: options.maxToolSteps,
    runTimeoutMs: options.runTimeoutMs,
  };

  for await (const event of options.kernel.run(
    {
      text: options.text,
      requestId,
      sessionId: options.sessionId,
    },
    context,
    options.signal,
  )) {
    switch (event.type) {
      case "expert_selected":
        selectedIntent = event.data.expert === "info" ? "info" : "chat";
        break;
      case "text_delta":
        response += String(event.data.text ?? "");
        break;
      case "run_finished":
        tokensIn = Number(event.data.tokens_in ?? tokensIn);
        tokensOut = Number(event.data.tokens_out ?? tokensOut);
        break;
      case "error":
        throw new Error(
          String(event.data.message ?? event.data.code ?? "Agent 评测失败"),
        );
      default:
        break;
    }
  }
  return {
    response,
    selectedIntent,
    kernel: options.kernelLabel,
    tokensIn,
    tokensOut,
  };
}

export class KernelConversationExecutor {
  constructor(private readonly options: KernelEvaluationOptions) {}

  get label(): string {
    return this.options.kernelLabel;
  }

  async execute(
    scenario: ConversationScenario,
    repetition: number,
  ): Promise<ScenarioExecution> {
    const requestId =
      `eval-${scenario.id.replaceAll(/[^a-zA-Z0-9_-]/g, "-")}-` +
      `${repetition}-${crypto.randomUUID()}`;
    return runKernelTurn({
      ...this.options,
      text: scenario.user,
      requestId,
      sessionId: `evaluation-${scenario.id}`,
      history: scenario.history ?? [],
      summary: scenario.summary ?? null,
      recall: scenario.recall ?? "",
    });
  }

  async close(): Promise<void> {
    await this.options.kernel.close();
  }
}
