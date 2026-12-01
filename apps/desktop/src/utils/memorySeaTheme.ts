/**
 * 意识海的类型色板。
 *
 * 3D 场景、HUD 筛选项和详情徽标共用这一份，避免同一种记忆在星图里是青色、
 * 在筛选器里又变成紫色。颜色都按"深空底 + 加法发光"校过，比原来的低饱和
 * 灰蓝更亮，但仍在同一个冷色系里。
 */
export interface MemoryTypeMeta {
  value: string;
  label: string;
  /** 主色，用于星点、筛选点、徽标文字 */
  color: string;
  /** 半透明底，用于胶囊和卡片 */
  tint: string;
}

export const MEMORY_TYPE_META: readonly MemoryTypeMeta[] = [
  {
    value: "preference",
    label: "偏好",
    color: "#8fd3ff",
    tint: "rgba(143, 211, 255, 0.12)",
  },
  {
    value: "goal",
    label: "目标",
    color: "#ffd18a",
    tint: "rgba(255, 209, 138, 0.12)",
  },
  {
    value: "fact",
    label: "事实",
    color: "#9fffd0",
    tint: "rgba(159, 255, 208, 0.11)",
  },
  {
    value: "event",
    label: "事件",
    color: "#ffb28a",
    tint: "rgba(255, 178, 138, 0.12)",
  },
  {
    value: "state",
    label: "状态",
    color: "#c9b6ff",
    tint: "rgba(201, 182, 255, 0.12)",
  },
];

const FALLBACK: MemoryTypeMeta = {
  value: "fact",
  label: "记忆",
  color: "#a9c7e8",
  tint: "rgba(169, 199, 232, 0.12)",
};

export function memoryTypeMeta(type: string): MemoryTypeMeta {
  return (
    MEMORY_TYPE_META.find((item) => item.value === type) ?? {
      ...FALLBACK,
      value: type,
    }
  );
}

export function memoryTypeColor(type: string): string {
  return memoryTypeMeta(type).color;
}

export function memoryTypeLabel(type: string): string {
  return memoryTypeMeta(type).label;
}
