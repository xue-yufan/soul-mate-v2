import type { ChatMessage, ModelPort } from "@soul-mate/agent-contracts";
import type { Settings } from "../config/settings.js";
import type { MemoryExtractionJob } from "../storage/database.js";
import type { MemoryService } from "./fact-service.js";

const MEMORY_EXTRACTION_VERSION = 3;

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
