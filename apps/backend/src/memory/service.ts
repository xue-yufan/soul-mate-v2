import crypto from "node:crypto";
import type {
  ChatMessage,
  ModelPort,
  RecallPort,
} from "@soul-mate/agent-contracts";
import type { Settings } from "../config/settings.js";
import type { Database, MemoryExtractionJob } from "../storage/database.js";
import { newId, nowIso } from "../storage/database.js";
import { logAudit } from "../storage/audit.js";
import { lexicalScore, timeDecay } from "./text.js";
import type { EmbeddingClient } from "./embedding-types.js";
import {
  calibrateMemoryRecallWeight,
  combineRecallScores,
  selectDiverseCandidates,
  type RecallCandidateInput,
  type RankedRecallCandidate,
} from "./recall-ranking.js";

const MEMORY_EXTRACTION_VERSION = 3;

export interface MemoryFact {
  id: string;
  type: string;
  subject: string | null;
  content: string;
  evidence: string | null;
  importance: number;
  confidence: number;
  source: string | null;
  source_user_message_id: string | null;
  source_assistant_message_id: string | null;
  status: string;
  superseded_by: string | null;
  pinned: boolean;
  pinned_at: string | null;
  last_confirmed_at: string;
  created_at: string;
  updated_at: string;
}

export interface MemoryGraphNode extends MemoryFact {
  cluster_id: string;
}

export interface MemoryGraphEdge {
  id: string;
  type: "subject_thread" | "superseded_by";
  source: string;
  target: string;
}

export interface MemoryGraphCluster {
  id: string;
  type: string;
  label: string;
  count: number;
}

export interface MemoryGraph {
  nodes: MemoryGraphNode[];
  edges: MemoryGraphEdge[];
  clusters: MemoryGraphCluster[];
  stats: {
    total: number;
    active: number;
    superseded: number;
    deleted: number;
  };
}

export interface MemoryConflict {
  id: string;
  kind: "same_subject" | "near_duplicate";
  severity: "high" | "medium";
  reason: string;
  similarity: number;
  recommended_keep_id: string;
  items: MemoryFact[];
}

export interface MemoryConflictList {
  total: number;
  items: MemoryConflict[];
}

export interface MemoryConflictResolution {
  keep: MemoryFact;
  resolved_count: number;
  resolved_ids: string[];
}

function factFromRow(row: Record<string, unknown>): MemoryFact {
  return {
    id: String(row.id),
    type: String(row.type),
    subject: typeof row.subject === "string" ? row.subject : null,
    content: String(row.content),
    evidence: typeof row.evidence === "string" ? row.evidence : null,
    importance: Number(row.importance),
    confidence: Number(row.confidence ?? 0.5),
    source: typeof row.source === "string" ? row.source : null,
    source_user_message_id:
      typeof row.source_user_message_id === "string"
        ? row.source_user_message_id
        : null,
    source_assistant_message_id:
      typeof row.source_assistant_message_id === "string"
        ? row.source_assistant_message_id
        : null,
    status: String(row.status),
    superseded_by:
      typeof row.superseded_by === "string" ? row.superseded_by : null,
    pinned: Number(row.pinned ?? 0) === 1,
    pinned_at: typeof row.pinned_at === "string" ? row.pinned_at : null,
    last_confirmed_at: String(row.last_confirmed_at ?? row.updated_at),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export class MemoryService {
  constructor(
    readonly settings: Settings,
    readonly db: Database,
  ) {}

  list(
    status: string | undefined,
    type: string | undefined,
    limit: number,
    offset: number,
  ) {
    const where: string[] = [];
    const params: Array<string | number | null> = [];
    if (status) {
      where.push("status = ?");
      params.push(status);
    }
    if (type) {
      where.push("type = ?");
      params.push(type);
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const total = this.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM memory_facts ${clause}`,
      ...params,
    );
    const rows = this.db.all(
      `SELECT * FROM memory_facts ${clause} ORDER BY created_at DESC ` +
        "LIMIT ? OFFSET ?",
      ...params,
      limit,
      offset,
    );
    return { total: Number(total?.n ?? 0), items: rows.map(factFromRow) };
  }

  get(id: string): MemoryFact | null {
    const row = this.db.get("SELECT * FROM memory_facts WHERE id = ?", id);
    return row ? factFromRow(row) : null;
  }

  graph(limit: number, includeDeleted: boolean): MemoryGraph {
    const facts = this.db
      .all(
        "SELECT rowid AS _graph_rowid, * FROM memory_facts " +
          (includeDeleted ? "" : "WHERE status <> 'deleted' ") +
          "ORDER BY rowid DESC LIMIT ?",
        Math.max(1, limit),
      )
      .reverse()
      .map(factFromRow);
    const nodeIds = new Set(facts.map((fact) => fact.id));
    const nodes: MemoryGraphNode[] = facts.map((fact) => ({
      ...fact,
      cluster_id: memoryClusterId(fact),
    }));
    const edges: MemoryGraphEdge[] = [];
    for (const fact of facts) {
      if (fact.superseded_by && nodeIds.has(fact.superseded_by)) {
        edges.push({
          id: `superseded:${fact.id}:${fact.superseded_by}`,
          type: "superseded_by",
          source: fact.id,
          target: fact.superseded_by,
        });
      }
    }
    const grouped = new Map<string, MemoryFact[]>();
    for (const fact of facts) {
      if (!fact.subject) continue;
      const key = memoryClusterId(fact);
      const items = grouped.get(key) ?? [];
      items.push(fact);
      grouped.set(key, items);
    }
    for (const items of grouped.values()) {
      for (let index = 1; index < items.length; index += 1) {
        const previous = items[index - 1]!;
        const current = items[index]!;
        edges.push({
          id: `subject:${previous.id}:${current.id}`,
          type: "subject_thread",
          source: previous.id,
          target: current.id,
        });
      }
    }
    const counts = new Map<string, MemoryGraphCluster>();
    for (const node of nodes) {
      const cluster = counts.get(node.cluster_id);
      if (cluster) {
        cluster.count += 1;
      } else {
        counts.set(node.cluster_id, {
          id: node.cluster_id,
          type: node.type,
          label: node.subject ?? "未分类",
          count: 1,
        });
      }
    }
    return {
      nodes,
      edges,
      clusters: [...counts.values()].sort(
        (left, right) => right.count - left.count,
      ),
      stats: {
        total: nodes.length,
        active: nodes.filter((node) => node.status === "active").length,
        superseded: nodes.filter((node) => node.status === "superseded").length,
        deleted: nodes.filter((node) => node.status === "deleted").length,
      },
    };
  }

  update(
    id: string,
    patch: {
      subject?: string | null;
      content?: string;
      importance?: number;
      confidence?: number;
      status?: string;
      pinned?: boolean;
    },
  ): MemoryFact | null {
    const before = this.get(id);
    if (!before) return null;
    const sets: string[] = [];
    const params: Array<string | number | null> = [];
    if (patch.content !== undefined) {
      sets.push("content = ?");
      params.push(patch.content);
    }
    if (patch.subject !== undefined) {
      sets.push("subject = ?");
      params.push(patch.subject);
    }
    if (patch.importance !== undefined) {
      sets.push("importance = ?");
      params.push(patch.importance);
    }
    if (patch.confidence !== undefined) {
      sets.push("confidence = ?");
      params.push(patch.confidence);
    }
    if (patch.status !== undefined) {
      sets.push("status = ?");
      params.push(patch.status);
    }
    if (patch.pinned !== undefined) {
      sets.push("pinned = ?", "pinned_at = ?");
      params.push(patch.pinned ? 1 : 0, patch.pinned ? nowIso() : null);
    }
    sets.push("updated_at = ?");
    params.push(nowIso(), id);
    this.db.run(
      `UPDATE memory_facts SET ${sets.join(", ")} WHERE id = ?`,
      ...params,
    );
    const after = this.get(id);
    if (after) {
      logAudit(this.db, {
        eventType: "memory_fact",
        action: "update",
        targetType: "memory_fact",
        targetId: id,
        before: {
          content: before.content,
          importance: before.importance,
          confidence: before.confidence,
          status: before.status,
          pinned: before.pinned,
          pinned_at: before.pinned_at,
        },
        after: {
          content: after.content,
          importance: after.importance,
          confidence: after.confidence,
          status: after.status,
          pinned: after.pinned,
          pinned_at: after.pinned_at,
        },
      });
    }
    return after;
  }

  remove(id: string, hard: boolean): boolean {
    const before = this.get(id);
    if (!before) return false;
    if (hard) {
      this.db.run("DELETE FROM memory_facts WHERE id = ?", id);
    } else {
      this.db.run(
        "UPDATE memory_facts SET status = 'deleted', pinned = 0, pinned_at = NULL, " +
          "updated_at = ? WHERE id = ?",
        nowIso(),
        id,
      );
    }
    logAudit(this.db, {
      eventType: "memory_fact",
      action: hard ? "delete_hard" : "delete_soft",
      targetType: "memory_fact",
      targetId: id,
      before: {
        content: before.content,
        importance: before.importance,
        status: before.status,
      },
    });
    return true;
  }

  restore(id: string): MemoryFact | null {
    const before = this.get(id);
    if (
      !before ||
      (before.status !== "deleted" && before.status !== "superseded")
    ) {
      return null;
    }
    const now = nowIso();
    this.db.transaction(() => {
      if (before.subject) {
        this.db.run(
          "UPDATE memory_facts SET status = 'superseded', superseded_by = ?, " +
            "pinned = 0, pinned_at = NULL, updated_at = ? " +
            "WHERE type = ? AND subject = ? AND status = 'active' AND id <> ?",
          id,
          now,
          before.type,
          before.subject,
          id,
        );
      }
      this.db.run(
        "UPDATE memory_facts SET status = 'active', superseded_by = NULL, " +
          "last_confirmed_at = ?, updated_at = ? WHERE id = ?",
        now,
        now,
        id,
      );
    });
    const restored = this.get(id);
    if (restored) {
      logAudit(this.db, {
        eventType: "memory_fact",
        action: "restore",
        targetType: "memory_fact",
        targetId: id,
        before: { status: before.status },
        after: {
          status: restored.status,
          superseded_by: restored.superseded_by,
          last_confirmed_at: restored.last_confirmed_at,
        },
      });
    }
    return restored;
  }

  conflicts(limit = 50): MemoryConflictList {
    const facts = this.db
      .all(
        "SELECT * FROM memory_facts WHERE status = 'active' " +
          "ORDER BY updated_at DESC LIMIT 1000",
      )
      .map(factFromRow);
    const conflicts = buildMemoryConflicts(facts);
    return {
      total: conflicts.length,
      items: conflicts.slice(0, Math.max(1, limit)),
    };
  }

  resolveConflict(
    keepId: string,
    otherIds: readonly string[] = [],
  ): MemoryConflictResolution | null {
    const keep = this.get(keepId);
    if (!keep || keep.status !== "active") return null;
    const keepCluster = memoryClusterId(keep);
    const requested = new Set(otherIds.filter((id) => id !== keepId));
    const candidates = this.db
      .all("SELECT * FROM memory_facts WHERE status = 'active'")
      .map(factFromRow)
      .filter(
        (fact) =>
          fact.id !== keepId &&
          (requested.size > 0
            ? requested.has(fact.id)
            : memoryClusterId(fact) === keepCluster),
      );
    if (candidates.length === 0) {
      return { keep, resolved_count: 0, resolved_ids: [] };
    }

    const now = nowIso();
    this.db.transaction(() => {
      for (const fact of candidates) {
        this.db.run(
          "UPDATE memory_facts SET status = 'superseded', superseded_by = ?, " +
            "pinned = 0, pinned_at = NULL, updated_at = ? " +
            "WHERE id = ? AND status = 'active'",
          keepId,
          now,
          fact.id,
        );
      }
    });
    const resolved = this.get(keepId);
    if (!resolved) return null;
    logAudit(this.db, {
      eventType: "memory_conflict",
      action: "resolve",
      targetType: "memory_fact",
      targetId: keepId,
      before: { active_fact_ids: candidates.map((fact) => fact.id) },
      after: {
        keep_id: keepId,
        resolved_ids: candidates.map((fact) => fact.id),
      },
    });
    return {
      keep: resolved,
      resolved_count: candidates.length,
      resolved_ids: candidates.map((fact) => fact.id),
    };
  }

  storeFact(input: {
    type: string;
    subject?: string | null;
    content: string;
    evidence?: string | null;
    importance: number;
    confidence?: number;
    source?: string | null;
    sourceUserId?: string | null;
    sourceAssistantId?: string | null;
    conflictPolicy?: "persona_first" | "newest_first";
  }): MemoryFact {
    const active = this.db.all(
      "SELECT * FROM memory_facts WHERE status = 'active'",
    );
    const subject = canonicalSubject(input.subject);
    const evidence = input.evidence?.trim() || null;
    const confidence = clamp(input.confidence ?? 0.6, 0, 1);
    const candidates = active.map((row) => ({
      fact: factFromRow(row),
      score: lexicalScore(input.content, String(row.content)),
    }));
    const duplicate = candidates.find(
      (item) =>
        item.score >= 0.92 &&
        item.fact.type === input.type &&
        sharesMemorySubject(item.fact, input.type, subject, item.score),
    );

    if (duplicate) {
      const now = nowIso();
      this.db.run(
        "UPDATE memory_facts SET subject = COALESCE(?, subject), content = ?, " +
          "evidence = COALESCE(?, evidence), " +
          "importance = ?, confidence = ?, " +
          "source = ?, source_user_message_id = ?, source_assistant_message_id = ?, " +
          "last_confirmed_at = ?, updated_at = ? WHERE id = ?",
        subject,
        input.content,
        evidence,
        Math.max(duplicate.fact.importance, input.importance),
        Math.max(duplicate.fact.confidence, confidence),
        input.source ?? duplicate.fact.source,
        input.sourceUserId ?? duplicate.fact.source_user_message_id,
        input.sourceAssistantId ?? duplicate.fact.source_assistant_message_id,
        now,
        now,
        duplicate.fact.id,
      );
      return this.get(duplicate.fact.id) ?? duplicate.fact;
    }

    const id = newId();
    const now = nowIso();
    const conflicts = subject
      ? candidates.filter(
          (item) =>
            item.fact.type === input.type &&
            item.fact.status === "active" &&
            sharesMemorySubject(item.fact, input.type, subject, item.score),
        )
      : [];
    const fact: MemoryFact = {
      id,
      type: input.type,
      subject,
      content: input.content,
      evidence,
      importance: input.importance,
      confidence,
      source: input.source ?? "conversation",
      source_user_message_id: input.sourceUserId ?? null,
      source_assistant_message_id: input.sourceAssistantId ?? null,
      status: "active",
      superseded_by: null,
      pinned: false,
      pinned_at: null,
      last_confirmed_at: now,
      created_at: now,
      updated_at: now,
    };
    this.db.transaction(() => {
      for (const conflict of conflicts) {
        this.db.run(
          "UPDATE memory_facts SET status = 'superseded', superseded_by = ?, " +
            "pinned = 0, pinned_at = NULL, updated_at = ? " +
            "WHERE id = ? AND status = 'active' AND pinned = 0",
          id,
          now,
          conflict.fact.id,
        );
      }
      this.db.run(
        "INSERT INTO memory_facts(" +
          "id, type, subject, content, evidence, importance, confidence, source, " +
          "source_user_message_id, source_assistant_message_id, status, " +
          "superseded_by, last_confirmed_at, created_at, updated_at" +
          ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?, ?)",
        fact.id,
        fact.type,
        fact.subject,
        fact.content,
        fact.evidence,
        fact.importance,
        fact.confidence,
        fact.source,
        fact.source_user_message_id,
        fact.source_assistant_message_id,
        fact.last_confirmed_at,
        fact.created_at,
        fact.updated_at,
      );
    });
    return fact;
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function sharesMemorySubject(
  fact: MemoryFact,
  type: string,
  subject: string | null,
  lexical: number,
): boolean {
  if (fact.type !== type) return false;
  if (!subject) return fact.subject === null;
  if (canonicalSubject(fact.subject) === subject) return true;
  return fact.subject === null && lexical >= 0.18;
}

function canonicalSubject(value: string | null | undefined): string | null {
  if (!value) return null;
  const normalized = value
    .trim()
    .replace(/[\s，。！？；：、“”"'‘’（）()【】[\]《》<>]/g, "")
    .slice(0, 80);
  return normalized || null;
}

function memoryClusterId(fact: MemoryFact): string {
  return `${fact.type}:${canonicalSubject(fact.subject) ?? "unclassified"}`;
}

function buildMemoryConflicts(facts: readonly MemoryFact[]): MemoryConflict[] {
  const conflicts: MemoryConflict[] = [];
  const grouped = new Map<string, MemoryFact[]>();
  for (const fact of facts) {
    const key = memoryClusterId(fact);
    const items = grouped.get(key) ?? [];
    items.push(fact);
    grouped.set(key, items);
  }
  for (const [clusterId, items] of grouped) {
    if (items.length < 2) continue;
    conflicts.push({
      id: `same:${clusterId}`,
      kind: "same_subject",
      severity: "high",
      reason: "同一主题存在多条活跃记忆",
      similarity: 1,
      recommended_keep_id: recommendConflictWinner(items).id,
      items: [...items].sort(compareConflictItems),
    });
  }

  for (let leftIndex = 0; leftIndex < facts.length; leftIndex += 1) {
    const left = facts[leftIndex]!;
    const leftCluster = memoryClusterId(left);
    for (
      let rightIndex = leftIndex + 1;
      rightIndex < facts.length;
      rightIndex += 1
    ) {
      const right = facts[rightIndex]!;
      if (left.type !== right.type || leftCluster === memoryClusterId(right))
        continue;
      const similarity = lexicalScore(left.content, right.content);
      if (similarity < 0.72) continue;
      const pair = [left, right].sort(compareConflictItems);
      conflicts.push({
        id: `near:${pair
          .map((fact) => fact.id)
          .sort()
          .join(":")}`,
        kind: "near_duplicate",
        severity: similarity >= 0.9 ? "high" : "medium",
        reason: `内容相似度 ${Math.round(similarity * 100)}%，但主题不同`,
        similarity,
        recommended_keep_id: recommendConflictWinner(pair).id,
        items: pair,
      });
    }
  }
  return conflicts.sort(
    (left, right) =>
      severityWeight(right.severity) - severityWeight(left.severity) ||
      right.similarity - left.similarity,
  );
}

function recommendConflictWinner(facts: readonly MemoryFact[]): MemoryFact {
  return [...facts].sort((left, right) => {
    if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
    const scoreDifference =
      right.confidence * 0.55 +
      right.importance * 0.35 -
      (left.confidence * 0.55 + left.importance * 0.35);
    if (Math.abs(scoreDifference) > 0.0001) return scoreDifference;
    return (
      Date.parse(right.last_confirmed_at) - Date.parse(left.last_confirmed_at)
    );
  })[0]!;
}

function compareConflictItems(left: MemoryFact, right: MemoryFact): number {
  if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
  return (
    Date.parse(right.last_confirmed_at) - Date.parse(left.last_confirmed_at)
  );
}

function severityWeight(severity: MemoryConflict["severity"]): number {
  return severity === "high" ? 2 : 1;
}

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

export interface DocumentItem {
  id: string;
  title: string;
  source: string | null;
  mime_type: string | null;
  size_bytes: number;
  chunk_count: number;
  status: string;
  created_at: string;
  updated_at: string;
}

function documentFromRow(row: Record<string, unknown>): DocumentItem {
  return {
    id: String(row.id),
    title: String(row.title),
    source: typeof row.source === "string" ? row.source : null,
    mime_type: typeof row.mime_type === "string" ? row.mime_type : null,
    size_bytes: Number(row.size_bytes),
    chunk_count: Number(row.chunk_count),
    status: String(row.status),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export function splitDocument(
  content: string,
  chunkSize: number,
  overlap: number,
  maxChunks: number,
): string[] {
  const normalized = content.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];
  const chunks: string[] = [];
  let start = 0;
  while (start < normalized.length && chunks.length < maxChunks) {
    let end = Math.min(normalized.length, start + chunkSize);
    if (end < normalized.length) {
      const window = normalized.slice(start, end);
      const boundary = Math.max(
        window.lastIndexOf("\n\n"),
        window.lastIndexOf("。"),
        window.lastIndexOf("！"),
        window.lastIndexOf("？"),
      );
      if (boundary >= Math.floor(chunkSize * 0.55)) {
        end = start + boundary + 1;
      }
    }
    const chunk = normalized.slice(start, end).trim();
    if (chunk) chunks.push(chunk);
    if (end >= normalized.length) break;
    start = Math.max(start + 1, end - overlap);
  }
  if (start < normalized.length) {
    throw new Error(
      `文档切块超过上限 ${maxChunks}，请调大 rag.max_chunks_per_doc 或拆分文件`,
    );
  }
  return chunks;
}

export class DocumentService {
  constructor(
    readonly settings: Settings,
    readonly db: Database,
  ) {}

  list(status: string | undefined, limit: number, offset: number) {
    const where = status ? "WHERE status = ?" : "";
    const params = status ? [status] : [];
    const total = this.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM documents ${where}`,
      ...params,
    );
    const rows = this.db.all(
      `SELECT * FROM documents ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset,
    );
    return { total: Number(total?.n ?? 0), items: rows.map(documentFromRow) };
  }

  get(id: string): DocumentItem | null {
    const row = this.db.get("SELECT * FROM documents WHERE id = ?", id);
    return row ? documentFromRow(row) : null;
  }

  chunks(id: string) {
    return this.db
      .all(
        "SELECT id, chunk_index, content FROM document_chunks WHERE document_id = ? ORDER BY chunk_index",
        id,
      )
      .map((row) => ({
        id: String(row.id),
        index: Number(row.chunk_index),
        content: String(row.content),
      }));
  }

  importText(input: {
    title: string;
    content: string;
    source?: string;
    mime_type?: string;
  }): DocumentItem {
    if (!input.title.trim()) throw new Error("title 不能为空");
    if (!input.content.trim()) throw new Error("content 不能为空");
    const hash = crypto
      .createHash("sha256")
      .update(input.content)
      .digest("hex");
    const existing = this.db.get(
      "SELECT * FROM documents WHERE content_hash = ? AND status = 'active'",
      hash,
    );
    if (existing) return documentFromRow(existing);

    const chunks = splitDocument(
      input.content,
      this.settings.rag.chunk_size,
      this.settings.rag.chunk_overlap,
      this.settings.rag.max_chunks_per_doc,
    );
    if (chunks.length === 0) throw new Error("文档没有可导入的文本");
    const now = nowIso();
    const id = newId();
    this.db.transaction(() => {
      this.db.run(
        "INSERT INTO documents(id, title, source, mime_type, size_bytes, chunk_count, " +
          "content_hash, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)",
        id,
        input.title.trim(),
        input.source ?? null,
        input.mime_type ?? "text/plain",
        Buffer.byteLength(input.content, "utf8"),
        chunks.length,
        hash,
        now,
        now,
      );
      chunks.forEach((chunk, index) => {
        this.db.run(
          "INSERT INTO document_chunks(id, document_id, chunk_index, content, created_at) VALUES (?, ?, ?, ?, ?)",
          newId(),
          id,
          index,
          chunk,
          now,
        );
      });
    });
    return this.get(id)!;
  }

  update(
    id: string,
    patch: { title?: string; status?: string },
  ): DocumentItem | null {
    const before = this.get(id);
    if (!before) return null;
    const sets: string[] = [];
    const params: string[] = [];
    if (patch.title !== undefined) {
      sets.push("title = ?");
      params.push(patch.title);
    }
    if (patch.status !== undefined) {
      if (patch.status === "active") {
        const row = this.db.get<{ content_hash: string | null }>(
          "SELECT content_hash FROM documents WHERE id = ?",
          id,
        );
        if (row?.content_hash) {
          const conflict = this.db.get(
            "SELECT id FROM documents WHERE content_hash = ? AND status = 'active' AND id <> ?",
            row.content_hash,
            id,
          );
          if (conflict) throw new Error("相同内容的活跃文档已存在");
        }
      }
      sets.push("status = ?");
      params.push(patch.status);
    }
    sets.push("updated_at = ?");
    params.push(nowIso(), id);
    this.db.run(
      `UPDATE documents SET ${sets.join(", ")} WHERE id = ?`,
      ...params,
    );
    return this.get(id);
  }

  remove(id: string, hard: boolean): boolean {
    if (!this.get(id)) return false;
    if (hard) {
      this.db.run("DELETE FROM documents WHERE id = ?", id);
    } else {
      this.db.run(
        "UPDATE documents SET status = 'deleted', updated_at = ? WHERE id = ?",
        nowIso(),
        id,
      );
    }
    return true;
  }
}

export interface WorldbookEntry {
  id: string;
  title: string;
  keywords: string[];
  content: string;
  importance: number;
  status: string;
  created_at: string;
  updated_at: string;
}

function worldbookFromRow(row: Record<string, unknown>): WorldbookEntry {
  return {
    id: String(row.id),
    title: String(row.title),
    keywords: String(row.keywords ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
    content: String(row.content),
    importance: Number(row.importance),
    status: String(row.status),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export class WorldbookService {
  constructor(
    readonly settings: Settings,
    readonly db: Database,
  ) {}

  list(status: string | undefined, limit: number, offset: number) {
    const where = status ? "WHERE status = ?" : "";
    const params = status ? [status] : [];
    const total = this.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM worldbook ${where}`,
      ...params,
    );
    const rows = this.db.all(
      `SELECT * FROM worldbook ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset,
    );
    return { total: Number(total?.n ?? 0), items: rows.map(worldbookFromRow) };
  }

  get(id: string): WorldbookEntry | null {
    const row = this.db.get("SELECT * FROM worldbook WHERE id = ?", id);
    return row ? worldbookFromRow(row) : null;
  }

  create(input: {
    title: string;
    content: string;
    keywords: string[];
    importance: number;
  }): WorldbookEntry {
    const id = newId();
    const now = nowIso();
    this.db.run(
      "INSERT INTO worldbook(id, title, keywords, content, importance, status, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, 'active', ?, ?)",
      id,
      input.title.trim(),
      input.keywords.join(","),
      input.content.trim(),
      input.importance,
      now,
      now,
    );
    return this.get(id)!;
  }

  update(
    id: string,
    patch: {
      title?: string;
      content?: string;
      keywords?: string[];
      importance?: number;
      status?: string;
    },
  ): WorldbookEntry | null {
    if (!this.get(id)) return null;
    const sets: string[] = [];
    const params: Array<string | number> = [];
    if (patch.title !== undefined) {
      sets.push("title = ?");
      params.push(patch.title);
    }
    if (patch.content !== undefined) {
      sets.push("content = ?");
      params.push(patch.content);
    }
    if (patch.keywords !== undefined) {
      sets.push("keywords = ?");
      params.push(patch.keywords.join(","));
    }
    if (patch.importance !== undefined) {
      sets.push("importance = ?");
      params.push(patch.importance);
    }
    if (patch.status !== undefined) {
      sets.push("status = ?");
      params.push(patch.status);
    }
    sets.push("updated_at = ?");
    params.push(nowIso(), id);
    this.db.run(
      `UPDATE worldbook SET ${sets.join(", ")} WHERE id = ?`,
      ...params,
    );
    return this.get(id);
  }

  remove(id: string, hard: boolean): boolean {
    if (!this.get(id)) return false;
    if (hard) this.db.run("DELETE FROM worldbook WHERE id = ?", id);
    else {
      this.db.run(
        "UPDATE worldbook SET status = 'deleted', updated_at = ? WHERE id = ?",
        nowIso(),
        id,
      );
    }
    return true;
  }
}

export class MemoryExtractor {
  private queue: Promise<MemoryExtractionResult> = Promise.resolve(
    emptyExtractionResult(),
  );
  private closed = false;
  private started = false;
  private readonly controller = new AbortController();

  constructor(
    private readonly settings: Settings,
    private readonly model: ModelPort,
    private readonly memory: MemoryService,
  ) {}

  start(): void {
    if (this.started || this.closed) return;
    this.started = true;
    if (
      !this.settings.features.memory ||
      !this.settings.memory.extract_per_turn
    ) {
      return;
    }
    const jobs = new Map<string, MemoryExtractionJob>();
    for (const job of this.memory.db.recoverableMemoryExtractionJobs()) {
      jobs.set(job.id, job);
    }
    for (const pair of this.memory.db.recentUserAssistantPairs(20).reverse()) {
      const job = this.memory.db.enqueueMemoryExtractionJob({
        sessionId: pair.sessionId,
        userText: pair.userText,
        assistantText: pair.assistantText,
        sourceUserId: pair.userId,
        sourceAssistantId: pair.assistantId,
        extractorVersion: MEMORY_EXTRACTION_VERSION,
      });
      if (job.status === "pending" || job.status === "processing") {
        jobs.set(job.id, job);
      }
    }
    for (const job of jobs.values()) {
      console.info(`[记忆] 处理待提取任务：${job.id}`);
      void this.enqueueJob(job);
    }
  }

  extract(input: {
    sessionId?: string;
    userText: string;
    assistantText: string;
    sourceUserId?: string | null;
    sourceAssistantId?: string | null;
  }): Promise<MemoryExtractionResult> {
    if (
      !this.settings.features.memory ||
      !this.settings.memory.extract_per_turn ||
      this.closed
    ) {
      return Promise.resolve(emptyExtractionResult());
    }
    const job = this.memory.db.enqueueMemoryExtractionJob({
      sessionId: input.sessionId ?? this.settings.agent.default_session_id,
      userText: input.userText,
      assistantText: input.assistantText,
      sourceUserId: input.sourceUserId ?? null,
      sourceAssistantId: input.sourceAssistantId ?? null,
      extractorVersion: MEMORY_EXTRACTION_VERSION,
    });
    if (job.status === "done" || job.status === "failed") {
      return Promise.resolve(emptyExtractionResult());
    }
    return this.enqueueJob(job);
  }

  private enqueueJob(
    job: MemoryExtractionJob,
  ): Promise<MemoryExtractionResult> {
    const task = this.queue
      .catch(() => undefined)
      .then(() => this.processJob(job));
    this.queue = task;
    return task;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.controller.abort(new Error("记忆提取器正在关闭"));
    await this.queue.catch(() => undefined);
  }

  private async processJob(
    job: MemoryExtractionJob,
  ): Promise<MemoryExtractionResult> {
    if (this.closed) {
      this.memory.db.releaseMemoryExtractionJob(
        job.id,
        "应用关闭，等待下次启动",
      );
      return emptyExtractionResult();
    }
    this.memory.db.markMemoryExtractionJobProcessing(job.id);
    const result = await this.runExtraction({
      userText: job.user_text,
      assistantText: job.assistant_text,
      sourceUserId: job.source_user_message_id,
      sourceAssistantId: job.source_assistant_message_id,
    });
    if (this.closed && result.stored === 0) {
      this.memory.db.releaseMemoryExtractionJob(
        job.id,
        "应用关闭，等待下次启动",
      );
    } else if (result.error && result.stored === 0) {
      if (job.attempts + 1 >= 3) {
        this.memory.db.failMemoryExtractionJob(job.id, result.error);
      } else {
        this.memory.db.releaseMemoryExtractionJob(job.id, result.error);
        this.memory.db.run(
          "UPDATE memory_extraction_jobs SET attempts = attempts + 1 WHERE id = ?",
          job.id,
        );
        const retry = setTimeout(
          () => {
            if (!this.closed) {
              void this.enqueueJob({
                ...job,
                attempts: job.attempts + 1,
              });
            }
          },
          Math.min(10_000, 1_000 * 2 ** (job.attempts + 1)),
        );
        retry.unref?.();
      }
    } else {
      this.memory.db.completeMemoryExtractionJob(job.id);
    }
    return result;
  }

  private async runExtraction(input: {
    userText: string;
    assistantText: string;
    sourceUserId?: string | null;
    sourceAssistantId?: string | null;
  }): Promise<MemoryExtractionResult> {
    if (this.closed) return emptyExtractionResult();
    const existing = this.memory
      .list("active", undefined, 200, 0)
      .items.map(
        (fact) =>
          `- id=${fact.id} [${fact.type}] subject=${fact.subject ?? "未分类"} ` +
          `content=${fact.content}`,
      )
      .join("\n");
    const messages: ChatMessage[] = [
      {
        role: "system",
        content:
          "从对话中提取值得未来使用的用户信息。只记录用户明确表达或可靠确认的内容，" +
          "不要把角色的设定、客套话或猜测写成用户事实。只输出 JSON 数组，没有就输出 []。" +
          "每项包含：" +
          "type（preference、goal、fact、event、state 之一）；" +
          "subject_id（如果这是对已有同主题事实的更新，填写已有事实 id；" +
          "新主题填 null）；" +
          "subject（稳定、简短的主题键，例如“常喝饮品”“居住城市”“宠物名字”；" +
          "同一主题以后变化时必须继续使用相同 subject）；" +
          "content（独立、可读的事实陈述）；" +
          "evidence（必须从本轮用户原话中逐字截取的连续片段，不能改写，" +
          "不能使用助手说的话）；importance(0..1)；confidence(0..1)。" +
          "疑问句、反问句和单纯查询记忆的问题不是事实陈述，不能作为 evidence，" +
          "除非用户同时明确说“请记住”或“告诉你”。" +
          "临时状态使用 state，发生过的事情使用 event，稳定偏好使用 preference。" +
          "用户表达未来愿望、旅行计划、想完成的事情或希望以后做什么时使用 goal；" +
          "即使没有说“请记住”，只要计划明确且未来仍可能使用，也应提取为 goal。" +
          "用户明确身体不适、情绪状态或近期变化时，可以提取为 state，供近期对话使用。" +
          "用户说“记住”“请记住”等内容时，必须提取明确表达的事实。" +
          "用户明确叙述过去经历、旅行、参加活动或完成事项时，提取为 event，" +
          "即使这件事不构成长期偏好。" +
          "用户明确改变同一主题时，即使新内容推翻了已有记忆，也必须提取新事实，" +
          "并沿用已有 subject，不要因为与旧记忆冲突就忽略。" +
          "【提取示例】" +
          "用户说“请记住，我喜欢喝咖啡”时，应输出 type=preference、subject=常喝饮品；" +
          "用户说“我很想再去一次大理”时，应输出 type=goal、subject=旅行目的地；" +
          "用户说“我今天发烧，头也很晕”时，应输出 type=state、subject=当前身体状况；" +
          "用户说“上周末我去了苏州看展”时，应输出 type=event、subject=苏州看展。" +
          "每项示例都必须附上用户原话中的 evidence。" +
          "不得记录密码、密钥、证件号等敏感凭据。",
      },
      {
        role: "user",
        content:
          (existing ? `【已有活跃记忆】\n${existing}\n\n` : "") +
          `【本轮对话】\n用户：${input.userText}\n助手：${input.assistantText}`,
      },
    ];
    let raw = "";
    let stored = 0;
    let rejected = 0;
    const finish = (
      error: string | null,
      fallback = false,
    ): MemoryExtractionResult => {
      if (stored > 0) {
        return { stored, raw, error, fallback, rejected };
      }
      const goalSubject = explicitFutureGoalSubject(input.userText);
      if (goalSubject) {
        this.memory.storeFact({
          type: "goal",
          subject: goalSubject,
          content: `用户表达未来计划：${input.userText.trim().slice(0, 500)}`,
          evidence: input.userText.trim().slice(0, 500),
          importance: 0.65,
          confidence: 0.6,
          source: "conversation",
          sourceUserId: input.sourceUserId ?? null,
          sourceAssistantId: input.sourceAssistantId ?? null,
        });
        return { stored: 1, raw, error, fallback: true, rejected };
      }
      const eventSubject = explicitPastEventSubject(input.userText);
      if (eventSubject) {
        this.memory.storeFact({
          type: "event",
          subject: eventSubject,
          content: `用户叙述了过去发生的事：${input.userText.trim().slice(0, 500)}`,
          evidence: input.userText.trim().slice(0, 500),
          importance: 0.55,
          confidence: 0.6,
          source: "conversation",
          sourceUserId: input.sourceUserId ?? null,
          sourceAssistantId: input.sourceAssistantId ?? null,
        });
        return { stored: 1, raw, error, fallback: true, rejected };
      }
      const preferenceSubject = explicitStablePreferenceSubject(input.userText);
      if (preferenceSubject) {
        this.memory.storeFact({
          type: "preference",
          subject: preferenceSubject,
          content: `用户明确表达偏好：${input.userText.trim().slice(0, 500)}`,
          evidence: input.userText.trim().slice(0, 500),
          importance: 0.65,
          confidence: 0.6,
          source: "conversation",
          sourceUserId: input.sourceUserId ?? null,
          sourceAssistantId: input.sourceAssistantId ?? null,
        });
        return { stored: 1, raw, error, fallback: true, rejected };
      }
      if (!looksLikeExplicitCurrentState(input.userText)) {
        return { stored, raw, error, fallback, rejected };
      }
      this.memory.storeFact({
        type: "state",
        subject: "当前状态",
        content: `用户表示：${input.userText.trim().slice(0, 500)}`,
        evidence: input.userText.trim().slice(0, 500),
        importance: 0.6,
        confidence: 0.55,
        source: "conversation",
        sourceUserId: input.sourceUserId ?? null,
        sourceAssistantId: input.sourceAssistantId ?? null,
      });
      return { stored: 1, raw, error, fallback: true, rejected };
    };
    try {
      for await (const chunk of this.model.stream(messages, {
        signal: AbortSignal.any([
          this.controller.signal,
          AbortSignal.timeout(45_000),
        ]),
        temperature: 0.1,
      })) {
        raw += chunk.delta ?? "";
      }
      const start = raw.indexOf("[");
      const end = raw.lastIndexOf("]");
      if (start < 0 || end <= start) {
        const warning = `提取模型未返回 JSON 数组：${raw.slice(0, 300)}`;
        console.warn(`[记忆] ${warning}`);
        return finish(warning);
      }
      const parsed: unknown = JSON.parse(raw.slice(start, end + 1));
      if (!Array.isArray(parsed)) {
        const warning = "提取模型返回的 JSON 不是数组";
        console.warn(`[记忆] ${warning}`);
        return finish(warning);
      }
      const activeById = new Map(
        this.memory
          .list("active", undefined, 200, 0)
          .items.map((fact) => [fact.id, fact]),
      );
      for (const item of parsed) {
        if (typeof item !== "object" || item === null) continue;
        const record = item as Record<string, unknown>;
        const content =
          typeof record.content === "string" ? record.content.trim() : "";
        const subject =
          typeof record.subject === "string"
            ? record.subject.trim().slice(0, 80)
            : "";
        const matchedSubject =
          typeof record.subject_id === "string"
            ? activeById.get(record.subject_id.trim())?.subject
            : null;
        const evidence =
          typeof record.evidence === "string" ? record.evidence.trim() : "";
        const importance = Number(record.importance ?? 0.5);
        const confidence = Number(record.confidence ?? 0.6);
        const type = normalizeMemoryType(record.type);
        if (
          !content ||
          !Number.isFinite(importance) ||
          !Number.isFinite(confidence) ||
          importance < this.settings.memory.min_importance ||
          confidence < 0.35
        ) {
          continue;
        }
        if (
          !evidence ||
          !containsEvidence(input.userText, evidence) ||
          isQuestionEvidence(evidence)
        ) {
          rejected += 1;
          continue;
        }
        this.memory.storeFact({
          type,
          subject: matchedSubject || subject || null,
          content: content.slice(0, 1000),
          evidence: evidence.slice(0, 500),
          importance: Math.max(0, Math.min(1, importance)),
          confidence: Math.max(0, Math.min(1, confidence)),
          source: "conversation",
          sourceUserId: input.sourceUserId ?? null,
          sourceAssistantId: input.sourceAssistantId ?? null,
          conflictPolicy: this.settings.memory.conflict_policy,
        });
        stored += 1;
      }
      return finish(null);
    } catch (error) {
      console.warn("[记忆] 本轮记忆提取已跳过：", error);
      return finish(error instanceof Error ? error.message : String(error));
    }
  }
}

export interface MemoryExtractionResult {
  stored: number;
  raw: string;
  error: string | null;
  fallback: boolean;
  rejected: number;
}

function emptyExtractionResult(): MemoryExtractionResult {
  return {
    stored: 0,
    raw: "",
    error: null,
    fallback: false,
    rejected: 0,
  };
}

function looksLikeExplicitCurrentState(text: string): boolean {
  return /(?:我|今天|现在|最近)[^。！？\n]{0,20}(?:发烧|头晕|头痛|感冒|咳嗽|胃疼|不舒服|很累|有点累|困|失眠|没睡好|难过|焦虑|害怕|紧张)/.test(
    text,
  );
}

function explicitFutureGoalSubject(text: string): string | null {
  if (
    /[？?]/.test(text) ||
    /(哪里|哪儿|什么|哪座|哪个|是否|吗|呢)/.test(text)
  ) {
    return null;
  }
  if (
    !/(很想|我最想|我想|我一直想|我打算|我计划|我准备|我希望|以后想|下次想|想要去|更想去)/.test(
      text,
    )
  ) {
    return null;
  }
  if (/(去|旅行|目的地|大理|丽江|看展|游玩)/.test(text)) {
    return "旅行目的地";
  }
  if (/(学|课程|体验课|练习|掌握)/.test(text)) return "学习计划";
  if (/(喜欢|不喜欢|偏好|住在|名字|养了)/.test(text)) return null;
  return "未来计划";
}

function explicitPastEventSubject(text: string): string | null {
  if (/[？?]/.test(text)) return null;
  if (/(我喜欢|我不喜欢|想学|准备|计划|打算|未来)/.test(text)) return null;
  if (
    !/(我去了|我去过|我参加了|我看过|我到了|上周末.*(去了|参加)|昨天.*(去了|参加)|上周.*(去了|参加)|去年.*(去了|参加))/.test(
      text,
    )
  ) {
    return null;
  }
  if (/(看展|展览|园林展|展会)/.test(text)) return "看展经历";
  if (/(旅行|旅游|去了|去过)/.test(text)) return "旅行经历";
  return "近期事件";
}

function explicitStablePreferenceSubject(text: string): string | null {
  if (/[？?]/.test(text)) return null;
  if (
    !/(我喜欢|我也喜欢|我更喜欢|我最喜欢|我一直喜欢|我不喜欢|我比较喜欢)/.test(
      text,
    )
  ) {
    return null;
  }
  if (
    /(城市|地方|旅行|大理|丽江|洱海|香格里拉|北京|上海|杭州|苏州)/.test(text)
  ) {
    return "喜欢的地方";
  }
  if (/(咖啡|茶|饮料|奶茶|酒)/.test(text)) return "喜欢的饮品";
  if (/(书|小说|阅读|作者)/.test(text)) return "阅读偏好";
  if (/(游戏|电影|音乐)/.test(text)) return "娱乐偏好";
  return "个人偏好";
}

function isQuestionEvidence(evidence: string): boolean {
  if (/(请记住|记住[：:]?|告诉你|通知你)/.test(evidence)) return false;
  return (
    /[？?]/.test(evidence) ||
    /(什么|哪里|哪儿|哪座|哪个|是否|吗|呢|谁|怎么|多少|什么时候)/.test(evidence)
  );
}

function containsEvidence(userText: string, evidence: string): boolean {
  return normalizeEvidence(userText).includes(normalizeEvidence(evidence));
}

function normalizeEvidence(text: string): string {
  return text
    .trim()
    .replace(/^[“”"'‘’]+|[“”"'‘’]+$/g, "")
    .replace(/\s+/g, "");
}

function normalizeMemoryType(value: unknown): string {
  return value === "preference" ||
    value === "goal" ||
    value === "fact" ||
    value === "event" ||
    value === "state"
    ? value
    : "fact";
}
