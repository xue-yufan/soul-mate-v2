import type { Settings } from "../config/settings.js";
import type { Database } from "../storage/database.js";
import { newId, nowIso } from "../storage/database.js";
import { logAudit } from "../storage/audit.js";
import { lexicalScore } from "./text.js";
import type {
  MemoryFact,
  MemoryGraph,
  MemoryGraphCluster,
  MemoryGraphEdge,
  MemoryGraphNode,
} from "./types.js";
import { canonicalSubject, factFromRow, memoryClusterId } from "./types.js";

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
