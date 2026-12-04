// Shared persisted memory models.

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

export function factFromRow(row: Record<string, unknown>): MemoryFact {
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

export function canonicalSubject(
  value: string | null | undefined,
): string | null {
  if (!value) return null;
  const normalized = value
    .trim()
    .replace(/[\s，。！？；：、“”"'‘’（）()【】[\]《》<>]/g, "")
    .slice(0, 80);
  return normalized || null;
}

export function memoryClusterId(fact: MemoryFact): string {
  return `${fact.type}:${canonicalSubject(fact.subject) ?? "unclassified"}`;
}
