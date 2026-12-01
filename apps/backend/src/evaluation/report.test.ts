import { describe, expect, it } from "vitest";
import type { ConversationResult } from "./conversations.js";
import {
  compareEvaluationReports,
  summarizeEvaluationResults,
  type EvaluationReport,
} from "./report.js";

function result(
  run: number,
  chars: number,
  passed: boolean,
): ConversationResult {
  return {
    scenarioId: "sample",
    category: "casual",
    intent: "chat",
    selectedIntent: "chat",
    run,
    kernel: "rust",
    response: "x".repeat(chars),
    metrics: {
      chars,
      paragraphs: 2,
      sentences: 2,
      questions: 0,
      listLines: 0,
      assistantPhraseHits: [],
    },
    checks: [],
    passed,
    score: passed ? 1 : 0,
    tokensIn: 10,
    tokensOut: 20,
  };
}

function report(
  results: ConversationResult[],
  generatedAt: string,
): EvaluationReport {
  const aggregate = summarizeEvaluationResults(results, 1, 2);
  return {
    schema_version: 2,
    generated_at: generatedAt,
    suite: { name: "test", scenario_count: 1 },
    kernel: { requested: "configured", actual: "rust" },
    model: { provider: "test", name: "test" },
    summary: aggregate.summary,
    scenario_summaries: aggregate.scenarios,
    results,
  };
}

describe("evaluation report", () => {
  it("uses majority pass rate and median character count", () => {
    const aggregate = summarizeEvaluationResults(
      [result(1, 100, true), result(2, 300, false), result(3, 120, true)],
      1,
      3,
    );
    expect(aggregate.summary).toMatchObject({
      passed_scenarios: 1,
      stable_passed_scenarios: 0,
      passed_attempts: 2,
    });
    expect(aggregate.scenarios[0]).toMatchObject({
      pass_rate: 2 / 3,
      median_chars: 120,
    });
  });

  it("reports scenario and summary regressions against a baseline", () => {
    const baseline = report(
      [result(1, 100, true), result(2, 110, true)],
      "2026-11-19T00:00:00.000Z",
    );
    const current = report(
      [result(1, 200, false), result(2, 220, false)],
      "2026-11-20T00:00:00.000Z",
    );
    const comparison = compareEvaluationReports(current, baseline);

    expect(comparison.regressions).toEqual(["sample"]);
    expect(comparison.summary_deltas.passed_scenarios).toBe(-1);
    expect(comparison.scenarios[0]).toMatchObject({
      pass_rate_delta: -1,
      score_delta: -1,
    });
  });
});
