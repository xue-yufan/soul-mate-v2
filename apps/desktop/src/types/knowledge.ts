// ---------- 记忆 ----------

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

export interface MemoryFactListResponse {
  total: number;
  items: MemoryFact[];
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

export interface MemoryGraphResponse {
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

export interface MemoryRecallTraceItem {
  id: string;
  content: string;
  type: string;
  subject: string | null;
  lexical_score: number;
  semantic_score: number;
  final_score: number;
  reasons: string[];
}

export interface MemoryRecallTraceGroup {
  kind: "memory" | "worldbook" | "document";
  title: string;
  candidate_count: number;
  selected_count: number;
  items: MemoryRecallTraceItem[];
}

export interface MemoryRecallTrace {
  query: string;
  text: string;
  duration_ms: number;
  semantic_requested: boolean;
  semantic_used: boolean;
  semantic_fallback: boolean;
  groups: MemoryRecallTraceGroup[];
}

export interface MemoryRecallMetrics {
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

export interface PreferenceProfile {
  topicKey: string;
  label: string;
  type: string;
  score: number;
  confidence: number;
  signalCount: number;
  sourceFactIds: string[];
  sourceContents: string[];
  lastSignalAt: string;
  expiresAt: string;
  updatedAt: string;
}

export interface PreferenceProfileListResponse {
  total: number;
  items: PreferenceProfile[];
}

export interface MemoryFactUpdatePayload {
  subject?: string | null;
  content?: string;
  importance?: number;
  confidence?: number;
  pinned?: boolean;
  status?: "active" | "archived" | "deleted" | "superseded";
}

// ---------- 文档 ----------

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

export interface DocumentListResponse {
  total: number;
  items: DocumentItem[];
}

export interface DocumentChunk {
  id: string;
  index: number;
  content: string;
}

export interface DocumentImportPayload {
  title: string;
  content: string;
  source?: string;
  mime_type?: string;
}

// ---------- worldbook ----------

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

export interface WorldbookListResponse {
  total: number;
  items: WorldbookEntry[];
}

export interface WorldbookCreatePayload {
  title: string;
  content: string;
  keywords: string[];
  importance: number;
}

export interface WorldbookUpdatePayload {
  title?: string;
  content?: string;
  keywords?: string[];
  importance?: number;
  status?: "active" | "archived" | "deleted";
}

// ---------- 通用 ----------

export interface ApiError {
  status: number;
  detail: string;
}

// ---------- 审计 ----------

export type AuditAction = "update" | "delete_soft" | "delete_hard" | "restore";

export interface AuditEntry {
  id: number;
  action: string;
  target_id: string;
  actor: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  created_at: string;
}

export interface AuditListResponse {
  total: number;
  items: AuditEntry[];
}
