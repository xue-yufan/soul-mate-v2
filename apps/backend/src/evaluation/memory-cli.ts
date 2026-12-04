import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentKernel } from "@soul-mate/agent-contracts";
import { TypeScriptAgentKernel } from "@soul-mate/agent-ts";
import { RustSidecarKernel } from "../agent/rust-kernel.js";
import { loadSettings } from "../config/settings.js";
import { OpenAICompatibleModel } from "../model/openai-compatible.js";
import { Persona } from "../persona/index.js";
import {
  readMemorySuite,
  runMemoryEvaluation,
  summarizeMemoryResults,
  type MemoryAttemptResult,
} from "./memory-evaluation.js";

type KernelMode = "configured" | "rust" | "typescript";

interface Options {
  suiteFile: string;
  outputFile?: string;
  scenario?: string;
  kernel: KernelMode;
  repetitions: number;
  dryRun: boolean;
}

const defaultSuite = fileURLToPath(
  new URL("../../evals/memory.yaml", import.meta.url),
);
const options = parseArgs(process.argv.slice(2));
const loadedSuite = readMemorySuite(options.suiteFile);
const suite = options.scenario
  ? {
      ...loadedSuite,
      scenarios: loadedSuite.scenarios.filter(
        (scenario) => scenario.id === options.scenario,
      ),
    }
  : loadedSuite;
if (suite.scenarios.length === 0) {
  throw new Error(`找不到记忆评测场景：${options.scenario}`);
}
if (options.dryRun) {
  console.log(`记忆评测集：${suite.name}`);
  console.log(`场景数：${suite.scenarios.length}`);
  console.log(`内核：${options.kernel}`);
  console.log(`重复次数：${options.repetitions}`);
  for (const scenario of suite.scenarios) {
    console.log(`- ${scenario.id} [${scenario.category}] ${scenario.steps.length} 步`);
  }
  process.exit(0);
}

const settings = loadSettings();
const persona = new Persona(settings.persona.file);
const model = new OpenAICompatibleModel(settings.model);
const selection = createKernel(options.kernel, settings);
const controller = new AbortController();
process.once("SIGINT", () => controller.abort(new Error("用户取消记忆评测")));
const attempts: MemoryAttemptResult[] = [];
try {
  const results = await runMemoryEvaluation({
    suite,
    repetitions: options.repetitions,
    settings,
    signal: controller.signal,
    kernelOptions: {
      kernel: selection.kernel,
      kernelLabel: selection.actual,
      model,
      modelName: settings.model.model,
      systemPrompt: persona.prompt,
      historyTurns: settings.agent.history_turns,
      maxToolSteps: settings.agent.max_tool_steps,
      runTimeoutMs: settings.agent.run_timeout_s * 1_000,
    },
    onResult: (result) => {
      attempts.push(result);
      printAttempt(result);
    },
  });
  const summaries = summarizeMemoryResults(results);
  const passed = summaries.filter((item) => item.passRate >= 0.5).length;
  const stable = summaries.filter((item) => item.passRate === 1).length;
  console.log(
    `\n完成：${passed}/${suite.scenarios.length} 场景多数通过，` +
      `${stable}/${suite.scenarios.length} 场景稳定通过；内核=${selection.actual}`,
  );
  const report = {
    schema_version: 1,
    generated_at: new Date().toISOString(),
    suite: { name: suite.name, scenario_count: suite.scenarios.length },
    kernel: { requested: options.kernel, actual: selection.actual },
    repetitions: options.repetitions,
    summary: {
      passed_scenarios: passed,
      stable_passed_scenarios: stable,
      total_attempts: results.length,
      passed_attempts: results.filter((result) => result.passed).length,
    },
    scenarios: summaries,
    results,
  };
  if (options.outputFile) {
    fs.mkdirSync(path.dirname(options.outputFile), { recursive: true });
    fs.writeFileSync(
      options.outputFile,
      `${JSON.stringify(report, null, 2)}\n`,
      "utf-8",
    );
    console.log(`报告：${options.outputFile}`);
  }
  if (passed < suite.scenarios.length) process.exitCode = 1;
} finally {
  await selection.kernel.close();
}

function printAttempt(result: MemoryAttemptResult): void {
  console.log(
    `\n[${result.passed ? "PASS" : "FAIL"}] ${result.scenarioId} ` +
      `run=${result.run} tokens=${result.tokensIn}/${result.tokensOut}`,
  );
  for (const step of result.steps) {
    if (step.user) console.log(`  用户：${step.user}`);
    if (step.response) console.log(`  回复：${step.response.slice(0, 220)}`);
    if (step.extraction?.error) {
      console.log(`  提取失败：${step.extraction.error}`);
    } else if (step.extraction) {
      console.log(
        `  提取写入：${step.extraction.stored} 条` +
          (step.extraction.fallback ? "（规则补录）" : "") +
          (step.extraction.rejected
            ? `，拒绝无证据事实 ${step.extraction.rejected} 条`
            : "") +
          (step.extraction.raw
            ? `，原始输出：${step.extraction.raw.slice(0, 160)}`
            : ""),
      );
    }
    for (const check of step.checks.filter((item) => !item.passed)) {
      console.log(`  - ${check.name}: ${check.detail}`);
    }
  }
}

function createKernel(
  requested: KernelMode,
  settings: ReturnType<typeof loadSettings>,
): { kernel: AgentKernel; actual: string } {
  const selected =
    requested === "configured" ? settings.agent.kernel : requested;
  if (selected === "rust") {
    return {
      kernel: new RustSidecarKernel(
        settings.agent.rust_command,
        settings.agent.rust_args,
      ),
      actual: "rust",
    };
  }
  return { kernel: new TypeScriptAgentKernel(), actual: "typescript" };
}

function parseArgs(args: string[]): Options {
  const options: Options = {
    suiteFile: defaultSuite,
    kernel: "configured",
    repetitions: 1,
    dryRun: false,
  };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--suite") {
      const value = args[index + 1];
      if (!value) throw new Error("--suite 需要一个文件路径");
      options.suiteFile = resolveCliPath(value);
      index += 1;
    } else if (arg === "--output") {
      const value = args[index + 1];
      if (!value) throw new Error("--output 需要一个文件路径");
      options.outputFile = resolveCliPath(value);
      index += 1;
    } else if (arg === "--scenario") {
      const value = args[index + 1];
      if (!value) throw new Error("--scenario 需要一个场景 ID");
      options.scenario = value;
      index += 1;
    } else if (arg === "--repeat") {
      const value = Number(args[index + 1]);
      if (!Number.isInteger(value) || value < 1) {
        throw new Error("--repeat 必须是正整数");
      }
      options.repetitions = value;
      index += 1;
    } else if (arg === "--kernel") {
      const value = args[index + 1];
      if (value !== "configured" && value !== "rust" && value !== "typescript") {
        throw new Error("--kernel 必须是 configured、rust 或 typescript");
      }
      options.kernel = value;
      index += 1;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "用法：pnpm run eval:memory -- " +
          "[--kernel configured|rust|typescript] [--repeat 3] " +
          "[--scenario id] [--output report.json] " +
          "[--suite file.yaml] [--dry-run]",
      );
      process.exit(0);
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return options;
}

function resolveCliPath(value: string): string {
  return path.resolve(process.env.INIT_CWD ?? process.cwd(), value);
}
