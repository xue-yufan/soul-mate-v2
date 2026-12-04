import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { loadSettings } from "../config/settings.js";
import { MemoryService } from "../memory/fact-service.js";
import { Database } from "./database.js";

const temporaryDirectories: string[] = [];

function testSettings(): {
  settings: ReturnType<typeof loadSettings>;
  directory: string;
} {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "soul-mate-storage-"),
  );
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
  return { settings, directory };
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("database migrations and backups", () => {
  it("creates the current schema on a new database", () => {
    const { settings, directory } = testSettings();
    const database = new Database(settings);
    try {
      const health = database.health() as {
        schema_version: string;
        integrity: string;
        backup_dir: string;
        latest_backup: unknown;
      };
      expect(health.schema_version).toBe("9");
      expect(health.integrity).toBe("ok");
      expect(health.backup_dir).toBe(path.join(directory, "backups"));
      expect(health.latest_backup).toBeNull();
      const columns = database
        .all("PRAGMA table_info(memory_facts)")
        .map((row) => String(row.name));
      expect(columns).toEqual(
        expect.arrayContaining([
          "subject",
          "evidence",
          "confidence",
          "last_confirmed_at",
          "source_user_message_id",
          "source_assistant_message_id",
          "superseded_by",
          "pinned",
          "pinned_at",
        ]),
      );
      expect(
        database.get(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memory_extraction_jobs'",
        ),
      ).toMatchObject({ name: "memory_extraction_jobs" });
      expect(
        database
          .all("PRAGMA table_info(memory_extraction_jobs)")
          .map((row) => String(row.name)),
      ).toContain("extractor_version");
      expect(
        database.get(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'preference_profiles'",
        ),
      ).toMatchObject({ name: "preference_profiles" });
      expect(
        database.get(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'suggestion_events'",
        ),
      ).toMatchObject({ name: "suggestion_events" });
    } finally {
      database.close();
    }
  });

  it("creates a daily snapshot when reopening an existing database", () => {
    const { settings, directory } = testSettings();
    const first = new Database(settings);
    first.insertUserMessage("default", "备份中的消息");
    first.close();

    const second = new Database(settings);
    try {
      const health = second.health() as {
        latest_backup: { path: string } | null;
      };
      expect(health.latest_backup?.path).toBeTruthy();
      const backup = new DatabaseSync(health.latest_backup!.path, {
        readOnly: true,
      });
      try {
        const row = backup
          .prepare("SELECT COUNT(*) AS n FROM messages")
          .get() as { n: number };
        expect(Number(row.n)).toBe(1);
      } finally {
        backup.close();
      }
      expect(fs.existsSync(path.join(directory, "backups"))).toBe(true);
    } finally {
      second.close();
    }
  });

  it("backs up a legacy database before applying pending migrations", () => {
    const { settings, directory } = testSettings();
    const first = new Database(settings);
    first.insertUserMessage("default", "升级前消息");
    first.close();

    const legacy = new DatabaseSync(settings.paths.sqlite_path);
    try {
      legacy.exec("DROP TABLE schema_migrations;");
      legacy.exec(
        "ALTER TABLE session_summaries DROP COLUMN summarized_through_rowid;",
      );
      dropMemoryLifecycleColumns(legacy);
      legacy.exec("DROP TABLE IF EXISTS memory_extraction_jobs;");
      legacy.exec("UPDATE meta SET value = '1' WHERE key = 'schema_version';");
      legacy.exec("PRAGMA user_version = 1;");
    } finally {
      legacy.close();
    }

    const upgraded = new Database(settings);
    try {
      const health = upgraded.health() as {
        schema_version: string;
        migration: {
          fromVersion: number;
          toVersion: number;
          backupPath: string;
        } | null;
      };
      expect(health.schema_version).toBe("9");
      expect(health.migration).toMatchObject({
        fromVersion: 1,
        toVersion: 9,
      });
      expect(health.migration?.backupPath).toBeTruthy();
      expect(fs.existsSync(health.migration!.backupPath)).toBe(true);

      const backups = fs
        .readdirSync(path.join(directory, "backups"))
        .filter((name) => name.startsWith("pre-migration-"));
      expect(backups).toHaveLength(1);
    } finally {
      upgraded.close();
    }
  });

  it("migrates an existing v2 database and preserves a pre-migration backup", () => {
    const { settings, directory } = testSettings();
    const first = new Database(settings);
    first.close();

    const legacy = new DatabaseSync(settings.paths.sqlite_path);
    try {
      legacy.exec("DROP TABLE schema_migrations;");
      legacy.exec(
        "ALTER TABLE session_summaries DROP COLUMN summarized_through_rowid;",
      );
      dropMemoryLifecycleColumns(legacy);
      legacy.exec("DROP TABLE IF EXISTS memory_extraction_jobs;");
      legacy.exec("UPDATE meta SET value = '2' WHERE key = 'schema_version';");
      legacy.exec("PRAGMA user_version = 0;");
    } finally {
      legacy.close();
    }

    const adopted = new Database(settings);
    try {
      const health = adopted.health() as {
        schema_version: string;
        migration: {
          fromVersion: number;
          toVersion: number;
        } | null;
      };
      expect(health.schema_version).toBe("9");
      expect(health.migration).toMatchObject({
        fromVersion: 2,
        toVersion: 9,
      });
      const migrations = new DatabaseSync(settings.paths.sqlite_path, {
        readOnly: true,
      });
      try {
        const row = migrations
          .prepare("SELECT version FROM schema_migrations ORDER BY version")
          .get() as { version: number };
        expect(Number(row.version)).toBe(3);
      } finally {
        migrations.close();
      }
      expect(
        fs
          .readdirSync(path.join(directory, "backups"))
          .filter((name) => name.startsWith("pre-migration-")),
      ).toHaveLength(1);
    } finally {
      adopted.close();
    }
  });

  it("migrates a v7 database through preference profiles and pinning", () => {
    const { settings } = testSettings();
    const first = new Database(settings);
    const memory = new MemoryService(settings, first);
    const fact = memory.storeFact({
      type: "preference",
      subject: "饮品偏好",
      content: "用户喜欢乌龙茶。",
      evidence: "我喜欢乌龙茶。",
      importance: 0.8,
      confidence: 0.9,
    });
    first.close();

    const legacy = new DatabaseSync(settings.paths.sqlite_path);
    try {
      legacy.exec("DELETE FROM schema_migrations WHERE version IN (8, 9);");
      legacy.exec("DROP TABLE suggestion_events;");
      legacy.exec("DROP TABLE preference_profiles;");
      dropMemoryPinningColumns(legacy);
      legacy.exec("UPDATE meta SET value = '7' WHERE key = 'schema_version';");
      legacy.exec("PRAGMA user_version = 7;");
    } finally {
      legacy.close();
    }

    const upgraded = new Database(settings);
    try {
      const health = upgraded.health();
      expect(health.schema_version).toBe("9");
      expect(health.migration).toMatchObject({
        fromVersion: 7,
        toVersion: 9,
      });
      const migrated = new MemoryService(settings, upgraded).get(fact.id);
      expect(migrated).toMatchObject({
        content: "用户喜欢乌龙茶。",
        status: "active",
        confidence: 0.9,
        subject: "饮品偏好",
        evidence: "我喜欢乌龙茶。",
      });
      expect(migrated?.last_confirmed_at).toBeTruthy();
    } finally {
      upgraded.close();
    }
  });

  it("migrates a v8 database and adds memory pinning without losing facts", () => {
    const { settings } = testSettings();
    const first = new Database(settings);
    const memory = new MemoryService(settings, first);
    const fact = memory.storeFact({
      type: "fact",
      subject: "宠物名字",
      content: "用户的猫叫橘子。",
      importance: 0.7,
      confidence: 0.9,
    });
    first.close();

    const legacy = new DatabaseSync(settings.paths.sqlite_path);
    try {
      legacy.exec("DELETE FROM schema_migrations WHERE version = 9;");
      dropMemoryPinningColumns(legacy);
      legacy.exec("UPDATE meta SET value = '8' WHERE key = 'schema_version';");
      legacy.exec("PRAGMA user_version = 8;");
    } finally {
      legacy.close();
    }

    const upgraded = new Database(settings);
    try {
      expect(upgraded.health()).toMatchObject({
        schema_version: "9",
        migration: {
          fromVersion: 8,
          toVersion: 9,
        },
      });
      expect(new MemoryService(settings, upgraded).get(fact.id)).toMatchObject({
        content: "用户的猫叫橘子。",
        pinned: false,
        pinned_at: null,
      });
    } finally {
      upgraded.close();
    }
  });

  it("refuses to open a database created by a newer application version", () => {
    const { settings } = testSettings();
    const first = new Database(settings);
    first.close();

    const future = new DatabaseSync(settings.paths.sqlite_path);
    try {
      future.exec("UPDATE meta SET value = '99' WHERE key = 'schema_version';");
      future.exec("PRAGMA user_version = 99;");
    } finally {
      future.close();
    }

    expect(() => new Database(settings)).toThrow(
      "数据库版本 99 高于当前应用支持的版本",
    );
  });
});

function dropMemoryLifecycleColumns(database: DatabaseSync): void {
  dropMemoryPinningColumns(database);
  database.exec("DROP INDEX IF EXISTS idx_facts_active_subject;");
  database.exec("DROP INDEX IF EXISTS idx_facts_superseded_by;");
  for (const column of [
    "subject",
    "evidence",
    "confidence",
    "last_confirmed_at",
    "source_user_message_id",
    "source_assistant_message_id",
    "superseded_by",
  ]) {
    database.exec(`ALTER TABLE memory_facts DROP COLUMN ${column};`);
  }
}

function dropMemoryPinningColumns(database: DatabaseSync): void {
  database.exec("DROP INDEX IF EXISTS idx_facts_active_pinned;");
  for (const column of ["pinned", "pinned_at"]) {
    database.exec(`ALTER TABLE memory_facts DROP COLUMN ${column};`);
  }
}
