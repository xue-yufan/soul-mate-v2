import fs from "node:fs";
import type { FastifyInstance } from "fastify";
import type { Runtime } from "../runtime.js";
import { HttpError, queryInt, queryString, requireFeature } from "./errors.js";
import { listAudit } from "../storage/audit.js";
import { inspectRuntimeModules } from "../diagnostics.js";

export function registerDataRoutes(
  app: FastifyInstance,
  runtime: Runtime,
): void {
  app.get("/healthz", async () => ({
    status: "ok",
    app: runtime.settings.app.name,
    version: runtime.settings.app.version,
    pid: process.pid,
    boot_id: runtime.bootId,
  }));

  app.get("/health", async () => {
    const database = runtime.database.health();
    const modules = await inspectRuntimeModules(runtime);
    return {
      status: database.status === "ok" ? "ok" : "error",
      app: runtime.settings.app.name,
      version: runtime.settings.app.version,
      pid: process.pid,
      boot_id: runtime.bootId,
      time: new Date().toISOString(),
      uptime_s: Math.floor((Date.now() - runtime.startedAt) / 1000),
      checks: {
        database,
        modules: Object.fromEntries(
          modules.map((module) => [module.id, module]),
        ),
      },
    };
  });

  app.post("/system/shutdown", async () => {
    const accepted = runtime.requestShutdown("桌面端请求关闭后端");
    if (!accepted) throw new HttpError(503, "后端关闭处理器尚未就绪");
    return { ok: true };
  });

  app.get("/data/backup", async (_request, reply) => {
    const backup = runtime.database.backup("manual");
    if (!backup) {
      throw new HttpError(500, "当前数据库不支持文件备份");
    }
    return reply
      .type("application/vnd.sqlite3")
      .header(
        "Content-Disposition",
        `attachment; filename="${backup.fileName}"`,
      )
      .header("Content-Length", String(backup.sizeBytes))
      .send(fs.createReadStream(backup.path));
  });

  app.get("/history/messages", async (request) => {
    const query = request.query as Record<string, unknown>;
    const limit = queryInt(query.limit, 100, 1, 1000);
    const offset = queryInt(query.offset, 0, 0, 1_000_000);
    const sessionId = runtime.settings.agent.default_session_id;
    const items = runtime.database
      .listMessages(sessionId, limit, offset)
      .map((row) => {
        const item: Record<string, unknown> = {
          id: row.id,
          role: row.role,
          content: row.content,
          created_at: row.created_at,
          tokens_in: Number(row.tokens_in ?? 0),
          tokens_out: Number(row.tokens_out ?? 0),
          model: row.model ?? "",
        };
        if (row.role === "assistant" && typeof row.tool_calls === "string") {
          try {
            item.tool_calls = JSON.parse(row.tool_calls);
          } catch {
            // ignore malformed legacy rows
          }
        }
        if (row.role === "tool") {
          item.tool_call_id = row.tool_call_id ?? null;
          item.name = row.name ?? null;
          item.status = row.status ?? null;
        }
        return item;
      });
    return { total: runtime.database.countMessages(sessionId), items };
  });

  app.delete("/history/messages", async () => {
    const sessionId = runtime.settings.agent.default_session_id;
    const deleted = runtime.database.transaction(() => {
      const count = runtime.database.run(
        "DELETE FROM messages WHERE session_id = ?",
        sessionId,
      );
      runtime.database.run(
        "DELETE FROM session_summaries WHERE session_id = ?",
        sessionId,
      );
      return count;
    });
    return { ok: true, deleted };
  });

  app.post("/history/regenerate", async () => {
    const sessionId = runtime.settings.agent.default_session_id;
    const result = runtime.database.truncateLastTurn(sessionId);
    if (!result) throw new HttpError(409, "没有可重新生成的用户消息");
    return result;
  });

  app.get("/memory/facts", async (request) => {
    requireFeature(
      runtime.settings.features.memory,
      "记忆模块未开启（features.memory=false）",
    );
    const query = request.query as Record<string, unknown>;
    return runtime.memory.list(
      queryString(query.status),
      queryString(query.type),
      queryInt(query.limit, 100, 1, 500),
      queryInt(query.offset, 0, 0, 1_000_000),
    );
  });

  app.get("/memory/graph", async (request) => {
    requireFeature(
      runtime.settings.features.memory,
      "记忆模块未开启（features.memory=false）",
    );
    const query = request.query as Record<string, unknown>;
    return runtime.memory.graph(
      queryInt(query.limit, 300, 1, 500),
      String(query.include_deleted) === "true",
    );
  });

  app.post("/memory/recall", async (request) => {
    requireFeature(
      runtime.settings.features.memory || runtime.settings.features.rag,
      "记忆与 RAG 模块均未开启",
    );
    const body = (request.body ?? {}) as { query?: unknown };
    const query = typeof body.query === "string" ? body.query.trim() : "";
    if (!query) throw new HttpError(400, "query 不能为空");
    if (query.length > 4_000)
      throw new HttpError(400, "query 不能超过 4000 字");
    return runtime.recall.recallWithTrace(query);
  });

  app.get("/memory/recall/metrics", async () => {
    requireFeature(
      runtime.settings.features.memory || runtime.settings.features.rag,
      "记忆与 RAG 模块均未开启",
    );
    return runtime.recall.metrics();
  });

  app.get("/memory/preferences", async (request) => {
    requireFeature(
      runtime.settings.features.memory,
      "记忆模块未开启（features.memory=false）",
    );
    const query = request.query as Record<string, unknown>;
    const limit = queryInt(query.limit, 30, 1, 100);
    const profiles = runtime.preferences.recalculate(limit);
    return { total: profiles.length, items: profiles };
  });

  app.post("/memory/preferences/recalculate", async (request) => {
    requireFeature(
      runtime.settings.features.memory,
      "记忆模块未开启（features.memory=false）",
    );
    const body = (request.body ?? {}) as { limit?: number };
    const profiles = runtime.preferences.recalculate(
      Number.isFinite(Number(body.limit))
        ? Math.max(1, Math.min(100, Number(body.limit)))
        : 30,
    );
    return { total: profiles.length, items: profiles };
  });

  app.get("/memory/facts/:id", async (request) => {
    requireFeature(
      runtime.settings.features.memory,
      "记忆模块未开启（features.memory=false）",
    );
    const fact = runtime.memory.get((request.params as { id: string }).id);
    if (!fact) throw new HttpError(404, "记忆不存在");
    return fact;
  });

  app.patch("/memory/facts/:id", async (request) => {
    requireFeature(
      runtime.settings.features.memory,
      "记忆模块未开启（features.memory=false）",
    );
    const id = (request.params as { id: string }).id;
    const body = (request.body ?? {}) as {
      subject?: string | null;
      content?: string;
      importance?: number;
      confidence?: number;
      status?: "active" | "archived" | "deleted" | "superseded";
      pinned?: boolean;
    };
    if (
      body.subject === undefined &&
      body.content === undefined &&
      body.importance === undefined &&
      body.confidence === undefined &&
      body.status === undefined &&
      body.pinned === undefined
    ) {
      throw new HttpError(400, "至少提供一个可更新字段");
    }
    const updated = runtime.memory.update(id, body);
    if (!updated) throw new HttpError(404, "记忆不存在");
    return updated;
  });

  app.get("/memory/conflicts", async (request) => {
    requireFeature(
      runtime.settings.features.memory,
      "记忆模块未开启（features.memory=false）",
    );
    const query = request.query as Record<string, unknown>;
    return runtime.memoryConflicts.conflicts(queryInt(query.limit, 50, 1, 100));
  });

  app.post("/memory/conflicts/resolve", async (request) => {
    requireFeature(
      runtime.settings.features.memory,
      "记忆模块未开启（features.memory=false）",
    );
    const body = (request.body ?? {}) as {
      keep_id?: unknown;
      conflict_ids?: unknown;
    };
    const keepId = typeof body.keep_id === "string" ? body.keep_id.trim() : "";
    if (!keepId) throw new HttpError(400, "keep_id 不能为空");
    const conflictIds = Array.isArray(body.conflict_ids)
      ? body.conflict_ids.map(String).filter(Boolean)
      : [];
    const resolved = runtime.memoryConflicts.resolveConflict(
      keepId,
      conflictIds,
    );
    if (!resolved) throw new HttpError(404, "要保留的活跃记忆不存在");
    return resolved;
  });

  app.delete("/memory/facts/:id", async (request) => {
    requireFeature(
      runtime.settings.features.memory,
      "记忆模块未开启（features.memory=false）",
    );
    const id = (request.params as { id: string }).id;
    const hard = String((request.query as { hard?: unknown }).hard) === "true";
    if (!runtime.memory.remove(id, hard)) {
      throw new HttpError(404, "记忆不存在");
    }
    return { ok: true, id, hard };
  });

  app.post("/memory/facts/:id/restore", async (request) => {
    requireFeature(
      runtime.settings.features.memory,
      "记忆模块未开启（features.memory=false）",
    );
    const id = (request.params as { id: string }).id;
    const restored = runtime.memory.restore(id);
    if (!restored) {
      throw new HttpError(400, "只有 deleted 或 superseded 状态可恢复");
    }
    return restored;
  });

  app.get("/memory/audit", async (request) => {
    requireFeature(
      runtime.settings.features.memory,
      "记忆模块未开启（features.memory=false）",
    );
    const query = request.query as Record<string, unknown>;
    const eventType =
      queryString(query.event_type) === "all"
        ? undefined
        : (queryString(query.event_type) ?? "memory_fact");
    return listAudit(runtime.database, {
      ...(eventType ? { eventType } : {}),
      ...(queryString(query.target_id)
        ? { targetId: queryString(query.target_id)! }
        : {}),
      limit: queryInt(query.limit, 50, 1, 500),
      offset: queryInt(query.offset, 0, 0, 1_000_000),
    });
  });

  app.get("/documents", async (request) => {
    requireFeature(
      runtime.settings.features.rag,
      "RAG 模块未开启（features.rag=false）",
    );
    const query = request.query as Record<string, unknown>;
    const rawStatus = query.status;
    const status =
      rawStatus === undefined
        ? "active"
        : rawStatus === ""
          ? undefined
          : String(rawStatus);
    return runtime.documents.list(
      status,
      queryInt(query.limit, 100, 1, 500),
      queryInt(query.offset, 0, 0, 1_000_000),
    );
  });

  app.get("/documents/:id", async (request) => {
    requireFeature(
      runtime.settings.features.rag,
      "RAG 模块未开启（features.rag=false）",
    );
    const doc = runtime.documents.get((request.params as { id: string }).id);
    if (!doc) throw new HttpError(404, "文档不存在");
    return doc;
  });

  app.get("/documents/:id/chunks", async (request) => {
    requireFeature(
      runtime.settings.features.rag,
      "RAG 模块未开启（features.rag=false）",
    );
    const id = (request.params as { id: string }).id;
    if (!runtime.documents.get(id)) throw new HttpError(404, "文档不存在");
    return runtime.documents.chunks(id);
  });

  app.post("/documents", async (request) => {
    requireFeature(
      runtime.settings.features.rag,
      "RAG 模块未开启（features.rag=false）",
    );
    const body = request.body as {
      title?: string;
      content?: string;
      source?: string;
      mime_type?: string;
    };
    if (typeof body?.title !== "string" || typeof body?.content !== "string") {
      throw new HttpError(400, "title 和 content 必须是字符串");
    }
    try {
      return runtime.documents.importText({
        title: body.title,
        content: body.content,
        ...(body.source ? { source: body.source } : {}),
        ...(body.mime_type ? { mime_type: body.mime_type } : {}),
      });
    } catch (error) {
      throw new HttpError(
        400,
        error instanceof Error ? error.message : String(error),
      );
    }
  });

  app.patch("/documents/:id", async (request) => {
    requireFeature(
      runtime.settings.features.rag,
      "RAG 模块未开启（features.rag=false）",
    );
    const id = (request.params as { id: string }).id;
    const body = (request.body ?? {}) as { title?: string; status?: string };
    if (body.title === undefined && body.status === undefined) {
      throw new HttpError(400, "至少提供一个可更新字段");
    }
    try {
      const updated = runtime.documents.update(id, body);
      if (!updated) throw new HttpError(404, "文档不存在");
      return updated;
    } catch (error) {
      if (error instanceof HttpError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      throw new HttpError(message.includes("已存在") ? 409 : 400, message);
    }
  });

  app.delete("/documents/:id", async (request) => {
    requireFeature(
      runtime.settings.features.rag,
      "RAG 模块未开启（features.rag=false）",
    );
    const id = (request.params as { id: string }).id;
    const hard = String((request.query as { hard?: unknown }).hard) === "true";
    if (!runtime.documents.remove(id, hard)) {
      throw new HttpError(404, "文档不存在");
    }
    return { ok: true, id, hard };
  });

  app.get("/worldbook", async (request) => {
    requireFeature(
      runtime.settings.features.rag,
      "RAG 模块未开启（features.rag=false）",
    );
    const query = request.query as Record<string, unknown>;
    const rawStatus = query.status;
    const status =
      rawStatus === undefined
        ? "active"
        : rawStatus === ""
          ? undefined
          : String(rawStatus);
    return runtime.worldbook.list(
      status,
      queryInt(query.limit, 100, 1, 500),
      queryInt(query.offset, 0, 0, 1_000_000),
    );
  });

  app.get("/worldbook/:id", async (request) => {
    requireFeature(
      runtime.settings.features.rag,
      "RAG 模块未开启（features.rag=false）",
    );
    const entry = runtime.worldbook.get((request.params as { id: string }).id);
    if (!entry) throw new HttpError(404, "条目不存在");
    return entry;
  });

  app.post("/worldbook", async (request) => {
    requireFeature(
      runtime.settings.features.rag,
      "RAG 模块未开启（features.rag=false）",
    );
    const body = request.body as {
      title?: string;
      content?: string;
      keywords?: string[];
      importance?: number;
    };
    if (
      typeof body?.title !== "string" ||
      typeof body?.content !== "string" ||
      !Array.isArray(body?.keywords)
    ) {
      throw new HttpError(400, "title、content、keywords 格式不正确");
    }
    return runtime.worldbook.create({
      title: body.title,
      content: body.content,
      keywords: body.keywords.map(String),
      importance: Number(body.importance ?? 0.7),
    });
  });

  app.patch("/worldbook/:id", async (request) => {
    requireFeature(
      runtime.settings.features.rag,
      "RAG 模块未开启（features.rag=false）",
    );
    const id = (request.params as { id: string }).id;
    const body = (request.body ?? {}) as Record<string, unknown>;
    if (Object.keys(body).length === 0) {
      throw new HttpError(400, "至少提供一个可更新字段");
    }
    const updated = runtime.worldbook.update(id, {
      ...(typeof body.title === "string" ? { title: body.title } : {}),
      ...(typeof body.content === "string" ? { content: body.content } : {}),
      ...(Array.isArray(body.keywords)
        ? { keywords: body.keywords.map(String) }
        : {}),
      ...(body.importance !== undefined
        ? { importance: Number(body.importance) }
        : {}),
      ...(typeof body.status === "string" ? { status: body.status } : {}),
    });
    if (!updated) throw new HttpError(404, "条目不存在");
    return updated;
  });

  app.delete("/worldbook/:id", async (request) => {
    requireFeature(
      runtime.settings.features.rag,
      "RAG 模块未开启（features.rag=false）",
    );
    const id = (request.params as { id: string }).id;
    const hard = String((request.query as { hard?: unknown }).hard) === "true";
    if (!runtime.worldbook.remove(id, hard)) {
      throw new HttpError(404, "条目不存在");
    }
    return { ok: true, id, hard };
  });
}
