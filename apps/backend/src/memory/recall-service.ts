import type { RecallPort } from "@soul-mate/agent-contracts";
import type { Settings } from "../config/settings.js";
import type { Database } from "../storage/database.js";
import type { EmbeddingClient } from "./embedding-types.js";
import {
  calibrateMemoryRecallWeight,
  combineRecallScores,
  selectDiverseCandidates,
  type RecallCandidateInput,
  type RankedRecallCandidate,
} from "./recall-ranking.js";
import { lexicalScore, timeDecay } from "./text.js";
import { factFromRow, memoryClusterId } from "./types.js";

export interface RecallTraceItem {
  id: string;
  content: string;
  type: string;
  subject: string | null;
  lexical_score: number;
  semantic_score: number;
  final_score: number;
  reasons: string[];
}

export interface RecallTraceGroup {
  kind: "memory" | "worldbook" | "document";
  title: string;
  candidate_count: number;
  selected_count: number;
  items: RecallTraceItem[];
}

export interface RecallTrace {
  query: string;
  text: string;
  duration_ms: number;
  semantic_requested: boolean;
  semantic_used: boolean;
  semantic_fallback: boolean;
  groups: RecallTraceGroup[];
}

export interface RecallMetrics {
  requests: number;
  empty_results: number;
  failures: number;
  semantic_requests: number;
  semantic_fallbacks: number;
  total_duration_ms: number;
  average_duration_ms: number;
  last_duration_ms: number;
  last_selected_count: number;
}

interface BlendResult {
  items: RankedRecallCandidate[];
  semanticUsed: boolean;
  semanticFallback: boolean;
}

export class RecallService implements RecallPort {
  private readonly metricsState = {
    requests: 0,
    emptyResults: 0,
    failures: 0,
    semanticRequests: 0,
    semanticFallbacks: 0,
    totalDurationMs: 0,
    lastDurationMs: 0,
    lastSelectedCount: 0,
  };

  constructor(
    readonly settings: Settings,
    readonly db: Database,
    readonly embedding?: EmbeddingClient,
  ) {}

  private async blendScores(
    query: string,
    candidates: RecallCandidateInput[],
    semanticLimit: number,
    signal?: AbortSignal,
  ): Promise<BlendResult> {
    if (!this.embedding?.enabled || candidates.length === 0) {
      return {
        items: combineRecallScores(candidates, null),
        semanticUsed: false,
        semanticFallback: false,
      };
    }
    const ranked = this.embedding.rankCandidates
      ? await this.embedding.rankCandidates(
          query,
          candidates.map((candidate) => ({
            id: candidate.id,
            text: candidate.text,
          })),
          Math.max(1, Math.min(semanticLimit, candidates.length)),
          signal,
        )
      : null;
    const semantic =
      ranked === null
        ? await this.embedding.semanticScores(
            query,
            candidates.map((candidate) => candidate.text),
            signal,
          )
        : null;
    const semanticScores = ranked ?? semantic;
    return {
      items: combineRecallScores(candidates, semanticScores),
      semanticUsed: semanticScores !== null,
      semanticFallback: semanticScores === null,
    };
  }

  async recall(query: string, signal?: AbortSignal): Promise<string> {
    return (await this.recallWithTrace(query, signal)).text;
  }

  async recallWithTrace(
    query: string,
    signal?: AbortSignal,
  ): Promise<RecallTrace> {
    const startedAt = performance.now();
    this.metricsState.requests += 1;
    const semanticRequested = Boolean(this.embedding?.enabled);
    if (semanticRequested) this.metricsState.semanticRequests += 1;
    let semanticUsed = false;
    let semanticFallback = false;
    const groups: RecallTraceGroup[] = [];

    try {
      if (query.trim()) {
        if (this.settings.features.memory) {
          const allCandidates: RecallCandidateInput[] = this.db
            .all("SELECT * FROM memory_facts WHERE status = 'active'")
            .map((row) => {
              const fact = factFromRow(row);
              const recency = timeDecay(
                fact.last_confirmed_at || fact.created_at,
                this.settings.memory.time_decay_days,
              );
              return {
                id: fact.id,
                content: `- [${fact.type}] ${fact.content}`,
                text: fact.content,
                type: fact.type,
                subject: fact.subject,
                clusterKey: memoryClusterId(fact),
                lexical: lexicalScore(query, fact.content),
                importance: fact.importance,
                confidence: fact.confidence,
                pinned: fact.pinned,
                weight: calibrateMemoryRecallWeight(
                  fact.importance,
                  fact.confidence,
                  recency,
                  fact.pinned,
                ),
                vectorWeight: 0.45,
              };
            });
          const candidates = prefilterCandidates(
            allCandidates,
            this.settings.memory.candidate_limit,
          );
          const memoryRanked = await this.blendScores(
            query,
            candidates,
            Math.max(this.settings.memory.top_k * 4, 64),
            signal,
          );
          semanticUsed ||= memoryRanked.semanticUsed;
          semanticFallback ||= memoryRanked.semanticFallback;
          const items = selectDiverseCandidates(
            memoryRanked.items.filter((item) => item.finalScore > 0),
            { limit: Math.max(1, this.settings.memory.top_k) },
          );
          if (items.length > 0) {
            groups.push(
              traceGroup("memory", "【相关记忆】", allCandidates.length, items),
            );
          }
        }

        if (this.settings.features.rag) {
          const allEntryCandidates: RecallCandidateInput[] = this.db
            .all("SELECT * FROM worldbook WHERE status = 'active'")
            .map((row) => {
              const keywords = String(row.keywords ?? "")
                .split(",")
                .map((item) => item.trim())
                .filter(Boolean);
              const keywordHit = keywords.some((keyword) =>
                query.includes(keyword),
              );
              const text = `${String(row.title)} ${keywords.join(" ")} ${String(row.content)}`;
              return {
                id: String(row.id),
                content: `- ${String(row.title)}：${String(row.content)}`,
                text,
                type: "worldbook",
                subject: String(row.title),
                clusterKey: `worldbook:${String(row.id)}`,
                lexical: lexicalScore(query, text),
                importance: Number(row.importance ?? 0.7),
                confidence: 1,
                boost: keywordHit
                  ? this.settings.rag.worldbook_keyword_boost
                  : 0,
                vectorWeight: 0.45,
              };
            });
          const entryCandidates = prefilterCandidates(
            allEntryCandidates,
            this.settings.rag.candidate_limit,
          );
          const entryRanked = await this.blendScores(
            query,
            entryCandidates,
            Math.max(this.settings.rag.worldbook_top_k * 4, 64),
            signal,
          );
          semanticUsed ||= entryRanked.semanticUsed;
          semanticFallback ||= entryRanked.semanticFallback;
          const entries = selectDiverseCandidates(
            entryRanked.items.filter(
              (item) => item.finalScore >= this.settings.rag.min_similarity,
            ),
            {
              limit: Math.max(1, this.settings.rag.worldbook_top_k),
              maxPerCluster: 1,
            },
          );
          if (entries.length > 0) {
            groups.push(
              traceGroup(
                "worldbook",
                "【世界设定】",
                allEntryCandidates.length,
                entries,
              ),
            );
          }

          const allChunkCandidates: RecallCandidateInput[] = this.db
            .all(
              "SELECT c.id, c.content, d.id AS document_id, d.title FROM document_chunks c " +
                "JOIN documents d ON d.id = c.document_id WHERE d.status = 'active'",
            )
            .map((row) => ({
              id: String(row.id),
              content: `- 《${String(row.title)}》：${String(row.content)}`,
              text: String(row.content),
              type: "document",
              subject: String(row.title),
              clusterKey: `document:${String(row.document_id)}`,
              lexical: lexicalScore(query, String(row.content)),
              importance: 0.7,
              confidence: 1,
              vectorWeight: 0.65,
            }));
          const chunkCandidates = prefilterCandidates(
            allChunkCandidates,
            this.settings.rag.candidate_limit,
          );
          const chunkRanked = await this.blendScores(
            query,
            chunkCandidates,
            Math.max(this.settings.rag.top_k * 4, 64),
            signal,
          );
          semanticUsed ||= chunkRanked.semanticUsed;
          semanticFallback ||= chunkRanked.semanticFallback;
          const chunks = selectDiverseCandidates(
            chunkRanked.items.filter(
              (item) => item.finalScore >= this.settings.rag.min_similarity,
            ),
            { limit: Math.max(1, this.settings.rag.top_k) },
          );
          if (chunks.length > 0) {
            groups.push(
              traceGroup(
                "document",
                "【参考资料】",
                allChunkCandidates.length,
                chunks,
              ),
            );
          }
        }
      }

      const text = groups
        .map(
          (group) =>
            `${group.title}\n${group.items.map((item) => item.content).join("\n")}`,
        )
        .join("\n\n");
      const duration = performance.now() - startedAt;
      const trace: RecallTrace = {
        query,
        text,
        duration_ms: roundDuration(duration),
        semantic_requested: semanticRequested,
        semantic_used: semanticUsed,
        semantic_fallback: semanticFallback,
        groups,
      };
      this.recordMetrics(trace);
      return trace;
    } catch (error) {
      if (!signal?.aborted) this.metricsState.failures += 1;
      throw error;
    }
  }

  metrics(): RecallMetrics {
    return {
      requests: this.metricsState.requests,
      empty_results: this.metricsState.emptyResults,
      failures: this.metricsState.failures,
      semantic_requests: this.metricsState.semanticRequests,
      semantic_fallbacks: this.metricsState.semanticFallbacks,
      total_duration_ms: roundDuration(this.metricsState.totalDurationMs),
      average_duration_ms: roundDuration(
        this.metricsState.totalDurationMs /
          Math.max(1, this.metricsState.requests),
      ),
      last_duration_ms: this.metricsState.lastDurationMs,
      last_selected_count: this.metricsState.lastSelectedCount,
    };
  }

  private recordMetrics(trace: RecallTrace): void {
    const selectedCount = trace.groups.reduce(
      (total, group) => total + group.selected_count,
      0,
    );
    if (selectedCount === 0) this.metricsState.emptyResults += 1;
    if (trace.semantic_fallback) this.metricsState.semanticFallbacks += 1;
    this.metricsState.totalDurationMs += trace.duration_ms;
    this.metricsState.lastDurationMs = trace.duration_ms;
    this.metricsState.lastSelectedCount = selectedCount;
  }
}

function traceGroup(
  kind: RecallTraceGroup["kind"],
  title: string,
  candidateCount: number,
  items: RankedRecallCandidate[],
): RecallTraceGroup {
  return {
    kind,
    title,
    candidate_count: candidateCount,
    selected_count: items.length,
    items: items.map((item) => ({
      id: item.id,
      content: item.content,
      type: item.type,
      subject: item.subject,
      lexical_score: item.lexicalScore,
      semantic_score: item.semanticScore,
      final_score: item.finalScore,
      reasons: item.reasons,
    })),
  };
}

function roundDuration(value: number): number {
  return Math.round(value * 100) / 100;
}

export function prefilterCandidates<
  T extends {
    lexical: number;
    weight?: number;
    boost?: number;
  },
>(candidates: T[], limit: number): T[] {
  if (candidates.length <= limit) return candidates;
  return [...candidates]
    .sort((left, right) => {
      const leftScore =
        left.lexical + (left.boost ?? 0) + (left.weight ?? 1) * 0.01;
      const rightScore =
        right.lexical + (right.boost ?? 0) + (right.weight ?? 1) * 0.01;
      return rightScore - leftScore;
    })
    .slice(0, limit);
}
