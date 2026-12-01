import fs from "node:fs";
import { parse as parseYaml } from "yaml";
import type {
  ChatMessage,
  ModelPort,
} from "@soul-mate/agent-contracts";
import {
  buildChatPrompt,
  buildInfoPrompt,
  stripEmotionPrefix,
} from "@soul-mate/agent-ts";

export type EvaluationIntent = "chat" | "info";

export interface EvaluationHistoryMessage {
  role: "user" | "assistant";
  content: string;
}

export interface EvaluationExpectations {
  minChars?: number;
  maxChars?: number;
  minParagraphs?: number;
  maxParagraphs?: number;
  requiredConcepts?: string[];
  requiredAnyConcepts?: string[];
  forbiddenPhrases?: string[];
  requireQuestion?: boolean;
  allowLists?: boolean;
}

export interface ConversationScenario {
  id: string;
  category: string;
  intent: EvaluationIntent;
  user: string;
  history?: EvaluationHistoryMessage[];
  summary?: string;
  recall?: string;
  expectations: EvaluationExpectations;
  rubric?: string[];
}

export interface ConversationSuite {
  schemaVersion: 1;
  name: string;
  description?: string;
  scenarios: ConversationScenario[];
}

export interface ConversationMetrics {
  chars: number;
  paragraphs: number;
  sentences: number;
  questions: number;
  listLines: number;
  assistantPhraseHits: string[];
}

export interface EvaluationCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface ConversationResult {
  scenarioId: string;
  category: string;
  intent: EvaluationIntent;
  selectedIntent: EvaluationIntent | null;
  run: number;
  kernel: string;
  response: string;
  metrics: ConversationMetrics;
  checks: EvaluationCheck[];
  passed: boolean;
  score: number;
  tokensIn: number;
  tokensOut: number;
  judge?: ConversationJudgeResult;
}

export interface ScenarioExecution {
  response: string;
  selectedIntent?: EvaluationIntent | null;
  kernel?: string;
  tokensIn: number;
  tokensOut: number;
}

export interface ConversationJudgeResult {
  naturalness: number;
  characterConsistency: number;
  specificity: number;
  assistantToneAbsence: number;
  overall: number;
  reason: string;
}

const ASSISTANT_PHRASES = [
  "作为一个AI",
  "希望这能帮到你",
  "如果你愿意，我可以",
  "总结来说",
  "综上所述",
  "以下是",
];

export function readConversationSuite(file: string): ConversationSuite {
  if (!fs.existsSync(file)) {
    throw new Error(`评测集不存在：${file}`);
  }
  const raw: unknown = parseYaml(fs.readFileSync(file, "utf-8"));
  if (!isRecord(raw)) {
    throw new Error("评测集顶层必须是对象");
  }
  if (raw.schema_version !== 1) {
    throw new Error("评测集 schema_version 必须为 1");
  }
  const name = requiredString(raw.name, "name");
  const description = optionalString(raw.description);
  if (!Array.isArray(raw.scenarios) || raw.scenarios.length === 0) {
    throw new Error("评测集 scenarios 必须是非空数组");
  }

  const seen = new Set<string>();
  const scenarios = raw.scenarios.map((item, index) =>
    parseScenario(item, `scenarios[${index}]`, seen),
  );
  return {
    schemaVersion: 1,
    name,
    ...(description ? { description } : {}),
    scenarios,
  };
}

export async function runConversationSuite(input: {
  suite: ConversationSuite;
  model: ModelPort;
  systemPrompt: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  onResult?: (result: ConversationResult) => void;
}): Promise<ConversationResult[]> {
  return runConversationPlan({
    ...input,
    repetitions: 1,
    execute: (scenario) => runDirectScenario(input, scenario),
  });
}

export async function runConversationPlan(input: {
  suite: ConversationSuite;
  repetitions: number;
  execute: (
    scenario: ConversationScenario,
    repetition: number,
  ) => Promise<ScenarioExecution>;
  signal?: AbortSignal;
  onResult?: (result: ConversationResult) => void;
}): Promise<ConversationResult[]> {
  if (!Number.isInteger(input.repetitions) || input.repetitions < 1) {
    throw new Error("repetitions 必须是正整数");
  }
  const results: ConversationResult[] = [];
  for (let repetition = 1; repetition <= input.repetitions; repetition += 1) {
    for (const scenario of input.suite.scenarios) {
      if (input.signal?.aborted) throw input.signal.reason;
      const execution = await input.execute(scenario, repetition);
      const evaluation = evaluateConversationResponse(
        scenario,
        execution.response,
        execution.selectedIntent === undefined
          ? {}
          : { selectedIntent: execution.selectedIntent },
      );
      const result: ConversationResult = {
        scenarioId: scenario.id,
        category: scenario.category,
        intent: scenario.intent,
        selectedIntent: execution.selectedIntent ?? null,
        run: repetition,
        kernel: execution.kernel ?? "agent-ts-prompt",
        response: stripEmotionPrefix(execution.response).trim(),
        metrics: evaluation.metrics,
        checks: evaluation.checks,
        passed: evaluation.passed,
        score: evaluation.score,
        tokensIn: execution.tokensIn,
        tokensOut: execution.tokensOut,
      };
      results.push(result);
      input.onResult?.(result);
    }
  }
  return results;
}

export async function judgeConversation(input: {
  scenario: ConversationScenario;
  response: string;
  model: ModelPort;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<ConversationJudgeResult> {
  const timeout = AbortSignal.timeout(input.timeoutMs ?? 60_000);
  const signal = input.signal
    ? AbortSignal.any([input.signal, timeout])
    : timeout;
  const rubric = input.scenario.rubric?.join("\n- ") ?? "保持自然、具体和角色一致";
  const messages: ChatMessage[] = [
    {
      role: "system",
      content:
        "你是严格的对话质量评测员。请评估角色回复是否像长期相处的朋友，而不是客服或分析报告。" +
        "只输出 JSON 对象，不要 Markdown。所有分数为 1 到 5 的整数。" +
        "字段：naturalness、character_consistency、specificity、assistant_tone_absence、overall、reason。",
    },
    {
      role: "user",
      content: [
        `场景类别：${input.scenario.category}`,
        `用户：${input.scenario.user}`,
        input.scenario.recall ? `相关记忆：\n${input.scenario.recall}` : "",
        `回复：\n${input.response}`,
        `评分要求：\n- ${rubric}`,
      ]
        .filter(Boolean)
        .join("\n\n"),
    },
  ];

  let raw = "";
  for await (const chunk of input.model.stream(messages, { signal })) {
    raw += chunk.delta ?? "";
  }
  const parsed = parseJsonObject(raw);
  return {
    naturalness: score(parsed.naturalness),
    characterConsistency: score(parsed.character_consistency),
    specificity: score(parsed.specificity),
    assistantToneAbsence: score(parsed.assistant_tone_absence),
    overall: score(parsed.overall),
    reason:
      typeof parsed.reason === "string" ? parsed.reason.trim().slice(0, 500) : "",
  };
}

export function evaluateConversationResponse(
  scenario: ConversationScenario,
  response: string,
  options: { selectedIntent?: EvaluationIntent | null } = {},
): {
  metrics: ConversationMetrics;
  checks: EvaluationCheck[];
  passed: boolean;
  score: number;
} {
  const text = stripEmotionPrefix(response).trim();
  const metrics = measureResponse(text);
  const expected = scenario.expectations;
  const checks: EvaluationCheck[] = [];

  addRangeCheck(checks, "chars", metrics.chars, expected.minChars, expected.maxChars);
  addRangeCheck(
    checks,
    "paragraphs",
    metrics.paragraphs,
    expected.minParagraphs,
    expected.maxParagraphs,
  );

  if (expected.requiredConcepts?.length) {
    const missing = expected.requiredConcepts.filter(
      (concept) => !text.includes(concept),
    );
    checks.push({
      name: "required_concepts",
      passed: missing.length === 0,
      detail: missing.length === 0 ? "全部命中" : `缺少：${missing.join("、")}`,
    });
  }

  if (expected.requiredAnyConcepts?.length) {
    const hit = expected.requiredAnyConcepts.find((concept) =>
      text.includes(concept),
    );
    checks.push({
      name: "required_any_concepts",
      passed: Boolean(hit),
      detail: hit
        ? `命中：${hit}`
        : `未命中任何一项：${expected.requiredAnyConcepts.join("、")}`,
    });
  }

  if (expected.forbiddenPhrases?.length) {
    const hits = expected.forbiddenPhrases.filter((phrase) =>
      text.includes(phrase),
    );
    checks.push({
      name: "forbidden_phrases",
      passed: hits.length === 0,
      detail: hits.length === 0 ? "未出现禁用短语" : `出现：${hits.join("、")}`,
    });
  }

  const assistantPhraseHits = ASSISTANT_PHRASES.filter((phrase) =>
    text.includes(phrase),
  );
  checks.push({
    name: "assistant_boilerplate",
    passed: assistantPhraseHits.length === 0,
    detail:
      assistantPhraseHits.length === 0
        ? "未出现助手套话"
        : `出现：${assistantPhraseHits.join("、")}`,
  });

  if (expected.requireQuestion !== undefined) {
    const passed = expected.requireQuestion
      ? metrics.questions > 0
      : metrics.questions === 0;
    checks.push({
      name: "question_policy",
      passed,
      detail: `${metrics.questions} 个问句`,
    });
  }

  if (expected.allowLists === false) {
    checks.push({
      name: "list_policy",
      passed: metrics.listLines === 0,
      detail: `${metrics.listLines} 行列表`,
    });
  }

  if (options.selectedIntent !== undefined && options.selectedIntent !== null) {
    checks.push({
      name: "intent_route",
      passed: options.selectedIntent === scenario.intent,
      detail: `期望 ${scenario.intent}，实际 ${options.selectedIntent}`,
    });
  }

  const passedChecks = checks.filter((check) => check.passed).length;
  const scoreValue = checks.length === 0 ? 1 : passedChecks / checks.length;
  return {
    metrics: { ...metrics, assistantPhraseHits },
    checks,
    passed: passedChecks === checks.length,
    score: scoreValue,
  };
}

function measureResponse(text: string): ConversationMetrics {
  const nonEmptyLines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return {
    chars: Array.from(text).length,
    paragraphs: text
      .split(/\n\s*\n/)
      .map((paragraph) => paragraph.trim())
      .filter(Boolean).length,
    sentences: text
      .split(/[。！？!?]+|\n+/)
      .map((sentence) => sentence.trim())
      .filter(Boolean).length,
    questions: (text.match(/[？?]/g) ?? []).length,
    listLines: nonEmptyLines.filter((line) =>
      /^(?:[-*•]|\d+[.)、]|#{1,6}\s)/.test(line),
    ).length,
    assistantPhraseHits: [],
  };
}

function addRangeCheck(
  checks: EvaluationCheck[],
  name: string,
  value: number,
  min: number | undefined,
  max: number | undefined,
): void {
  if (min === undefined && max === undefined) return;
  const passed =
    (min === undefined || value >= min) &&
    (max === undefined || value <= max);
  checks.push({
    name,
    passed,
    detail: `${value}，范围 ${min ?? "不限"}..${max ?? "不限"}`,
  });
}

async function runDirectScenario(
  input: {
    model: ModelPort;
    systemPrompt: string;
    signal?: AbortSignal;
    timeoutMs?: number;
  },
  scenario: ConversationScenario,
): Promise<ScenarioExecution> {
  const timeout = AbortSignal.timeout(input.timeoutMs ?? 90_000);
  const signal = input.signal
    ? AbortSignal.any([input.signal, timeout])
    : timeout;
  const systemParts = [input.systemPrompt];
  if (scenario.summary) systemParts.push(`【对话摘要】\n${scenario.summary}`);
  if (scenario.recall) systemParts.push(scenario.recall);
  const basePrompt = systemParts.join("\n\n");
  const systemPrompt =
    scenario.intent === "info"
      ? buildInfoPrompt(basePrompt)
      : buildChatPrompt(basePrompt, false);
  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt },
    ...(scenario.history ?? []),
    { role: "user", content: scenario.user },
  ];

  let raw = "";
  let tokensIn = 0;
  let tokensOut = 0;
  for await (const chunk of input.model.stream(messages, { signal })) {
    raw += chunk.delta ?? "";
    tokensIn += chunk.tokensIn ?? 0;
    tokensOut += chunk.tokensOut ?? 0;
  }
  const response = stripEmotionPrefix(raw).trim();
  return {
    response,
    selectedIntent: scenario.intent,
    kernel: "agent-ts-prompt",
    tokensIn,
    tokensOut,
  };
}

function parseScenario(
  value: unknown,
  location: string,
  seen: Set<string>,
): ConversationScenario {
  if (!isRecord(value)) throw new Error(`${location} 必须是对象`);
  const id = requiredString(value.id, `${location}.id`);
  if (seen.has(id)) throw new Error(`评测场景 ID 重复：${id}`);
  seen.add(id);
  const category = requiredString(value.category, `${location}.category`);
  const user = requiredString(value.user, `${location}.user`);
  const intent = value.intent === "chat" || value.intent === "info"
    ? value.intent
    : null;
  if (!intent) throw new Error(`${location}.intent 必须是 chat 或 info`);

  const history = Array.isArray(value.history)
    ? value.history.map((message, index): EvaluationHistoryMessage => {
        if (!isRecord(message)) {
          throw new Error(`${location}.history[${index}] 必须是对象`);
        }
        if (message.role !== "user" && message.role !== "assistant") {
          throw new Error(`${location}.history[${index}].role 无效`);
        }
        return {
          role: message.role,
          content: requiredString(
            message.content,
            `${location}.history[${index}].content`,
          ),
        };
      })
    : undefined;
  const summary = optionalString(value.summary);
  const recall = optionalString(value.recall);
  const rubric = Array.isArray(value.rubric)
    ? value.rubric.map((item, index) =>
        requiredString(item, `${location}.rubric[${index}]`),
      )
    : undefined;
  return {
    id,
    category,
    intent,
    user,
    ...(history ? { history } : {}),
    ...(summary ? { summary } : {}),
    ...(recall ? { recall } : {}),
    expectations: parseExpectations(value.expectations, `${location}.expectations`),
    ...(rubric ? { rubric } : {}),
  };
}

function parseExpectations(
  value: unknown,
  location: string,
): EvaluationExpectations {
  if (!isRecord(value)) throw new Error(`${location} 必须是对象`);
  const expectations: EvaluationExpectations = {};
  const minChars = optionalNonNegativeInteger(value.min_chars, `${location}.min_chars`);
  const maxChars = optionalNonNegativeInteger(value.max_chars, `${location}.max_chars`);
  const minParagraphs = optionalNonNegativeInteger(
    value.min_paragraphs,
    `${location}.min_paragraphs`,
  );
  const maxParagraphs = optionalNonNegativeInteger(
    value.max_paragraphs,
    `${location}.max_paragraphs`,
  );
  if (
    minChars !== undefined &&
    maxChars !== undefined &&
    minChars > maxChars
  ) {
    throw new Error(`${location}.min_chars 不能大于 max_chars`);
  }
  if (
    minParagraphs !== undefined &&
    maxParagraphs !== undefined &&
    minParagraphs > maxParagraphs
  ) {
    throw new Error(`${location}.min_paragraphs 不能大于 max_paragraphs`);
  }
  if (minChars !== undefined) expectations.minChars = minChars;
  if (maxChars !== undefined) expectations.maxChars = maxChars;
  if (minParagraphs !== undefined) expectations.minParagraphs = minParagraphs;
  if (maxParagraphs !== undefined) expectations.maxParagraphs = maxParagraphs;
  const requiredConcepts = optionalStringArray(
    value.required_concepts,
    `${location}.required_concepts`,
  );
  const requiredAnyConcepts = optionalStringArray(
    value.required_any_concepts,
    `${location}.required_any_concepts`,
  );
  const forbiddenPhrases = optionalStringArray(
    value.forbidden_phrases,
    `${location}.forbidden_phrases`,
  );
  if (requiredConcepts) expectations.requiredConcepts = requiredConcepts;
  if (requiredAnyConcepts) expectations.requiredAnyConcepts = requiredAnyConcepts;
  if (forbiddenPhrases) expectations.forbiddenPhrases = forbiddenPhrases;
  if (typeof value.require_question === "boolean") {
    expectations.requireQuestion = value.require_question;
  } else if (value.require_question !== undefined) {
    throw new Error(`${location}.require_question 必须是布尔值`);
  }
  if (typeof value.allow_lists === "boolean") {
    expectations.allowLists = value.allow_lists;
  } else if (value.allow_lists !== undefined) {
    throw new Error(`${location}.allow_lists 必须是布尔值`);
  }
  return expectations;
}

function parseJsonObject(raw: string): Record<string, unknown> {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) {
    throw new Error("评审模型没有返回 JSON 对象");
  }
  const parsed: unknown = JSON.parse(raw.slice(start, end + 1));
  if (!isRecord(parsed)) throw new Error("评审模型返回的 JSON 不是对象");
  return parsed;
}

function score(value: unknown): number {
  const number = Math.round(Number(value));
  return Number.isFinite(number) ? Math.max(1, Math.min(5, number)) : 1;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${name} 必须是非空字符串`);
  }
  return value.trim();
}

function optionalString(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error("可选文本字段必须是字符串");
  const trimmed = value.trim();
  return trimmed || undefined;
}

function optionalStringArray(
  value: unknown,
  name: string,
): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`${name} 必须是非空字符串数组`);
  }
  return value.map((item, index) =>
    requiredString(item, `${name}[${index}]`),
  );
}

function optionalNonNegativeInteger(
  value: unknown,
  name: string,
): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0) {
    throw new Error(`${name} 必须是非负整数`);
  }
  return number;
}
