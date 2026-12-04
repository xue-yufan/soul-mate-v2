import type { FastifyInstance } from "fastify";
import type { Runtime } from "../runtime.js";
import { applyConfigPatch, restoreOverrides } from "../config/schema.js";
import { loadSettings } from "../config/settings.js";
import type {
  ManagedModelKind,
  ModelPackageKind,
} from "../models/package-manager.js";
import { HttpError } from "./errors.js";

const MANAGED_KINDS = new Set<ManagedModelKind>(["embedding", "asr", "tts"]);
const ALL_KINDS = new Set<ModelPackageKind>([
  "embedding",
  "asr",
  "tts",
  "vision",
]);

export function registerModelRoutes(
  app: FastifyInstance,
  runtime: Runtime,
): void {
  app.get("/models", async () => runtime.modelPackages.snapshot());

  app.post("/models/:kind/validate", async (request) => {
    const kind = parseKind(request.params);
    if (!ALL_KINDS.has(kind)) throw new HttpError(404, "未知模型类型");
    const body = (request.body ?? {}) as {
      directory?: unknown;
      expected_sha256?: unknown;
    };
    const directory =
      typeof body.directory === "string" && body.directory.trim()
        ? body.directory.trim()
        : undefined;
    try {
      return await runtime.modelPackages.validate(
        kind,
        directory,
        typeof body.expected_sha256 === "string"
          ? body.expected_sha256.trim()
          : undefined,
      );
    } catch (error) {
      throw new HttpError(400, errorMessage(error));
    }
  });

  app.post("/models/:kind/install", async (request) => {
    const kind = parseKind(request.params);
    if (!MANAGED_KINDS.has(kind as ManagedModelKind)) {
      throw new HttpError(400, "该模型类型不支持本地包安装");
    }
    const modelKind = kind as ManagedModelKind;
    const body = (request.body ?? {}) as {
      source_dir?: unknown;
      expected_sha256?: unknown;
      force?: unknown;
    };
    const sourceDir =
      typeof body.source_dir === "string" ? body.source_dir.trim() : "";
    if (!sourceDir) throw new HttpError(400, "source_dir 不能为空");
    let installed;
    try {
      installed = await runtime.modelPackages.installFromDirectory(
        modelKind,
        sourceDir,
        {
          ...(typeof body.expected_sha256 === "string" &&
          body.expected_sha256.trim()
            ? { expectedSha256: body.expected_sha256.trim() }
            : {}),
          force: body.force === true,
        },
      );
    } catch (error) {
      throw new HttpError(400, errorMessage(error));
    }

    const configPath = runtime.modelPackages.configPath(modelKind);
    if (configPath) {
      try {
        await activateConfigPath(runtime, modelKind, configPath, installed.path);
      } catch (error) {
        throw new HttpError(
          500,
          `模型已复制，但激活失败：${errorMessage(error)}`,
        );
      }
    }
    return {
      ...installed,
      activated: Boolean(configPath),
      config_path: configPath,
      snapshot: await runtime.modelPackages.snapshot(),
    };
  });

  app.delete("/models/:kind", async (request) => {
    const kind = parseKind(request.params);
    if (!MANAGED_KINDS.has(kind as ManagedModelKind)) {
      throw new HttpError(400, "该模型类型不支持删除受管包");
    }
    const modelKind = kind as ManagedModelKind;
    const configPath = runtime.modelPackages.configPath(modelKind);
    let removed;
    try {
      removed = runtime.modelPackages.remove(modelKind);
    } catch (error) {
      throw new HttpError(400, errorMessage(error));
    }
    if (configPath) {
      try {
        await resetConfigPath(runtime, configPath);
      } catch (error) {
        throw new HttpError(
          500,
          `模型已删除，但配置清理失败：${errorMessage(error)}`,
        );
      }
    }
    return {
      ...removed,
      config_reset: Boolean(configPath),
      snapshot: await runtime.modelPackages.snapshot(),
    };
  });
}

function parseKind(params: unknown): ModelPackageKind {
  return String(
    (params as { kind?: unknown } | null)?.kind ?? "",
  ) as ModelPackageKind;
}

async function activateConfigPath(
  runtime: Runtime,
  kind: ManagedModelKind,
  configPath: string,
  modelPath: string,
): Promise<void> {
  let previous: Record<string, unknown>;
  try {
    previous = applyConfigPatch(
      {
        [configPath]: modelPath,
        ...(kind === "embedding"
          ? { "features.memory": true }
          : kind === "asr"
            ? { "features.voice": true }
            : { "features.tts": true }),
      },
      [],
    );
  } catch (error) {
    throw new Error(errorMessage(error));
  }
  try {
    await runtime.reload(loadSettings());
  } catch (error) {
    restoreOverrides(previous);
    throw error;
  }
}

async function resetConfigPath(
  runtime: Runtime,
  configPath: string,
): Promise<void> {
  let previous: Record<string, unknown>;
  try {
    previous = applyConfigPatch({}, [configPath]);
  } catch (error) {
    throw new Error(errorMessage(error));
  }
  try {
    await runtime.reload(loadSettings());
  } catch (error) {
    restoreOverrides(previous);
    throw error;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
