import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadSettings } from "../config/settings.js";
import { Database } from "../storage/database.js";
import { PreferenceProfileService } from "./preferences.js";
import { MemoryService } from "./service.js";

const directories: string[] = [];

function context() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "soul-mate-prefs-"));
  directories.push(directory);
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
  settings.features.memory = true;
  settings.logging.level = "silent";
  const database = new Database(settings);
  const memory = new MemoryService(settings, database);
  const preferences = new PreferenceProfileService(
    settings,
    database,
    memory,
  );
  return { database, memory, preferences };
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("PreferenceProfileService", () => {
  it("derives and persists profiles only from active memories", () => {
    const { database, memory, preferences } = context();
    try {
      memory.storeFact({
        type: "preference",
        subject: "手作偏好",
        content: "用户喜欢羊毛毡。",
        evidence: "我喜欢羊毛毡",
        importance: 0.9,
        confidence: 0.95,
      });
      memory.storeFact({
        type: "goal",
        subject: "旅行目的地",
        content: "用户想去洱海。",
        evidence: "我最想去洱海",
        importance: 0.8,
        confidence: 0.9,
      });
      const old = memory.storeFact({
        type: "preference",
        subject: "常喝饮品",
        content: "用户喜欢咖啡。",
        evidence: "我喜欢咖啡",
        importance: 0.8,
        confidence: 0.9,
      });
      memory.storeFact({
        type: "preference",
        subject: "常喝饮品",
        content: "用户更喜欢乌龙茶。",
        evidence: "我现在喜欢乌龙茶",
        importance: 0.8,
        confidence: 0.9,
      });

      const profiles = preferences.recalculate();
      expect(profiles.map((profile) => profile.label)).toEqual(
        expect.arrayContaining(["手作偏好", "旅行目的地", "常喝饮品"]),
      );
      const drinks = profiles.find((profile) => profile.label === "常喝饮品");
      expect(drinks?.sourceFactIds).not.toContain(old.id);
      expect(drinks?.sourceContents).toContain("用户更喜欢乌龙茶。");
      expect(preferences.list()).toHaveLength(profiles.length);
    } finally {
      database.close();
    }
  });

  it("excludes sensitive topics from inferred preference profiles", () => {
    const { database, memory, preferences } = context();
    try {
      memory.storeFact({
        type: "fact",
        subject: "医疗情况",
        content: "用户有某种疾病。",
        evidence: "我最近在治疗",
        importance: 0.9,
        confidence: 0.9,
      });
      memory.storeFact({
        type: "preference",
        subject: "阅读偏好",
        content: "用户喜欢阅读小说。",
        evidence: "我喜欢看小说",
        importance: 0.8,
        confidence: 0.9,
      });

      const profiles = preferences.recalculate();
      expect(profiles.map((profile) => profile.label)).toEqual(["阅读偏好"]);
    } finally {
      database.close();
    }
  });

  it("keeps stronger explicit preferences above short-lived states", () => {
    const { database, memory, preferences } = context();
    try {
      memory.storeFact({
        type: "preference",
        subject: "娱乐偏好",
        content: "用户喜欢单机游戏。",
        evidence: "我喜欢单机游戏",
        importance: 0.8,
        confidence: 0.9,
      });
      memory.storeFact({
        type: "state",
        subject: "当前状态",
        content: "用户今天有点累。",
        evidence: "我今天有点累",
        importance: 0.8,
        confidence: 0.9,
      });

      const profiles = preferences.recalculate();
      expect(profiles[0]?.label).toBe("娱乐偏好");
      expect(profiles.find((profile) => profile.label === "当前状态")?.score).toBeLessThan(
        profiles[0]?.score ?? 0,
      );
    } finally {
      database.close();
    }
  });
});
