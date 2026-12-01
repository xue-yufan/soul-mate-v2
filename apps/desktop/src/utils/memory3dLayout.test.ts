import { describe, expect, it } from "vitest";
import { buildMemory3DLayout } from "./memory3dLayout";
import type { MemoryGraphNode } from "@/types/knowledge";

describe("memory3DLayout", () => {
  it("lays out five hundred memories with deterministic finite positions", () => {
    const nodes = Array.from({ length: 500 }, (_, index) => node(index, `topic-${index % 20}`));
    const clusters = Array.from({ length: 20 }, (_, index) => ({
      id: `fact:topic-${index}`,
      type: "fact",
      label: `主题 ${index}`,
      count: 25,
    }));
    const first = buildMemory3DLayout(nodes, clusters);
    const second = buildMemory3DLayout(nodes, clusters);
    expect(first.positions.size).toBe(500);
    expect(
      [...first.positions.values()].every((item) =>
        [item.x, item.y, item.z].every(Number.isFinite),
      ),
    ).toBe(true);
    expect(first.positions.get("memory-0")).toEqual(second.positions.get("memory-0"));
  });

  it("spreads nodes through each cluster instead of stacking them on one ring", () => {
    const nodes = Array.from({ length: 50 }, (_, index) => node(index, "topic-0"));
    const clusters = [{ id: "fact:topic-0", type: "fact", label: "主题", count: 50 }];
    const layout = buildMemory3DLayout(nodes, clusters);
    const center = layout.clusterCenters.get("fact:topic-0");
    expect(center).toBeDefined();

    const distances = nodes.map((item) => {
      const position = layout.positions.get(item.id)!;
      return Math.hypot(position.x - center!.x, position.y - center!.y);
    });
    expect(new Set(distances.map((distance) => distance.toFixed(3))).size).toBeGreaterThan(20);
    expect(Math.max(...distances)).toBeLessThanOrEqual(11.3);
  });

  it("uses viewport aspect ratio without producing invalid cluster centers", () => {
    const nodes = [node(0, "topic-0")];
    const clusters = [{ id: "fact:topic-0", type: "fact", label: "主题", count: 1 }];
    const center = buildMemory3DLayout(nodes, clusters, {
      width: 1920,
      height: 1080,
    }).clusterCenters.get("fact:topic-0");
    expect(center).toBeDefined();
    expect(Number.isFinite(center!.x)).toBe(true);
    expect(Number.isFinite(center!.y)).toBe(true);
  });
});

function node(index: number, clusterId: string): MemoryGraphNode {
  return {
    id: `memory-${index}`,
    type: "fact",
    subject: clusterId,
    content: `记忆 ${index}`,
    evidence: `证据 ${index}`,
    importance: 0.5,
    confidence: 0.8,
    source: "conversation",
    source_user_message_id: null,
    source_assistant_message_id: null,
    status: "active",
    superseded_by: null,
    pinned: false,
    pinned_at: null,
    last_confirmed_at: new Date(1_700_000_000_000 + index * 60_000).toISOString(),
    created_at: new Date(1_700_000_000_000 + index * 60_000).toISOString(),
    updated_at: new Date(1_700_000_000_000 + index * 60_000).toISOString(),
    cluster_id: `fact:${clusterId}`,
  };
}
