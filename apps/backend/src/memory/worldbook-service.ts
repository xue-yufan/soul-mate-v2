import type { Settings } from "../config/settings.js";
import type { Database } from "../storage/database.js";
import { newId, nowIso } from "../storage/database.js";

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
