export interface RecallCandidateInput {
  id: string;
  content: string;
  text: string;
  type: string;
  subject: string | null;
  clusterKey: string;
  lexical: number;
  importance: number;
  confidence: number;
  pinned?: boolean;
  weight?: number;
  boost?: number;
  vectorWeight?: number;
}

export interface RankedRecallCandidate {
  id: string;
  content: string;
  type: string;
  subject: string | null;
  clusterKey: string;
  lexicalScore: number;
  semanticScore: number;
  finalScore: number;
  reasons: string[];
}

export interface DiverseSelectionOptions {
  limit: number;
  maxPerCluster?: number;
}

export function calibrateMemoryRecallWeight(
  importance: number,
  confidence: number,
  recency: number,
  pinned = false,
): number {
  const base =
    clamp(importance, 0, 1) * 0.5 +
    clamp(confidence, 0, 1) * 0.3 +
    clamp(recency, 0, 1) * 0.2;
  return base * (pinned ? 1.25 : 1);
}

export function combineRecallScores(
  candidates: readonly RecallCandidateInput[],
  semanticScores: ReadonlyMap<string, number> | readonly number[] | null,
): RankedRecallCandidate[] {
  return candidates.map((candidate, index) => {
    const semantic = semanticScores
      ? "get" in semanticScores
        ? (semanticScores.get(candidate.id) ?? 0)
        : (semanticScores[index] ?? 0)
      : null;
    const vectorWeight = clamp(candidate.vectorWeight ?? 0.45, 0, 1);
    const hasSemantic = semantic !== null;
    const lexicalWeight = hasSemantic ? 1 - vectorWeight : 1;
    const contentScore =
      candidate.lexical * lexicalWeight +
      (semantic ?? 0) * (hasSemantic ? vectorWeight : 0) +
      (candidate.boost ?? 0);
    const finalScore = contentScore * Math.max(0, candidate.weight ?? 1);
    return {
      id: candidate.id,
      content: candidate.content,
      type: candidate.type,
      subject: candidate.subject,
      clusterKey: candidate.clusterKey,
      lexicalScore: roundScore(candidate.lexical),
      semanticScore: roundScore(semantic ?? 0),
      finalScore: roundScore(finalScore),
      reasons: recallReasons(candidate, semantic ?? 0),
    };
  });
}

export function selectDiverseCandidates(
  candidates: readonly RankedRecallCandidate[],
  options: DiverseSelectionOptions,
): RankedRecallCandidate[] {
  const limit = Math.max(1, Math.floor(options.limit));
  const maxPerCluster = Math.max(
    1,
    options.maxPerCluster ?? Math.ceil(limit * 0.4),
  );
  const sorted = [...candidates].sort(
    (left, right) => right.finalScore - left.finalScore,
  );
  const selected: RankedRecallCandidate[] = [];
  const selectedIds = new Set<string>();
  const clusterCounts = new Map<string, number>();

  for (const candidate of sorted) {
    if (selected.length >= limit) break;
    const clusterCount = clusterCounts.get(candidate.clusterKey) ?? 0;
    if (clusterCount >= maxPerCluster) continue;
    selected.push(candidate);
    selectedIds.add(candidate.id);
    clusterCounts.set(candidate.clusterKey, clusterCount + 1);
  }

  if (selected.length < limit) {
    for (const candidate of sorted) {
      if (selected.length >= limit) break;
      if (selectedIds.has(candidate.id)) continue;
      selected.push(candidate);
      selectedIds.add(candidate.id);
    }
  }
  return selected;
}

function recallReasons(
  candidate: RecallCandidateInput,
  semantic: number,
): string[] {
  const reasons: string[] = [];
  if (candidate.lexical >= 0.12) {
    reasons.push(`词项匹配 ${toPercent(candidate.lexical)}`);
  }
  if (semantic >= 0.35) {
    reasons.push(`语义相关 ${toPercent(semantic)}`);
  }
  if (candidate.importance >= 0.7) {
    reasons.push(`高重要性 ${toPercent(candidate.importance)}`);
  }
  if (candidate.confidence >= 0.8) {
    reasons.push(`高置信度 ${toPercent(candidate.confidence)}`);
  }
  if (candidate.pinned) {
    reasons.push("用户固定");
  }
  if (candidate.boost && candidate.boost > 0) {
    reasons.push("关键词加权");
  }
  return reasons.length > 0 ? reasons : ["主题补充召回"];
}

function toPercent(value: number): string {
  return `${Math.round(clamp(value, 0, 1) * 100)}%`;
}

function roundScore(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}
