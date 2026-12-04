import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentKernel } from "@soul-mate/agent-contracts";
import { TypeScriptAgentKernel } from "@soul-mate/agent-ts";
import { RustSidecarKernel } from "../agent/rust-kernel.js";
import { loadSettings } from "../config/settings.js";
import { OpenAICompatibleModel } from "../model/openai-compatible.js";
import { Persona } from "../persona/index.js";
import { KernelConversationExecutor } from "./agent-evaluation.js";
import {
  judgeConversation,
  readConversationSuite,
  runConversationPlan,
  type ConversationResult,
} from "./conversations.js";
import {
  compareEvaluationReports,
  summarizeEvaluationResults,
  type EvaluationReport,
} from "./report.js";

interface CliOptions {
  suiteFile: string;
  outputFile?: string;
  baselineFile?: string;
  kernel: KernelMode;
  repetitions: number;
  judge: boolean;
  dryRun: boolean;
}

type KernelMode = "configured" | "rust" | "typescript";

const defaultSuiteFile = fileURLToPath(
  new URL("../../evals/conversations.yaml", import.meta.url),
);
const options = parseArgs(process.argv.slice(2));
const suite = readConversationSuite(options.suiteFile);

if (options.dryRun) {
  console.log(`评测集：${suite.name}`);
  console.log(`场景数：${suite.scenarios.length}`);
  console.log(`内核：${options.kernel}`);
  console.log(`重复次数：${options.repetitions}`);
  for (const scenario of suite.scenarios) {
    console.log(`- ${scenario.id} [${scenario.category}/${scenario.intent}]`);
  }
  process.exit(0);
}

const settings = loadSettings();
const persona = new Persona(settings.persona.file);
const model = new OpenAICompatibleModel(settings.model);
const controller = new AbortController();
process.once("SIGINT", () => controller.abort(new Error("用户取消评测")));
const kernelSelection = createKernel(options.kernel, settings);
const executor = new KernelConversationExecutor({
  kernel: kernelSelection.kernel,
  kernelLabel: kernelSelection.actual,
  model,
  modelName: settings.model.model,
  systemPrompt: persona.prompt,
  historyTurns: settings.agent.history_turns,
  maxToolSteps: settings.agent.max_tool_steps,
  runTimeoutMs: settings.agent.run_timeout_s * 1_000,
});

try {
  const results = await runConversationPlan({
    suite,
    repetitions: options.repetitions,
    execute: (scenario, repetition) =>
      executor.execute(scenario, repetition),
    signal: controller.signal,
    onResult: (result) => {
      printResult(result);
    },
  });

  if (options.judge) {
    for (const result of results) {
      const scenario = suite.scenarios.find(
        (candidate) => candidate.id === result.scenarioId,
      );
      if (!scenario) continue;
      try {
        result.judge = await judgeConversation({
          scenario,
          response: result.response,
          model,
          signal: controller.signal,
        });
        console.log(
          `  评审 ${result.scenarioId} run=${result.run}: ` +
            `overall=${result.judge.overall}/5 ${result.judge.reason}`,
        );
      } catch (error) {
        console.warn(
          `  评审失败 ${result.scenarioId} run=${result.run}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }

  const aggregate = summarizeEvaluationResults(
    results,
    suite.scenarios.length,
    options.repetitions,
  );
  const report: EvaluationReport = {
    schema_version: 2,
    generated_at: new Date().toISOString(),
    suite: {
      name: suite.name,
      ...(suite.description ? { description: suite.description } : {}),
      scenario_count: suite.scenarios.length,
    },
    kernel: {
      requested: options.kernel,
      actual: kernelSelection.actual,
    },
    model: {
      provider: settings.model.provider,
      name: settings.model.model,
    },
    summary: aggregate.summary,
    scenario_summaries: aggregate.scenarios,
    results,
  };
  if (options.baselineFile) {
    const baseline = readBaseline(options.baselineFile);
    report.baseline = compareEvaluationReports(report, baseline);
    printBaseline(report.baseline);
  }
  printSummary(report);
  if (options.outputFile) {
    const output = options.outputFile;
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`, "utf-8");
    console.log(`报告：${output}`);
  }

  const judgedFailures = results.some(
    (result) => result.judge !== undefined && result.judge.overall < 3,
  );
  if (
    aggregate.summary.passed_scenarios < suite.scenarios.length ||
    judgedFailures ||
    (report.baseline?.regressions.length ?? 0) > 0
  ) {
    process.exitCode = 1;
  }
} finally {
  await executor.close();
}

function printResult(result: ConversationResult): void {
  const status = result.passed ? "PASS" : "FAIL";
  console.log(
    `\n[${status}] ${result.scenarioId} run=${result.run} ` +
      `kernel=${result.kernel} route=${result.selectedIntent ?? "unknown"} ` +
      `chars=${result.metrics.chars} paragraphs=${result.metrics.paragraphs} ` +
      `score=${(result.score * 100).toFixed(0)}%`,
  );
  console.log(
    result.response.length > 320
      ? `${result.response.slice(0, 320)}…`
      : result.response,
  );
  for (const check of result.checks.filter((item) => !item.passed)) {
    console.log(`  - ${check.name}: ${check.detail}`);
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

function printSummary(report: EvaluationReport): void {
  const summary = report.summary;
  console.log(
    `\n完成：${summary.passed_scenarios}/${summary.scenario_count} 场景多数通过，` +
      `${summary.stable_passed_scenarios}/${summary.scenario_count} 场景稳定通过；` +
      `尝试通过率=${(summary.passed_attempts / summary.total_attempts * 100).toFixed(1)}%，` +
      `平均得分=${(summary.average_score * 100).toFixed(1)}%，` +
      `平均字数=${summary.average_chars.toFixed(0)}；内核=${report.kernel.actual}`,
  );
}

function printBaseline(comparison: NonNullable<EvaluationReport["baseline"]>): void {
  console.log(
    `\n基线差异：分数=${formatDelta(comparison.summary_deltas.average_score)}，` +
      `字数=${formatDelta(comparison.summary_deltas.average_chars)}，` +
      `多数通过场景=${formatDelta(comparison.summary_deltas.passed_scenarios)}`,
  );
  for (const scenario of comparison.scenarios) {
    console.log(
      `- ${scenario.scenario_id}: pass=${formatDelta(scenario.pass_rate_delta * 100)}%，` +
        `score=${formatDelta(scenario.score_delta * 100)}，` +
        `chars=${formatDelta(scenario.chars_delta)}`,
    );
  }
  if (comparison.regressions.length > 0) {
    console.log(`回归场景：${comparison.regressions.join("、")}`);
  }
}

function formatDelta(value: number | null): string {
  if (value === null) return "n/a";
  const rounded = Math.round(value * 100) / 100;
  return `${rounded >= 0 ? "+" : ""}${rounded}`;
}

function readBaseline(file: string): EvaluationReport {
  if (!fs.existsSync(file)) throw new Error(`基线文件不存在：${file}`);
  const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf-8"));
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("summary" in parsed)
  ) {
    throw new Error(`基线文件格式无效：${file}`);
  }
  return parsed as EvaluationReport;
}

function parseArgs(args: string[]): CliOptions {
  const options: CliOptions = {
    suiteFile: defaultSuiteFile,
    kernel: "configured",
    repetitions: 1,
    judge: false,
    dryRun: false,
  };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--judge") {
      options.judge = true;
    } else if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--suite") {
      const value = args[index + 1];
      if (!value) throw new Error("--suite 需要一个文件路径");
      options.suiteFile = resolveCliPath(value);
      index += 1;
    } else if (arg === "--output") {
      const value = args[index + 1];
      if (!value) throw new Error("--output 需要一个文件路径");
      options.outputFile = resolveCliPath(value);
      index += 1;
    } else if (arg === "--baseline") {
      const value = args[index + 1];
      if (!value) throw new Error("--baseline 需要一个文件路径");
      options.baselineFile = resolveCliPath(value);
      index += 1;
    } else if (arg === "--repeat") {
      const value = args[index + 1];
      if (!value) throw new Error("--repeat 需要一个正整数");
      options.repetitions = parsePositiveInteger(value, "--repeat");
      index += 1;
    } else if (arg === "--kernel") {
      const value = args[index + 1];
      if (
        value !== "configured" &&
        value !== "rust" &&
        value !== "typescript"
      ) {
        throw new Error("--kernel 必须是 configured、rust 或 typescript");
      }
      options.kernel = value;
      index += 1;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "用法：pnpm run eval:conversations -- " +
          "[--kernel configured|rust|typescript] [--repeat 3] " +
          "[--baseline previous.json] [--judge] " +
          "[--output report.json] [--suite file.yaml] [--dry-run]",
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

function parsePositiveInteger(value: string, name: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${name} 必须是正整数`);
  }
  return parsed;
}
