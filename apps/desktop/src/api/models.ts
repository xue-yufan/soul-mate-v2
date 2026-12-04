import { http } from "./http";
import type {
  ManagedModelKind,
  ModelInstallResult,
  ModelManagerSnapshot,
  ModelPackageKind,
  ModelValidationResult,
} from "@/types/models";

export const modelApi = {
  status(): Promise<ModelManagerSnapshot> {
    return http.get<ModelManagerSnapshot>("/models");
  },

  validate(
    kind: ModelPackageKind,
    directory?: string,
    expectedSha256?: string,
  ): Promise<ModelValidationResult> {
    return http.post<ModelValidationResult>(`/models/${kind}/validate`, {
      ...(directory ? { directory } : {}),
      ...(expectedSha256 ? { expected_sha256: expectedSha256 } : {}),
    });
  },

  install(
    kind: ManagedModelKind,
    sourceDir: string,
    options: { expectedSha256?: string; force?: boolean } = {},
  ): Promise<ModelInstallResult> {
    return http.post<ModelInstallResult>(`/models/${kind}/install`, {
      source_dir: sourceDir,
      ...(options.expectedSha256 ? { expected_sha256: options.expectedSha256 } : {}),
      force: options.force === true,
    });
  },

  remove(kind: ManagedModelKind): Promise<{ removed: boolean; path: string }> {
    return http.delete<{ removed: boolean; path: string }>(`/models/${kind}`);
  },
};
