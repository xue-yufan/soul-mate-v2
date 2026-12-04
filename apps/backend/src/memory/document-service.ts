import crypto from "node:crypto";
import type { Settings } from "../config/settings.js";
import type { Database } from "../storage/database.js";
import { newId, nowIso } from "../storage/database.js";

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
