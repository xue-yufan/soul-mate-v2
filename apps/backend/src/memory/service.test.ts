import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  ChatMessage,
  ModelPort,
  ModelStreamOptions,
} from "@soul-mate/agent-contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadSettings } from "../config/settings.js";
import { Database } from "../storage/database.js";
import { ConflictService } from "./conflict-service.js";
import { MemoryExtractor } from "./extractor.js";
import { MemoryService } from "./fact-service.js";

const temporaryDirectories: string[] = [];

function testContext(): {
  settings: ReturnType<typeof loadSettings>;
  database: Database;
  memory: MemoryService;
} {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "soul-mate-memory-"));
  temporaryDirectories.push(directory);
  const settings = loadSettings();
  settings.paths = {
    ...settings.paths,
    data_dir: directory,
    sqlite_path: path.join(directory, "soul_mate.db"),
    log_dir: path.join(directory, "logs"),
    log_file: path.join(directory, "logs", "backend.log"),
    chroma_dir: path.join(directory, "chroma"),
    documents_dir: path.join(directory, "documents"),
  };
  settings.logging.level = "silent";
  settings.features.memory = true;
  settings.memory.extract_per_turn = true;
  settings.memory.min_importance = 0;
  const database = new Database(settings);
  return { settings, database, memory: new MemoryService(settings, database) };
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("long-term memory lifecycle", () => {
  it("supersedes the active fact for the same subject", () => {
    const { database, memory } = testContext();
    try {
      const coffee = memory.storeFact({
        type: "preference",
        subject: "常喝饮品",
        content: "用户喜欢喝咖啡。",
        importance: 0.6,
        confidence: 0.7,
      });
      const tea = memory.storeFact({
        type: "preference",
        subject: "常喝饮品",
        content: "用户现在更喜欢乌龙茶。",
        importance: 0.8,
        confidence: 0.9,
        sourceUserId: "user-message-2",
        sourceAssistantId: "assistant-message-2",
      });

      const active = memory.list("active", undefined, 20, 0);
      const superseded = memory.list("superseded", undefined, 20, 0);
      expect(active.items).toHaveLength(1);
      expect(active.items[0]).toMatchObject({
        id: tea.id,
        content: "用户现在更喜欢乌龙茶。",
        subject: "常喝饮品",
        confidence: 0.9,
        source_user_message_id: "user-message-2",
        source_assistant_message_id: "assistant-message-2",
      });
      expect(superseded.items[0]).toMatchObject({
        id: coffee.id,
        status: "superseded",
        superseded_by: tea.id,
      });
    } finally {
      database.close();
    }
  });

  it("confirms a repeated fact instead of creating a duplicate", () => {
    const { database, memory } = testContext();
    try {
      const first = memory.storeFact({
        type: "fact",
        subject: "宠物名字",
        content: "用户的猫叫橘子。",
        importance: 0.7,
        confidence: 0.6,
      });
      const repeated = memory.storeFact({
        type: "fact",
        subject: "宠物名字",
        content: "用户的猫叫橘子。",
        importance: 0.8,
        confidence: 0.95,
        sourceUserId: "user-message-3",
      });

      expect(repeated.id).toBe(first.id);
      expect(repeated).toMatchObject({
        status: "active",
        importance: 0.8,
        confidence: 0.95,
        source_user_message_id: "user-message-3",
      });
      expect(memory.list(undefined, undefined, 20, 0).total).toBe(1);
    } finally {
      database.close();
    }
  });

  it("upgrades a legacy subjectless fact when a related new fact arrives", () => {
    const { database, memory } = testContext();
    try {
      const legacy = memory.storeFact({
        type: "preference",
        content: "用户以前经常喝咖啡，很喜欢这个习惯。",
        importance: 0.6,
      });
      const current = memory.storeFact({
        type: "preference",
        subject: "常喝饮品",
        content: "用户不再喝咖啡，现在更喜欢乌龙茶。",
        importance: 0.8,
      });

      expect(memory.get(legacy.id)).toMatchObject({
        status: "superseded",
        superseded_by: current.id,
      });
      expect(memory.get(current.id)?.status).toBe("active");
    } finally {
      database.close();
    }
  });

  it("uses the same lifecycle key for formatting variants of a subject", () => {
    const { database, memory } = testContext();
    try {
      const first = memory.storeFact({
        type: "preference",
        subject: "常喝饮品。",
        content: "用户喜欢咖啡。",
        importance: 0.7,
      });
      const second = memory.storeFact({
        type: "preference",
        subject: "常喝 饮品",
        content: "用户现在喜欢乌龙茶。",
        importance: 0.8,
      });

      expect(memory.get(first.id)).toMatchObject({
        status: "superseded",
        superseded_by: second.id,
      });
      expect(memory.list("active", "preference", 20, 0).items).toHaveLength(1);
    } finally {
      database.close();
    }
  });

  it("builds explicit subject and supersede edges for visualization", () => {
    const { database, memory } = testContext();
    try {
      const coffee = memory.storeFact({
        type: "preference",
        subject: "常喝饮品",
        content: "用户喜欢咖啡。",
        importance: 0.7,
      });
      const tea = memory.storeFact({
        type: "preference",
        subject: "常喝饮品",
        content: "用户现在喜欢乌龙茶。",
        importance: 0.8,
      });
      memory.storeFact({
        type: "event",
        subject: "苏州看展",
        content: "用户去了苏州看展。",
        importance: 0.6,
      });

      const graph = memory.graph(100, false);
      expect(graph.stats).toMatchObject({
        total: 3,
        active: 2,
        superseded: 1,
      });
      expect(graph.edges).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: "superseded_by",
            source: coffee.id,
            target: tea.id,
          }),
          expect.objectContaining({
            type: "subject_thread",
            source: coffee.id,
            target: tea.id,
          }),
        ]),
      );
      expect(graph.clusters).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: "preference",
            label: "常喝饮品",
            count: 2,
          }),
        ]),
      );
    } finally {
      database.close();
    }
  });

  it("restores an older fact and supersedes the currently active conflict", () => {
    const { database, memory } = testContext();
    try {
      const first = memory.storeFact({
        type: "preference",
        subject: "居住城市",
        content: "用户住在杭州。",
        importance: 0.8,
      });
      const second = memory.storeFact({
        type: "preference",
        subject: "居住城市",
        content: "用户搬到了上海。",
        importance: 0.9,
      });
      const restored = memory.restore(first.id);

      expect(restored).toMatchObject({
        id: first.id,
        status: "active",
        superseded_by: null,
      });
      expect(memory.get(second.id)).toMatchObject({
        status: "superseded",
        superseded_by: first.id,
      });
    } finally {
      database.close();
    }
  });

  it("keeps a pinned fact active and resolves the resulting conflict explicitly", () => {
    const { database, memory } = testContext();
    try {
      const pinned = memory.storeFact({
        type: "preference",
        subject: "常喝饮品",
        content: "用户喜欢咖啡。",
        importance: 0.7,
        confidence: 0.8,
      });
      expect(memory.update(pinned.id, { pinned: true })).toMatchObject({
        pinned: true,
        pinned_at: expect.any(String),
      });

      const newer = memory.storeFact({
        type: "preference",
        subject: "常喝饮品",
        content: "用户现在更喜欢乌龙茶。",
        importance: 0.8,
        confidence: 0.9,
      });
      expect(memory.get(pinned.id)).toMatchObject({
        status: "active",
        pinned: true,
      });
      expect(memory.get(newer.id)?.status).toBe("active");

      const conflictService = new ConflictService(database, memory);
      const conflicts = conflictService.conflicts();
      expect(conflicts.total).toBeGreaterThanOrEqual(1);
      expect(conflicts.items[0]).toMatchObject({
        kind: "same_subject",
        severity: "high",
        recommended_keep_id: pinned.id,
      });

      const resolved = conflictService.resolveConflict(pinned.id, [newer.id]);
      expect(resolved).toMatchObject({
        resolved_count: 1,
        resolved_ids: [newer.id],
        keep: { id: pinned.id, status: "active", pinned: true },
      });
      expect(memory.get(newer.id)).toMatchObject({
        status: "superseded",
        superseded_by: pinned.id,
        pinned: false,
      });
      expect(conflictService.conflicts().total).toBe(0);
    } finally {
      database.close();
    }
  });

  it("serializes memory extraction so later turns cannot finish first", async () => {
    const { settings, database, memory } = testContext();
    let active = 0;
    let maxActive = 0;
    let call = 0;
    const model: ModelPort = {
      async *stream(
        _messages: readonly ChatMessage[],
        _options?: ModelStreamOptions,
      ) {
        call += 1;
        const current = call;
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 15));
        active -= 1;
        yield {
          delta: JSON.stringify([
            {
              type: "preference",
              subject: `测试主题${current}`,
              content: `用户偏好测试值${current}`,
              evidence: `第${current === 1 ? "一" : "二"}轮`,
              importance: 0.7,
              confidence: 0.8,
            },
          ]),
        };
      },
    };
    const extractor = new MemoryExtractor(settings, model, memory);
    try {
      await Promise.all([
        extractor.extract({
          userText: "第一轮",
          assistantText: "收到",
          sourceUserId: "user-1",
        }),
        extractor.extract({
          userText: "第二轮",
          assistantText: "收到",
          sourceUserId: "user-2",
        }),
      ]);

      expect(maxActive).toBe(1);
      expect(memory.list("active", undefined, 20, 0).items).toHaveLength(2);
    } finally {
      await extractor.close();
      database.close();
    }
  });

  it("falls back to a state fact when the extractor misses explicit illness", async () => {
    const { settings, database, memory } = testContext();
    const model: ModelPort = {
      async *stream() {
        yield { delta: "[]" };
      },
    };
    const extractor = new MemoryExtractor(settings, model, memory);
    try {
      const result = await extractor.extract({
        userText: "我今天发烧了，头也很晕。",
        assistantText: "先躺好。",
        sourceUserId: "user-state",
        sourceAssistantId: "assistant-state",
      });

      expect(result).toMatchObject({
        stored: 1,
        fallback: true,
      });
      expect(memory.list("active", undefined, 20, 0).items[0]).toMatchObject({
        type: "state",
        subject: "当前状态",
        source_user_message_id: "user-state",
        source_assistant_message_id: "assistant-state",
      });
    } finally {
      await extractor.close();
      database.close();
    }
  });

  it("rejects extracted facts whose evidence is not in the user message", async () => {
    const { settings, database, memory } = testContext();
    const model: ModelPort = {
      async *stream() {
        yield {
          delta: JSON.stringify([
            {
              type: "preference",
              subject: "宠物",
              content: "用户喜欢猫。",
              evidence: "我喜欢猫。",
              importance: 0.8,
              confidence: 0.9,
            },
          ]),
        };
      },
    };
    const extractor = new MemoryExtractor(settings, model, memory);
    try {
      const result = await extractor.extract({
        userText: "今天天气不错。",
        assistantText: "是啊，我也喜欢猫。",
        sourceUserId: "user-no-pet",
        sourceAssistantId: "assistant-no-pet",
      });

      expect(result).toMatchObject({
        stored: 0,
        rejected: 1,
      });
      expect(memory.list(undefined, undefined, 20, 0).total).toBe(0);
    } finally {
      await extractor.close();
      database.close();
    }
  });

  it("stores future wishes as goals with evidence", async () => {
    const { settings, database, memory } = testContext();
    const model: ModelPort = {
      async *stream() {
        yield {
          delta: JSON.stringify([
            {
              type: "goal",
              subject_id: null,
              subject: "旅行目的地",
              content: "用户想再去一次大理。",
              evidence: "我很想再去一次大理。",
              importance: 0.8,
              confidence: 0.9,
            },
          ]),
        };
      },
    };
    const extractor = new MemoryExtractor(settings, model, memory);
    try {
      const result = await extractor.extract({
        userText: "我很想再去一次大理。",
        assistantText: "大理啊……",
        sourceUserId: "user-dali",
        sourceAssistantId: "assistant-dali",
      });

      expect(result.stored).toBe(1);
      expect(memory.list("active", "goal", 20, 0).items[0]).toMatchObject({
        type: "goal",
        subject: "旅行目的地",
        content: "用户想再去一次大理。",
        evidence: "我很想再去一次大理。",
      });
    } finally {
      await extractor.close();
      database.close();
    }
  });

  it("falls back to a travel goal when extraction returns an empty array", async () => {
    const { settings, database, memory } = testContext();
    const model: ModelPort = {
      async *stream() {
        yield { delta: "[]" };
      },
    };
    const extractor = new MemoryExtractor(settings, model, memory);
    try {
      const result = await extractor.extract({
        userText: "我很想再去一次大理。",
        assistantText: "大理啊……",
      });

      expect(result).toMatchObject({
        stored: 1,
        fallback: true,
      });
      expect(memory.list("active", "goal", 20, 0).items[0]).toMatchObject({
        subject: "旅行目的地",
        evidence: "我很想再去一次大理。",
      });
    } finally {
      await extractor.close();
      database.close();
    }
  });

  it("rejects a question used as evidence for a declared preference", async () => {
    const { settings, database, memory } = testContext();
    const model: ModelPort = {
      async *stream() {
        yield {
          delta: JSON.stringify([
            {
              type: "preference",
              subject: "常喝饮品",
              content: "用户喜欢咖啡。",
              evidence: "我现在喜欢喝什么？",
              importance: 0.7,
              confidence: 0.9,
            },
          ]),
        };
      },
    };
    const extractor = new MemoryExtractor(settings, model, memory);
    try {
      const result = await extractor.extract({
        userText: "我现在喜欢喝什么？",
        assistantText: "我记得你喜欢咖啡。",
      });

      expect(result).toMatchObject({
        stored: 0,
        rejected: 1,
      });
      expect(memory.list(undefined, undefined, 20, 0).total).toBe(0);
    } finally {
      await extractor.close();
      database.close();
    }
  });

  it("falls back to an event for an explicit past visit", async () => {
    const { settings, database, memory } = testContext();
    const model: ModelPort = {
      async *stream() {
        yield { delta: "[]" };
      },
    };
    const extractor = new MemoryExtractor(settings, model, memory);
    try {
      const result = await extractor.extract({
        userText: "上周末我去了苏州看园林展。",
        assistantText: "苏州的园子啊……",
      });

      expect(result).toMatchObject({
        stored: 1,
        fallback: true,
      });
      expect(memory.list("active", "event", 20, 0).items[0]).toMatchObject({
        subject: "看展经历",
        evidence: "上周末我去了苏州看园林展。",
      });
    } finally {
      await extractor.close();
      database.close();
    }
  });

  it("falls back to a stable preference for 'I also like this city'", async () => {
    const { settings, database, memory } = testContext();
    const model: ModelPort = {
      async *stream() {
        yield { delta: "[]" };
      },
    };
    const extractor = new MemoryExtractor(settings, model, memory);
    try {
      const result = await extractor.extract({
        userText: "我也喜欢丽江这座城市",
        assistantText: "丽江……",
      });

      expect(result).toMatchObject({
        stored: 1,
        fallback: true,
      });
      expect(memory.list("active", "preference", 20, 0).items[0]).toMatchObject(
        {
          subject: "喜欢的地方",
          evidence: "我也喜欢丽江这座城市",
        },
      );
    } finally {
      await extractor.close();
      database.close();
    }
  });

  it("recovers a pending extraction job after restart", async () => {
    const { settings, database, memory } = testContext();
    const job = database.enqueueMemoryExtractionJob({
      sessionId: "default",
      userText: "我也喜欢丽江这座城市",
      assistantText: "丽江……",
      sourceUserId: "recover-user",
      sourceAssistantId: "recover-assistant",
    });
    const model: ModelPort = {
      async *stream() {
        yield {
          delta: JSON.stringify([
            {
              type: "preference",
              subject: "喜欢的地方",
              content: "用户喜欢丽江。",
              evidence: "我也喜欢丽江这座城市",
              importance: 0.7,
              confidence: 0.9,
            },
          ]),
        };
      },
    };
    const extractor = new MemoryExtractor(settings, model, memory);
    try {
      extractor.start();
      await vi.waitFor(() => {
        expect(memory.list("active", "preference", 20, 0).total).toBe(1);
      });
      expect(database.getMemoryExtractionJob(job.id)?.status).toBe("done");
    } finally {
      await extractor.close();
      database.close();
    }
  });

  it("backfills recent historical messages that predate the job queue", async () => {
    const { settings, database, memory } = testContext();
    const userId = database.insertUserMessage(
      "default",
      "我也喜欢丽江这座城市",
    );
    const assistantId = database.insertAssistantMessage("default", "丽江……");
    const model: ModelPort = {
      async *stream() {
        yield {
          delta: JSON.stringify([
            {
              type: "preference",
              subject: "喜欢的地方",
              content: "用户喜欢丽江。",
              evidence: "我也喜欢丽江这座城市",
              importance: 0.7,
              confidence: 0.9,
            },
          ]),
        };
      },
    };
    const extractor = new MemoryExtractor(settings, model, memory);
    try {
      extractor.start();
      await vi.waitFor(() => {
        expect(memory.list("active", "preference", 20, 0).total).toBe(1);
      });
      const job = database.get<{ status: string }>(
        "SELECT status FROM memory_extraction_jobs " +
          "WHERE source_user_message_id = ? AND source_assistant_message_id = ?",
        userId,
        assistantId,
      );
      expect(job?.status).toBe("done");
    } finally {
      await extractor.close();
      database.close();
    }
  });

  it("backfills historical goals in original message order", async () => {
    const { settings, database, memory } = testContext();
    database.insertUserMessage("default", "我很想再去一次大理");
    database.insertAssistantMessage("default", "大理……");
    database.insertUserMessage("default", "我最想去洱海");
    database.insertAssistantMessage("default", "洱海……");
    const model: ModelPort = {
      async *stream(messages) {
        const content = messages.at(-1)?.content ?? "";
        const place = content.includes("洱海") ? "洱海" : "大理";
        const evidence =
          place === "洱海" ? "我最想去洱海" : "我很想再去一次大理";
        yield {
          delta: JSON.stringify([
            {
              type: "goal",
              subject: "旅行目的地",
              content: `用户想去${place}。`,
              evidence,
              importance: 0.7,
              confidence: 0.9,
            },
          ]),
        };
      },
    };
    const extractor = new MemoryExtractor(settings, model, memory);
    try {
      extractor.start();
      await vi.waitFor(() => {
        expect(memory.list(undefined, undefined, 20, 0).total).toBe(2);
      });
      const active = memory.list("active", "goal", 20, 0).items;
      expect(active).toHaveLength(1);
      expect(active[0]?.content).toContain("洱海");
      expect(
        memory.list("superseded", "goal", 20, 0).items[0]?.content,
      ).toContain("大理");
    } finally {
      await extractor.close();
      database.close();
    }
  });
});
