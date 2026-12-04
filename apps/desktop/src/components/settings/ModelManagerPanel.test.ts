import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { modelApi } from "@/api/models";
import type { ModelManagerSnapshot, ModelPackageStatus } from "@/types/models";
import ModelManagerPanel from "./ModelManagerPanel.vue";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ModelManagerPanel", () => {
  it("shows four model categories and validates an installed model", async () => {
    vi.spyOn(modelApi, "status").mockResolvedValue(snapshot());
    vi.spyOn(modelApi, "validate").mockResolvedValue({
      valid: true,
      missing: [],
      files: { "model.safetensors": "abc" },
      package_sha256: "a".repeat(64),
      expected_sha256: null,
      checksum_match: null,
    });

    const wrapper = mount(ModelManagerPanel, {
      props: { backendReady: true },
    });
    await flushPromises();

    expect(wrapper.text()).toContain("向量嵌入");
    expect(wrapper.text()).toContain("语音识别");
    expect(wrapper.text()).toContain("语音合成");
    expect(wrapper.text()).toContain("视觉模型");
    expect(wrapper.text()).toContain("CPU · 4 线程");

    const validateButton = wrapper.findAll("button").find((button) => button.text() === "校验");
    await validateButton!.trigger("click");
    await flushPromises();

    expect(modelApi.validate).toHaveBeenCalledWith("embedding", "D:/models/embedding");
    expect(wrapper.text()).toContain("校验通过");
    expect(wrapper.text()).toContain("aaaaaaaaaaaa");
    wrapper.unmount();
  });
});

function snapshot(): ModelManagerSnapshot {
  const hardware = {
    platform: "win32",
    arch: "x64",
    cpuModel: "Test CPU",
    logicalCores: 8,
    memoryGb: 32,
  };
  const items: ModelPackageStatus[] = [
    item("embedding", "向量嵌入", {
      state: "ready",
      configured_path: "D:/models/embedding",
      managed_path: "D:/models/embedding",
      is_managed: true,
    }),
    item("asr", "语音识别", { recommended_device: "CPU · 4 线程" }),
    item("tts", "语音合成", { recommended_device: "GPU" }),
    item("vision", "视觉模型", {
      state: "external",
      recommended_device: "外部服务",
    }),
  ];
  return {
    model_root: "D:/models",
    hardware,
    items: items.map((entry) => ({ ...entry, hardware })),
  } as ModelManagerSnapshot;
}

function item(
  kind: ModelPackageStatus["kind"],
  label: string,
  overrides: Partial<ModelPackageStatus> = {},
): ModelPackageStatus {
  return {
    kind,
    label,
    state: "missing",
    module_state: "missing",
    message: "尚未配置模型目录",
    installed: false,
    valid: false,
    enabled: true,
    configured_path: null,
    managed_path: null,
    is_managed: false,
    version: null,
    size_bytes: 0,
    missing: [],
    recommended_device: "CPU",
    hardware: {
      platform: "win32",
      arch: "x64",
      cpuModel: "Test CPU",
      logicalCores: 8,
      memoryGb: 32,
    },
    can_install: kind !== "vision",
    can_remove: false,
    ...overrides,
  };
}
