import type { Settings } from "../config/settings.js";
import type { Database } from "../storage/database.js";
import { nowIso } from "../storage/database.js";
import type { MemoryService } from "./fact-service.js";
import type { MemoryFact } from "./types.js";

const HALF_LIFE_DAYS: Record<string, number> = {
  preference: 30,
  goal: 45,
  fact: 30,
  event: 14,
  state: 3,
};

const TYPE_WEIGHT: Record<string, number> = {
  preference: 1,
  goal: 0.9,
  fact: 0.7,
  event: 0.5,
  state: 0.3,
};

const SENSITIVE_PATTERN =
  /(健康|疾病|医疗|诊断|收入|工资|债务|财务|政治|宗教|性取向|身份证|银行卡|密码|家庭住址)/;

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

interface GroupedSignals {
  topicKey: string;
  label: string;
  type: string;
  facts: MemoryFact[];
  contributions: number[];
}

export class PreferenceProfileService {
  constructor(
    private readonly settings: Settings,
    private readonly db: Database,
    private readonly memory: MemoryService,
  ) {}

  recalculate(limit = 30): PreferenceProfile[] {
    if (!this.settings.features.memory) return [];
    const facts = this.memory
      .list("active", undefined, 500, 0)
      .items.filter(
        (fact) =>
          fact.subject &&
          !SENSITIVE_PATTERN.test(`${fact.subject} ${fact.content}`),
      );
    const groups = new Map<string, GroupedSignals>();
    const now = Date.now();
    for (const fact of facts) {
      const topicKey = `${fact.type}:${fact.subject!.trim()}`;
      const group = groups.get(topicKey) ?? {
        topicKey,
        label: fact.subject!.trim(),
        type: fact.type,
        facts: [],
        contributions: [],
      };
      group.facts.push(fact);
      group.contributions.push(scoreFact(fact, now));
      groups.set(topicKey, group);
    }

    const profiles = [...groups.values()]
      .map((group) => profileFromGroup(group, now))
      .sort((left, right) => right.score - left.score)
      .slice(0, Math.max(1, limit));

    this.db.transaction(() => {
      this.db.run("DELETE FROM preference_profiles");
      for (const profile of profiles) {
        this.db.run(
          "INSERT INTO preference_profiles(" +
            "topic_key,label,type,score,confidence,signal_count," +
            "source_fact_ids,source_contents,last_signal_at,expires_at,updated_at" +
            ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          profile.topicKey,
          profile.label,
          profile.type,
          profile.score,
          profile.confidence,
          profile.signalCount,
          JSON.stringify(profile.sourceFactIds),
          JSON.stringify(profile.sourceContents),
          profile.lastSignalAt,
          profile.expiresAt,
          profile.updatedAt,
        );
      }
    });
    return profiles;
  }

  list(limit = 30): PreferenceProfile[] {
    return this.db
      .all(
        "SELECT * FROM preference_profiles ORDER BY score DESC, updated_at DESC LIMIT ?",
        Math.max(1, limit),
      )
      .map(profileFromRow);
  }
}

function scoreFact(fact: MemoryFact, now: number): number {
  const ageDays = Math.max(
    0,
    (now - Date.parse(fact.last_confirmed_at || fact.updated_at)) / 86_400_000,
  );
  const halfLife = HALF_LIFE_DAYS[fact.type] ?? 30;
  const recency = 0.5 ** (ageDays / halfLife);
  const typeWeight = TYPE_WEIGHT[fact.type] ?? 0.6;
  const base =
    0.42 +
    clamp(fact.confidence, 0, 1) * 0.36 +
    clamp(fact.importance, 0, 1) * 0.22;
  const evidence = fact.evidence ? 1 : 0.78;
  return clamp(base * typeWeight * recency * evidence, 0, 1);
}

function profileFromGroup(
  group: GroupedSignals,
  now: number,
): PreferenceProfile {
  const sortedContributions = [...group.contributions].sort(
    (left, right) => right - left,
  );
  const strongest = sortedContributions[0] ?? 0;
  const reinforcement = Math.min(
    0.18,
    Math.max(0, sortedContributions.length - 1) * 0.04,
  );
  const score = clamp(strongest + (1 - strongest) * reinforcement, 0, 1);
  const confidence = clamp(
    group.facts.reduce((total, fact) => total + fact.confidence, 0) /
      Math.max(1, group.facts.length),
    0,
    1,
  );
  const latest = Math.max(
    ...group.facts.map((fact) =>
      Date.parse(fact.last_confirmed_at || fact.updated_at),
    ),
  );
  const sources = [...group.facts]
    .sort(
      (left, right) =>
        Date.parse(right.last_confirmed_at) -
        Date.parse(left.last_confirmed_at),
    )
    .slice(0, 8);
  const updatedAt = new Date().toISOString();
  return {
    topicKey: group.topicKey,
    label: group.label,
    type: group.type,
    score,
    confidence,
    signalCount: group.facts.length,
    sourceFactIds: sources.map((fact) => fact.id),
    sourceContents: sources.map((fact) => fact.content),
    lastSignalAt: new Date(latest).toISOString(),
    expiresAt: new Date(now + 7 * 86_400_000).toISOString(),
    updatedAt,
  };
}

function profileFromRow(row: Record<string, unknown>): PreferenceProfile {
  return {
    topicKey: String(row.topic_key),
    label: String(row.label),
    type: String(row.type),
    score: Number(row.score),
    confidence: Number(row.confidence),
    signalCount: Number(row.signal_count),
    sourceFactIds: parseStringArray(row.source_fact_ids),
    sourceContents: parseStringArray(row.source_contents),
    lastSignalAt: String(row.last_signal_at),
    expiresAt: String(row.expires_at),
    updatedAt: String(row.updated_at),
  };
}

function parseStringArray(value: unknown): string[] {
  try {
    const parsed: unknown = JSON.parse(String(value));
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
