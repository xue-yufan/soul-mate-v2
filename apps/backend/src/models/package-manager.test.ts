import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadSettings } from "../config/settings.js";
import type { Runtime } from "../runtime.js";
import { ModelPackageManager } from "./package-manager.js";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("model package manager", () => {
  it("validates, installs and removes a managed embedding package", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "soul-mate-models-"));
    temporaryDirectories.push(root);
    const source = path.join(root, "source-embedding");
    fs.mkdirSync(source);
    for (const [name, content] of [
      ["config.json", '{"model_type":"bert"}'],
      ["tokenizer.json", '{"vocab":{}}'],
      ["model.safetensors", "test weights"],
    ] as const) {
      fs.writeFileSync(path.join(source, name), content);
    }

    const settings = loadSettings();
    settings.paths = {
      ...settings.paths,
      data_dir: root,
      sqlite_path: path.join(root, "soul_mate.db"),
      log_dir: path.join(root, "logs"),
      log_file: path.join(root, "logs", "backend.log"),
      chroma_dir: path.join(root, "chroma"),
      documents_dir: path.join(root, "documents"),
      embed_model_dir: null,
    };
    const manager = new ModelPackageManager({ settings } as Runtime);

    const installed = await manager.installFromDirectory("embedding", source);
    expect(installed.path).toBe(path.join(root, "models", "embedding"));
    expect(installed.manifest.kind).toBe("embedding");
    expect(installed.manifest.packageSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(
      fs.existsSync(path.join(installed.path, ".soul-mate-model.json")),
    ).toBe(true);

    const valid = await manager.validate(
      "embedding",
      installed.path,
      installed.manifest.packageSha256,
    );
    expect(valid).toMatchObject({
      valid: true,
      missing: [],
      checksum_match: true,
    });

    const invalid = await manager.validate(
      "embedding",
      installed.path,
      "0".repeat(64),
    );
    expect(invalid).toMatchObject({
      valid: false,
      checksum_match: false,
    });

    settings.paths.embed_model_dir = installed.path;
    expect(manager.remove("embedding")).toMatchObject({
      removed: true,
      path: installed.path,
    });
    expect(fs.existsSync(installed.path)).toBe(false);
  });

  it("rejects incomplete packages and duplicate managed installs", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "soul-mate-models-"));
    temporaryDirectories.push(root);
    const settings = loadSettings();
    settings.paths = {
      ...settings.paths,
      data_dir: root,
      sqlite_path: path.join(root, "soul_mate.db"),
      embed_model_dir: null,
    };
    const manager = new ModelPackageManager({ settings } as Runtime);
    const source = path.join(root, "source");
    fs.mkdirSync(source);
    fs.writeFileSync(path.join(source, "config.json"), "{}");

    await expect(
      manager.installFromDirectory("embedding", source),
    ).rejects.toThrow("模型包校验失败");
    expect(fs.existsSync(manager.managedPath("embedding"))).toBe(false);

    fs.writeFileSync(path.join(source, "tokenizer.json"), "{}");
    fs.writeFileSync(path.join(source, "model.safetensors"), "weights");
    await manager.installFromDirectory("embedding", source);
    await expect(
      manager.installFromDirectory("embedding", source),
    ).rejects.toThrow("受管目录中已存在同类型模型");
  });
});
