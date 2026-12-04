import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Runtime } from "../runtime.js";
import { inspectRuntimeModules, type ModuleState } from "../diagnostics.js";

export type ManagedModelKind = "embedding" | "asr" | "tts";
export type ModelPackageKind = ManagedModelKind | "vision";

export interface ModelManifest {
  schema: 1;
  kind: ManagedModelKind;
  name: string;
  version: string;
  createdAt: string;
  files: Record<string, string>;
  packageSha256: string;
}

export interface ModelHardwareProfile {
  platform: string;
  arch: string;
  cpuModel: string;
  logicalCores: number;
  memoryGb: number;
}

export interface ModelPackageStatus {
  kind: ModelPackageKind;
  label: string;
  state: "ready" | "incomplete" | "missing" | "external" | "disabled";
  module_state: ModuleState;
  message: string;
  installed: boolean;
  valid: boolean;
  enabled: boolean;
  configured_path: string | null;
  managed_path: string | null;
  is_managed: boolean;
  version: string | null;
  size_bytes: number;
  missing: string[];
  recommended_device: string;
  hardware: ModelHardwareProfile;
  can_install: boolean;
  can_remove: boolean;
}

export interface ModelValidationResult {
  valid: boolean;
  missing: string[];
  files: Record<string, string>;
  package_sha256: string | null;
  expected_sha256: string | null;
  checksum_match: boolean | null;
}

interface ModelDefinition {
  kind: ModelPackageKind;
  label: string;
  required: string[][];
  configPath: string | null;
}

const MANIFEST_NAME = ".soul-mate-model.json";

const DEFINITIONS: Record<ModelPackageKind, ModelDefinition> = {
  embedding: {
    kind: "embedding",
    label: "向量嵌入",
    required: [["config.json"], ["tokenizer.json"], ["model.safetensors"]],
    configPath: "paths.embed_model_dir",
  },
  asr: {
    kind: "asr",
    label: "语音识别",
    required: [["model.onnx", "ggml-*.bin"]],
    configPath: "voice.model_dir",
  },
  tts: {
    kind: "tts",
    label: "语音合成",
    required: [
      ["front.onnx"],
      ["decoder.onnx"],
      ["tokens.txt"],
      ["lexicon.txt"],
    ],
    configPath: "tts.model_dir",
  },
  vision: {
    kind: "vision",
    label: "视觉模型",
    required: [],
    configPath: null,
  },
};

export class ModelPackageManager {
  constructor(private readonly runtime: Runtime) {}

  modelRoot(): string {
    return path.join(this.runtime.settings.paths.data_dir, "models");
  }

  managedPath(kind: ManagedModelKind): string {
    return path.join(this.modelRoot(), kind);
  }

  async snapshot(): Promise<{
    model_root: string;
    hardware: ModelHardwareProfile;
    items: ModelPackageStatus[];
  }> {
    const modules = await inspectRuntimeModules(this.runtime);
    const hardware = hardwareProfile();
    const items = await Promise.all(
      (Object.keys(DEFINITIONS) as ModelPackageKind[]).map(async (kind) =>
        this.inspect(kind, modules, hardware),
      ),
    );
    return { model_root: this.modelRoot(), hardware, items };
  }

  async validate(
    kind: ModelPackageKind,
    directory = this.configuredPath(kind),
    expectedSha256?: string,
  ): Promise<ModelValidationResult> {
    const definition = DEFINITIONS[kind];
    if (definition.required.length === 0) {
      throw new Error("视觉模型由外部服务管理，不适用本地模型包校验");
    }
    if (!directory) throw new Error("尚未配置模型目录");
    return validateDirectory(definition, directory, expectedSha256);
  }

  async installFromDirectory(
    kind: ManagedModelKind,
    sourceDirectory: string,
    options: { expectedSha256?: string; force?: boolean } = {},
  ): Promise<{
    path: string;
    manifest: ModelManifest;
    validation: ModelValidationResult;
  }> {
    const definition = DEFINITIONS[kind];
    const source = fs.realpathSync(sourceDirectory);
    if (!fs.statSync(source).isDirectory())
      throw new Error("模型包来源不是目录");
    const destination = this.managedPath(kind);
    if (isSameOrInside(source, destination)) {
      throw new Error("来源目录已经是受管模型目录，无需重复安装");
    }
    fs.mkdirSync(this.modelRoot(), { recursive: true });
    const temporary = path.join(
      this.modelRoot(),
      `.install-${kind}-${crypto.randomUUID()}`,
    );
    try {
      copyDirectory(source, temporary);
      const validation = await validateDirectory(
        definition,
        temporary,
        options.expectedSha256,
      );
      if (!validation.valid || !validation.package_sha256) {
        throw new Error(
          `模型包校验失败：${validation.missing.join("、") || "SHA256 不匹配"}`,
        );
      }
      const manifest: ModelManifest = {
        schema: 1,
        kind,
        name: path.basename(source),
        version: readManifest(temporary)?.version ?? "local",
        createdAt: new Date().toISOString(),
        files: validation.files,
        packageSha256: validation.package_sha256,
      };
      writeManifest(temporary, manifest);
      if (fs.existsSync(destination)) {
        if (!options.force) throw new Error("受管目录中已存在同类型模型");
        fs.rmSync(destination, { recursive: true, force: true });
      }
      fs.renameSync(temporary, destination);
      return {
        path: destination,
        manifest,
        validation: {
          ...validation,
          package_sha256: manifest.packageSha256,
        },
      };
    } catch (error) {
      fs.rmSync(temporary, { recursive: true, force: true });
      throw error;
    }
  }

  remove(kind: ManagedModelKind): { removed: boolean; path: string } {
    const target = this.managedPath(kind);
    if (!fs.existsSync(target)) throw new Error("受管模型目录不存在");
    const configured = this.configuredPath(kind);
    if (configured && !isSameOrInside(configured, target)) {
      throw new Error("当前模型来自外部目录，只能由用户在文件系统中删除");
    }
    fs.rmSync(target, { recursive: true, force: true });
    return { removed: true, path: target };
  }

  configPath(kind: ModelPackageKind): string | null {
    return DEFINITIONS[kind].configPath;
  }

  configuredPath(kind: ModelPackageKind): string | null {
    switch (kind) {
      case "embedding":
        return this.runtime.settings.paths.embed_model_dir;
      case "asr":
        return this.runtime.settings.voice.model_dir || null;
      case "tts":
        return this.runtime.settings.tts.model_dir || null;
      case "vision":
        return null;
    }
  }

  private async inspect(
    kind: ModelPackageKind,
    modules: Awaited<ReturnType<typeof inspectRuntimeModules>>,
    hardware: ModelHardwareProfile,
  ): Promise<ModelPackageStatus> {
    const definition = DEFINITIONS[kind];
    const configured = this.configuredPath(kind);
    const managed = kind === "vision" ? null : this.managedPath(kind);
    const moduleStatus =
      modules.find((item) => item.id === kind) ??
      modules.find((item) => item.id === "asr" && kind === "asr");
    const enabled = moduleStatus?.enabled ?? false;

    if (kind === "vision") {
      return {
        kind,
        label: definition.label,
        state: !enabled ? "disabled" : "external",
        module_state: moduleStatus?.state ?? "disabled",
        message: moduleStatus?.message ?? "视觉模型由外部服务管理",
        installed: moduleStatus?.state === "ready",
        valid: moduleStatus?.state === "ready",
        enabled,
        configured_path: null,
        managed_path: null,
        is_managed: false,
        version: null,
        size_bytes: 0,
        missing: [],
        recommended_device: "外部服务",
        hardware,
        can_install: false,
        can_remove: false,
      };
    }

    if (!enabled) {
      return {
        kind,
        label: definition.label,
        state: "disabled",
        module_state: moduleStatus?.state ?? "disabled",
        message: moduleStatus?.message ?? "功能未启用",
        installed: false,
        valid: false,
        enabled,
        configured_path: configured,
        managed_path: managed,
        is_managed: Boolean(
          configured && managed && isSameOrInside(configured, managed),
        ),
        version: null,
        size_bytes: 0,
        missing: [],
        recommended_device: recommendedDevice(kind, this.runtime),
        hardware,
        can_install: true,
        can_remove: false,
      };
    }
    if (!configured || !fs.existsSync(configured)) {
      return {
        kind,
        label: definition.label,
        state: "missing",
        module_state: moduleStatus?.state ?? "missing",
        message: configured
          ? `模型目录不存在：${configured}`
          : "尚未配置模型目录",
        installed: false,
        valid: false,
        enabled,
        configured_path: configured,
        managed_path: managed,
        is_managed: false,
        version: null,
        size_bytes: 0,
        missing: definition.required.map((group) => group.join(" / ")),
        recommended_device: recommendedDevice(kind, this.runtime),
        hardware,
        can_install: true,
        can_remove: false,
      };
    }

    const validation = await validateDirectory(definition, configured);
    const manifest = readManifest(configured);
    const isManaged = Boolean(managed && isSameOrInside(configured, managed));
    return {
      kind,
      label: definition.label,
      state: validation.valid ? "ready" : "incomplete",
      module_state: moduleStatus?.state ?? "missing",
      message: validation.valid
        ? (moduleStatus?.message ?? "模型文件完整")
        : `模型文件不完整：${validation.missing.join("、")}`,
      installed: validation.valid,
      valid: validation.valid,
      enabled,
      configured_path: configured,
      managed_path: managed,
      is_managed: isManaged,
      version: manifest?.version ?? null,
      size_bytes: directorySize(configured),
      missing: validation.missing,
      recommended_device: recommendedDevice(kind, this.runtime),
      hardware,
      can_install: true,
      can_remove: isManaged,
    };
  }
}

async function validateDirectory(
  definition: ModelDefinition,
  directory: string,
  expectedSha256?: string,
): Promise<ModelValidationResult> {
  if (!fs.existsSync(directory) || !fs.statSync(directory).isDirectory()) {
    throw new Error(`模型目录不存在：${directory}`);
  }
  const relativeFiles = listFiles(directory);
  const missing = definition.required
    .filter(
      (group) =>
        !group.some((pattern) =>
          relativeFiles.some((file) => matches(file, pattern)),
        ),
    )
    .map((group) => group.join(" / "));
  const manifest = readManifest(directory);
  const files: Record<string, string> = {};
  for (const relative of relativeFiles) {
    if (relative === MANIFEST_NAME) continue;
    files[relative] = await sha256File(path.join(directory, relative));
  }
  const packageSha256 = packageHash(files);
  const checksumMismatch =
    Boolean(expectedSha256) &&
    packageSha256.toLowerCase() !== expectedSha256!.trim().toLowerCase();
  const manifestMismatch = Boolean(
    manifest &&
    Object.entries(manifest.files).some(
      ([file, expected]) => files[file] !== expected,
    ),
  );
  return {
    valid: missing.length === 0 && !checksumMismatch && !manifestMismatch,
    missing,
    files,
    package_sha256: packageSha256,
    expected_sha256: expectedSha256 ?? null,
    checksum_match: expectedSha256 ? !checksumMismatch : null,
  };
}

function recommendedDevice(kind: ManagedModelKind, runtime: Runtime): string {
  if (kind === "tts") return runtime.settings.tts.device || "GPU";
  if (kind === "asr") {
    const threads = Math.max(1, Math.min(8, os.cpus().length));
    return `CPU · ${threads} 线程`;
  }
  return "CPU";
}

function hardwareProfile(): ModelHardwareProfile {
  return {
    platform: process.platform,
    arch: process.arch,
    cpuModel: os.cpus()[0]?.model.trim() || "未知 CPU",
    logicalCores: os.cpus().length,
    memoryGb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
  };
}

function listFiles(root: string, current = root): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
    const absolute = path.join(current, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      files.push(...listFiles(root, absolute));
    } else if (entry.isFile()) {
      files.push(path.relative(root, absolute).replaceAll("\\", "/"));
    }
  }
  return files.sort();
}

function copyDirectory(source: string, destination: string): void {
  fs.mkdirSync(destination, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(destination, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(`模型包不能包含符号链接：${entry.name}`);
    }
    if (entry.isDirectory()) {
      copyDirectory(from, to);
    } else if (entry.isFile()) {
      fs.copyFileSync(from, to);
    }
  }
}

function directorySize(root: string): number {
  let total = 0;
  for (const file of listFiles(root)) {
    try {
      total += fs.statSync(path.join(root, file)).size;
    } catch {
      // A file may disappear while scanning a user-managed directory.
    }
  }
  return total;
}

function matches(file: string, pattern: string): boolean {
  if (!pattern.includes("*"))
    return file === pattern || path.posix.basename(file) === pattern;
  const expression = new RegExp(
    `^${pattern.replaceAll(".", "\\.").replaceAll("*", ".*")}$`,
    "i",
  );
  return expression.test(file) || expression.test(path.posix.basename(file));
}

async function sha256File(file: string): Promise<string> {
  const hash = crypto.createHash("sha256");
  await new Promise<void>((resolve, reject) => {
    const stream = fs.createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", resolve);
  });
  return hash.digest("hex");
}

function packageHash(files: Record<string, string>): string {
  const hash = crypto.createHash("sha256");
  for (const [file, digest] of Object.entries(files).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    hash.update(file);
    hash.update("\0");
    hash.update(digest);
    hash.update("\n");
  }
  return hash.digest("hex");
}

function readManifest(directory: string): ModelManifest | null {
  try {
    const value: unknown = JSON.parse(
      fs.readFileSync(path.join(directory, MANIFEST_NAME), "utf8"),
    );
    if (!value || typeof value !== "object") return null;
    const manifest = value as Partial<ModelManifest>;
    if (
      manifest.schema !== 1 ||
      !manifest.kind ||
      typeof manifest.version !== "string" ||
      !manifest.files ||
      typeof manifest.files !== "object"
    ) {
      return null;
    }
    return manifest as ModelManifest;
  } catch {
    return null;
  }
}

function writeManifest(directory: string, manifest: ModelManifest): void {
  fs.writeFileSync(
    path.join(directory, MANIFEST_NAME),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
}

function isSameOrInside(candidate: string, root: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
}
