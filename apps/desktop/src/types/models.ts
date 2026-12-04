export type ModelPackageKind = "embedding" | "asr" | "tts" | "vision";
export type ManagedModelKind = Exclude<ModelPackageKind, "vision">;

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
  module_state: string;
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

export interface ModelManagerSnapshot {
  model_root: string;
  hardware: ModelHardwareProfile;
  items: ModelPackageStatus[];
}

export interface ModelValidationResult {
  valid: boolean;
  missing: string[];
  files: Record<string, string>;
  package_sha256: string | null;
  expected_sha256: string | null;
  checksum_match: boolean | null;
}

export interface ModelInstallResult {
  path: string;
  activated: boolean;
  config_path: string | null;
  snapshot: ModelManagerSnapshot;
  validation: ModelValidationResult;
}
