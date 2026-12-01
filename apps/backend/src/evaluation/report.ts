import type { ConversationResult } from "./conversations.js";

export interface ScenarioEvaluationSummary {
  scenario_id: string;
  runs: number;
  passes: number;
  pass_rate: number;
  average_score: number;
  average_chars: number;
  median_chars: number;
  average_paragraphs: number;
  average_judge_overall: number | null;
  selected_intents: string[];
}

export interface EvaluationSummary {
  scenario_count: number;
  repetitions: number;
  total_attempts: number;
  passed_scenarios: number;
  stable_passed_scenarios: number;
  passed_attempts: number;
  average_score: number;
  average_chars: number;
  average_judge_overall: number | null;
  tokens_in: number;
  tokens_out: number;
}

export interface EvaluationReport {
  schema_version: 2;
  generated_at: string;
  suite: {
    name: string;
    description?: string;
    scenario_count: number;
  };
  kernel: {
    requested: string;
    actual: string;
  };
  model: {
    provider: string;
    name: string;
  };
  summary: EvaluationSummary;
  scenario_summaries: ScenarioEvaluationSummary[];
  results: ConversationResult[];
  baseline?: BaselineComparison;
}

export interface ScenarioComparison {
  scenario_id: string;
  pass_rate_delta: number;
  score_delta: number;
  chars_delta: number;
  judge_delta: number | null;
}

export interface BaselineComparison {
  baseline_generated_at: string | null;
  summary_deltas: {
    passed_scenarios: number | null;
    average_score: number | null;
    average_chars: number | null;
    average_judge_overall: number | null;
  };
  scenarios: ScenarioComparison[];
  regressions: string[];
}

export function summarizeEvaluationResults(
  results: ConversationResult[],
  scenarioCount: number,
  repetitions: number,
): {
  summary: EvaluationSummary;
  scenarios: ScenarioEvaluationSummary[];
} {
  const grouped = new Map<string, ConversationResult[]>();
  for (const result of results) {
    const items = grouped.get(result.scenarioId) ?? [];
    items.push(result);
    grouped.set(result.scenarioId, items);
  }
  const scenarios = [...grouped.entries()].map(([scenarioId, items]) => {
    const judged = items.flatMap((item) =>
      item.judge ? [item.judge.overall] : [],
    );
    return {
      scenario_id: scenarioId,
      runs: items.length,
      passes: items.filter((item) => item.passed).length,
      pass_rate:
        items.filter((item) => item.passed).length / Math.max(1, items.length),
      average_score: mean(items.map((item) => item.score)),
      average_chars: mean(items.map((item) => item.metrics.chars)),
      median_chars: median(items.map((item) => item.metrics.chars)),
      average_paragraphs: mean(
        items.map((item) => item.metrics.paragraphs),
      ),
      average_judge_overall: judged.length === 0 ? null : mean(judged),
      selected_intents: [
        ...new Set(
          items.map((item) => item.selectedIntent ?? "unknown"),
        ),
      ],
    };
  });
  const judged = results.flatMap((item) =>
    item.judge ? [item.judge.overall] : [],
  );
  return {
    summary: {
      scenario_count: scenarioCount,
      repetitions,
      total_attempts: results.length,
      passed_scenarios: scenarios.filter((scenario) => scenario.pass_rate >= 0.5)
        .length,
      stable_passed_scenarios: scenarios.filter(
        (scenario) => scenario.pass_rate === 1,
      ).length,
      passed_attempts: results.filter((result) => result.passed).length,
      average_score: mean(results.map((result) => result.score)),
      average_chars: mean(results.map((result) => result.metrics.chars)),
      average_judge_overall: judged.length === 0 ? null : mean(judged),
      tokens_in: results.reduce((total, result) => total + result.tokensIn, 0),
      tokens_out: results.reduce((total, result) => total + result.tokensOut, 0),
    },
    scenarios,
  };
}

export function compareEvaluationReports(
  current: EvaluationReport,
  baseline: EvaluationReport,
): BaselineComparison {
  const baselineScenarios = scenarioSummariesFromReport(baseline);
  const currentScenarios = scenarioSummariesFromReport(current);
  const byId = new Map(
    baselineScenarios.map((scenario) => [scenario.scenario_id, scenario]),
  );
  const scenarios = currentScenarios.flatMap((scenario) => {
    const previous = byId.get(scenario.scenario_id);
    if (!previous) return [];
    return [
      {
        scenario_id: scenario.scenario_id,
        pass_rate_delta: scenario.pass_rate - previous.pass_rate,
        score_delta: scenario.average_score - previous.average_score,
        chars_delta: scenario.average_chars - previous.average_chars,
        judge_delta:
          scenario.average_judge_overall === null ||
          previous.average_judge_overall === null
            ? null
            : scenario.average_judge_overall -
              previous.average_judge_overall,
      },
    ];
  });
  const regressions = scenarios
    .filter(
      (scenario) =>
        scenario.pass_rate_delta < -0.01 || scenario.score_delta < -0.03,
    )
    .map((scenario) => scenario.scenario_id);
  return {
    baseline_generated_at: baseline.generated_at ?? null,
    summary_deltas: {
      passed_scenarios:
        current.summary.passed_scenarios === undefined
          ? null
          : current.summary.passed_scenarios -
            baseline.summary.passed_scenarios,
      average_score: delta(
        current.summary.average_score,
        baseline.summary.average_score,
      ),
      average_chars: delta(
        current.summary.average_chars,
        baseline.summary.average_chars,
      ),
      average_judge_overall: delta(
        current.summary.average_judge_overall,
        baseline.summary.average_judge_overall,
      ),
    },
    scenarios,
    regressions,
  };
}

function scenarioSummariesFromReport(
  report: EvaluationReport,
): ScenarioEvaluationSummary[] {
  if (Array.isArray(report.scenario_summaries)) {
    return report.scenario_summaries;
  }
  return summarizeEvaluationResults(
    report.results ?? [],
    report.summary?.scenario_count ?? 0,
    report.summary?.repetitions ?? 1,
  ).scenarios;
}

function mean(values: number[]): number {
  return values.length === 0
    ? 0
    : values.reduce((total, value) => total + value, 0) / values.length;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
    : (sorted[middle] ?? 0);
}

function delta(current: number | null, previous: number | null): number | null {
  return current === null || previous === null ? null : current - previous;
}
