import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import {
  MemoryExtractor,
  type MemoryExtractionResult,
} from "../memory/extractor.js";
import { MemoryService } from "../memory/fact-service.js";
import { RecallService } from "../memory/recall-service.js";
import type { MemoryFact } from "../memory/types.js";
import { Database } from "../storage/database.js";
import { SqliteHistoryPort } from "../storage/history.js";
import type { Settings } from "../config/settings.js";
import {
  runKernelTurn,
  type KernelEvaluationOptions,
} from "./agent-evaluation.js";

export interface MemoryFactMatch {
  status?: string;
  type?: string;
  subjectContains?: string;
  contentIncludes?: string[];
  contentAny?: string[];
}

export interface MemoryStepExpectations {
  responseIncludes?: string[];
  responseAny?: string[];
  responseExcludes?: string[];
  facts?: MemoryFactMatch[];
  noFacts?: MemoryFactMatch[];
  sourceIds?: boolean;
  evidence?: boolean;
}

export type MemoryScenarioStep =
  | {
      kind: "turn";
      user: string;
      session?: string;
      expectations: MemoryStepExpectations;
    }
  | {
      kind: "restore";
      match: MemoryFactMatch;
      expectations: MemoryStepExpectations;
    };

export interface MemoryScenario {
  id: string;
  category: string;
  steps: MemoryScenarioStep[];
}

export interface MemorySuite {
  schemaVersion: 1;
  name: string;
  description?: string;
  scenarios: MemoryScenario[];
}

export interface MemoryCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface MemoryStepResult {
  index: number;
  kind: "turn" | "restore";
  user?: string;
  response?: string;
  checks: MemoryCheck[];
  passed: boolean;
  extraction?: MemoryExtractionResult;
}

export interface MemoryAttemptResult {
  scenarioId: string;
  category: string;
  run: number;
  passed: boolean;
  steps: MemoryStepResult[];
  tokensIn: number;
  tokensOut: number;
}

export interface MemoryScenarioSummary {
  scenarioId: string;
  runs: number;
  passes: number;
  passRate: number;
}

export function readMemorySuite(file: string): MemorySuite {
  if (!fs.existsSync(file)) throw new Error(`记忆评测集不存在：${file}`);
  const raw: unknown = parseYaml(fs.readFileSync(file, "utf-8"));
  if (!isRecord(raw)) throw new Error("记忆评测集顶层必须是对象");
  if (raw.schema_version !== 1) {
    throw new Error("记忆评测集 schema_version 必须为 1");
  }
  if (!Array.isArray(raw.scenarios) || raw.scenarios.length === 0) {
    throw new Error("记忆评测集 scenarios 必须是非空数组");
  }
  const name = requiredString(raw.name, "name");
  const description = optionalString(raw.description);
  const seen = new Set<string>();
  const scenarios = raw.scenarios.map((value, index) =>
    parseScenario(value, `scenarios[${index}]`, seen),
  );
  return {
    schemaVersion: 1,
    name,
    ...(description ? { description } : {}),
    scenarios,
  };
}

export async function runMemoryEvaluation(input: {
  suite: MemorySuite;
  repetitions: number;
  settings: Settings;
  kernelOptions: KernelEvaluationOptions;
  signal?: AbortSignal;
  onResult?: (result: MemoryAttemptResult) => void;
}): Promise<MemoryAttemptResult[]> {
  const results: MemoryAttemptResult[] = [];
  for (let run = 1; run <= input.repetitions; run += 1) {
    for (const scenario of input.suite.scenarios) {
      if (input.signal?.aborted) throw input.signal.reason;
      const result = await runMemoryScenario({
        scenario,
        run,
        settings: input.settings,
        kernelOptions: input.kernelOptions,
        ...(input.signal ? { signal: input.signal } : {}),
      });
      results.push(result);
      input.onResult?.(result);
    }
  }
  return results;
}

export function summarizeMemoryResults(
  results: MemoryAttemptResult[],
): MemoryScenarioSummary[] {
  const grouped = new Map<string, MemoryAttemptResult[]>();
  for (const result of results) {
    const items = grouped.get(result.scenarioId) ?? [];
    items.push(result);
    grouped.set(result.scenarioId, items);
  }
  return [...grouped.entries()].map(([scenarioId, items]) => ({
    scenarioId,
    runs: items.length,
    passes: items.filter((item) => item.passed).length,
    passRate:
      items.filter((item) => item.passed).length / Math.max(1, items.length),
  }));
}

async function runMemoryScenario(input: {
  scenario: MemoryScenario;
  run: number;
  settings: Settings;
  kernelOptions: KernelEvaluationOptions;
  signal?: AbortSignal;
}): Promise<MemoryAttemptResult> {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), `soul-mate-memory-eval-${input.scenario.id}-`),
  );
  const settings = structuredClone(input.settings);
  settings.features.memory = true;
  settings.paths = {
    ...settings.paths,
    data_dir: directory,
    sqlite_path: path.join(directory, "soul_mate.db"),
    log_dir: path.join(directory, "logs"),
    log_file: path.join(directory, "logs", "backend.log"),
    chroma_dir: path.join(directory, "chroma"),
    documents_dir: path.join(directory, "documents"),
  };
  const database = new Database(settings);
  const memory = new MemoryService(settings, database);
  const history = new SqliteHistoryPort(database);
  const recall = new RecallService(settings, database);
  const extractor = new MemoryExtractor(
    settings,
    input.kernelOptions.model,
    memory,
  );
  const steps: MemoryStepResult[] = [];
  let tokensIn = 0;
  let tokensOut = 0;
  try {
    for (const [index, step] of input.scenario.steps.entries()) {
      if (input.signal?.aborted) throw input.signal.reason;
      if (step.kind === "restore") {
        const facts = allFacts(memory);
        const target = facts.find((fact) => matchesFact(fact, step.match));
        const restored = target ? memory.restore(target.id) : null;
        const checks = [
          {
            name: "restore_target",
            passed: Boolean(restored),
            detail: restored
              ? `已恢复 ${target?.id}`
              : `未找到可恢复事实：${describeMatch(step.match)}`,
          },
          ...evaluateMemoryExpectations(
            step.expectations,
            "",
            allFacts(memory),
          ),
        ];
        steps.push(stepResult(index, step, "", checks, 0, 0));
        continue;
      }

      const sessionId = `memory-eval-${input.scenario.id}-${step.session ?? "main"}`;
      const recent = await history.loadRecent(sessionId, {
        maxTurns: settings.agent.history_turns,
      });
      const summary = await history.loadSummary(sessionId);
      const recalled = await recall.recall(step.user, input.signal);
      const userId = database.insertUserMessage(sessionId, step.user);
      const turn = await runKernelTurn({
        ...input.kernelOptions,
        text: step.user,
        sessionId,
        history: recent,
        summary,
        recall: recalled,
        ...(input.signal ? { signal: input.signal } : {}),
      });
      tokensIn += turn.tokensIn;
      tokensOut += turn.tokensOut;
      const assistantId: { value: string | null } = { value: null };
      database.persistAgentMessages(
        sessionId,
        [{ role: "assistant", content: turn.response }],
        input.kernelOptions.modelName,
        turn.tokensIn,
        turn.tokensOut,
        assistantId,
      );
      const extraction = await extractor.extract({
        userText: step.user,
        assistantText: turn.response,
        sourceUserId: userId,
        sourceAssistantId: assistantId.value,
      });
      const checks = evaluateMemoryExpectations(
        step.expectations,
        turn.response,
        allFacts(memory),
      );
      steps.push({
        ...stepResult(
          index,
          step,
          turn.response,
          checks,
          turn.tokensIn,
          turn.tokensOut,
        ),
        extraction,
      });
    }
    return {
      scenarioId: input.scenario.id,
      category: input.scenario.category,
      run: input.run,
      passed: steps.every((step) => step.passed),
      steps,
      tokensIn,
      tokensOut,
    };
  } catch (error) {
    return {
      scenarioId: input.scenario.id,
      category: input.scenario.category,
      run: input.run,
      passed: false,
      steps: [
        ...steps,
        {
          index: steps.length,
          kind: "turn",
          checks: [
            {
              name: "execution",
              passed: false,
              detail: error instanceof Error ? error.message : String(error),
            },
          ],
          passed: false,
        },
      ],
      tokensIn,
      tokensOut,
    };
  } finally {
    await extractor.close();
    database.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function stepResult(
  index: number,
  step: MemoryScenarioStep,
  response: string,
  checks: MemoryCheck[],
  _tokensIn: number,
  _tokensOut: number,
): MemoryStepResult {
  return {
    index,
    kind: step.kind,
    ...(step.kind === "turn" ? { user: step.user } : {}),
    ...(response ? { response } : {}),
    checks,
    passed: checks.every((check) => check.passed),
  };
}

function evaluateMemoryExpectations(
  expected: MemoryStepExpectations,
  response: string,
  facts: MemoryFact[],
): MemoryCheck[] {
  const checks: MemoryCheck[] = [];
  if (expected.responseIncludes?.length) {
    const missing = expected.responseIncludes.filter(
      (text) => !response.includes(text),
    );
    checks.push({
      name: "response_includes",
      passed: missing.length === 0,
      detail: missing.length === 0 ? "全部命中" : `缺少：${missing.join("、")}`,
    });
  }
  if (expected.responseAny?.length) {
    const hit = expected.responseAny.find((text) => response.includes(text));
    checks.push({
      name: "response_any",
      passed: Boolean(hit),
      detail: hit
        ? `命中：${hit}`
        : `未命中：${expected.responseAny.join("、")}`,
    });
  }
  if (expected.responseExcludes?.length) {
    const hits = expected.responseExcludes.filter((text) =>
      response.includes(text),
    );
    checks.push({
      name: "response_excludes",
      passed: hits.length === 0,
      detail: hits.length === 0 ? "未出现禁用内容" : `出现：${hits.join("、")}`,
    });
  }
  for (const [index, match] of (expected.facts ?? []).entries()) {
    const hit = facts.find((fact) => matchesFact(fact, match));
    checks.push({
      name: `fact_${index + 1}`,
      passed: Boolean(hit),
      detail: hit
        ? `命中 ${hit.id}: ${hit.content}`
        : `未找到：${describeMatch(match)}`,
    });
  }
  for (const [index, match] of (expected.noFacts ?? []).entries()) {
    const hit = facts.find((fact) => matchesFact(fact, match));
    checks.push({
      name: `no_fact_${index + 1}`,
      passed: !hit,
      detail: hit ? `不应存在 ${hit.id}: ${hit.content}` : "未发现匹配事实",
    });
  }
  if (expected.sourceIds) {
    const active = facts.filter((fact) => fact.status === "active");
    const missing = active.filter(
      (fact) =>
        !fact.source_user_message_id || !fact.source_assistant_message_id,
    );
    checks.push({
      name: "source_ids",
      passed: active.length > 0 && missing.length === 0,
      detail:
        active.length === 0
          ? "没有活跃事实"
          : missing.length === 0
            ? `${active.length} 条活跃事实均有来源`
            : `${missing.length} 条缺少来源`,
    });
  }
  if (expected.evidence) {
    const active = facts.filter((fact) => fact.status === "active");
    const missing = active.filter((fact) => !fact.evidence);
    checks.push({
      name: "evidence",
      passed: active.length > 0 && missing.length === 0,
      detail:
        active.length === 0
          ? "没有活跃事实"
          : missing.length === 0
            ? `${active.length} 条活跃事实均有用户原话证据`
            : `${missing.length} 条缺少用户原话证据`,
    });
  }
  return checks;
}

function matchesFact(fact: MemoryFact, match: MemoryFactMatch): boolean {
  if (match.status && fact.status !== match.status) return false;
  if (match.type && fact.type !== match.type) return false;
  if (
    match.subjectContains &&
    !(fact.subject ?? "").includes(match.subjectContains)
  ) {
    return false;
  }
  if (match.contentIncludes?.some((text) => !fact.content.includes(text))) {
    return false;
  }
  if (
    match.contentAny?.length &&
    !match.contentAny.some((text) => fact.content.includes(text))
  ) {
    return false;
  }
  return true;
}

function allFacts(memory: MemoryService): MemoryFact[] {
  return memory.list(undefined, undefined, 500, 0).items;
}

function describeMatch(match: MemoryFactMatch): string {
  return JSON.stringify(match);
}

function parseScenario(
  value: unknown,
  location: string,
  seen: Set<string>,
): MemoryScenario {
  if (!isRecord(value)) throw new Error(`${location} 必须是对象`);
  const id = requiredString(value.id, `${location}.id`);
  if (seen.has(id)) throw new Error(`记忆评测场景 ID 重复：${id}`);
  seen.add(id);
  const category = requiredString(value.category, `${location}.category`);
  if (!Array.isArray(value.steps) || value.steps.length === 0) {
    throw new Error(`${location}.steps 必须是非空数组`);
  }
  return {
    id,
    category,
    steps: value.steps.map((step, index) =>
      parseStep(step, `${location}.steps[${index}]`),
    ),
  };
}

function parseStep(value: unknown, location: string): MemoryScenarioStep {
  if (!isRecord(value)) throw new Error(`${location} 必须是对象`);
  const expectations = isRecord(value.expectations)
    ? parseExpectations(value.expectations, `${location}.expectations`)
    : {};
  if (value.restore !== undefined) {
    if (!isRecord(value.restore)) {
      throw new Error(`${location}.restore 必须是对象`);
    }
    return {
      kind: "restore",
      match: parseFactMatch(value.restore, `${location}.restore`),
      expectations,
    };
  }
  return {
    kind: "turn",
    user: requiredString(value.user, `${location}.user`),
    ...(typeof value.session === "string" && value.session.trim()
      ? { session: value.session.trim() }
      : {}),
    expectations,
  };
}

function parseExpectations(
  value: Record<string, unknown>,
  location: string,
): MemoryStepExpectations {
  const responseIncludes = optionalStringArray(
    value.response_includes,
    `${location}.response_includes`,
  );
  const responseAny = optionalStringArray(
    value.response_any,
    `${location}.response_any`,
  );
  const responseExcludes = optionalStringArray(
    value.response_excludes,
    `${location}.response_excludes`,
  );
  const facts = Array.isArray(value.facts)
    ? value.facts.map((item, index) => {
        if (!isRecord(item)) {
          throw new Error(`${location}.facts[${index}] 必须是对象`);
        }
        return parseFactMatch(item, `${location}.facts[${index}]`);
      })
    : undefined;
  const noFacts = Array.isArray(value.no_facts)
    ? value.no_facts.map((item, index) => {
        if (!isRecord(item)) {
          throw new Error(`${location}.no_facts[${index}] 必须是对象`);
        }
        return parseFactMatch(item, `${location}.no_facts[${index}]`);
      })
    : undefined;
  return {
    ...(responseIncludes ? { responseIncludes } : {}),
    ...(responseAny ? { responseAny } : {}),
    ...(responseExcludes ? { responseExcludes } : {}),
    ...(facts ? { facts } : {}),
    ...(noFacts ? { noFacts } : {}),
    ...(typeof value.source_ids === "boolean"
      ? { sourceIds: value.source_ids }
      : {}),
    ...(typeof value.evidence === "boolean"
      ? { evidence: value.evidence }
      : {}),
  };
}

function parseFactMatch(
  value: Record<string, unknown>,
  location: string,
): MemoryFactMatch {
  const status = optionalString(value.status);
  const type = optionalString(value.type);
  const subjectContains = optionalString(value.subject_contains);
  const contentIncludes = optionalStringArray(
    value.content_includes,
    `${location}.content_includes`,
  );
  const contentAny = optionalStringArray(
    value.content_any,
    `${location}.content_any`,
  );
  return {
    ...(status ? { status } : {}),
    ...(type ? { type } : {}),
    ...(subjectContains ? { subjectContains } : {}),
    ...(contentIncludes ? { contentIncludes } : {}),
    ...(contentAny ? { contentAny } : {}),
  };
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function requiredString(value: unknown, location: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${location} 必须是非空字符串`);
  }
  return value.trim();
}

function optionalStringArray(
  value: unknown,
  location: string,
): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`${location} 必须是非空字符串数组`);
  }
  return value.map((item, index) =>
    requiredString(item, `${location}[${index}]`),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
