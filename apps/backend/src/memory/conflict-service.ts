import type { Database } from "../storage/database.js";
import { nowIso } from "../storage/database.js";
import { logAudit } from "../storage/audit.js";
import { lexicalScore } from "./text.js";
import type {
  MemoryConflict,
  MemoryConflictList,
  MemoryConflictResolution,
  MemoryFact,
} from "./types.js";
import { factFromRow, memoryClusterId } from "./types.js";
import type { MemoryService } from "./fact-service.js";

export class ConflictService {
  constructor(
    private readonly db: Database,
    private readonly memory: MemoryService,
  ) {}

  conflicts(limit = 50): MemoryConflictList {
    const facts = this.db
      .all(
        "SELECT * FROM memory_facts WHERE status = 'active' " +
          "ORDER BY updated_at DESC LIMIT 1000",
      )
      .map(factFromRow);
    const items = buildMemoryConflicts(facts);
    return {
      total: items.length,
      items: items.slice(0, Math.max(1, limit)),
    };
  }

  resolveConflict(
    keepId: string,
    otherIds: readonly string[] = [],
  ): MemoryConflictResolution | null {
    const keep = this.memory.get(keepId);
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
    const resolved = this.memory.get(keepId);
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
