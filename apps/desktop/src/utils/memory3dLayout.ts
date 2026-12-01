import type { MemoryGraphCluster, MemoryGraphNode } from "@/types/knowledge";

export interface Memory3DLayoutNode {
  id: string;
  x: number;
  y: number;
  z: number;
}

export interface Memory3DLayoutOptions {
  width?: number;
  height?: number;
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

export function buildMemory3DLayout(
  nodes: readonly MemoryGraphNode[],
  clusters: readonly MemoryGraphCluster[],
  options: Memory3DLayoutOptions = {},
): {
  positions: Map<string, Memory3DLayoutNode>;
  clusterCenters: Map<string, { x: number; y: number }>;
} {
  const clusterIds = [
    ...new Set([...clusters.map((cluster) => cluster.id), ...nodes.map((node) => node.cluster_id)]),
  ].sort();
  const clusterCounts = new Map<string, number>();
  for (const node of nodes) {
    clusterCounts.set(node.cluster_id, (clusterCounts.get(node.cluster_id) ?? 0) + 1);
  }
  const clusterExtents = new Map<string, number>();
  let largestClusterExtent = 0;
  for (const id of clusterIds) {
    const count = clusterCounts.get(id) ?? 1;
    const extent = Math.min(20, 3.5 + Math.sqrt(count) * 1.1);
    clusterExtents.set(id, extent);
    largestClusterExtent = Math.max(largestClusterExtent, extent);
  }

  const clusterCenters = new Map<string, { x: number; y: number }>();
  // 默认镜头下要留出左右 HUD。节点越多，轨道随之扩张，避免主题星团相互穿插。
  const orbit = Math.max(
    18,
    Math.min(42, 14 + clusterIds.length * 0.85 + Math.min(8, largestClusterExtent * 0.35)),
  );
  const aspect =
    options.width && options.height && options.height > 0
      ? Math.max(1.2, Math.min(2.2, options.width / options.height))
      : 1.6;
  const horizontalScale = Math.max(0.9, Math.min(1.25, aspect / 1.6));
  for (const [index, id] of clusterIds.entries()) {
    const angle = index * GOLDEN_ANGLE;
    clusterCenters.set(id, {
      x: Math.cos(angle) * orbit * horizontalScale,
      y: (Math.sin(angle) * orbit * 0.68) / horizontalScale,
    });
  }

  let minTime = Number.POSITIVE_INFINITY;
  let maxTime = Number.NEGATIVE_INFINITY;
  for (const node of nodes) {
    const time = Date.parse(node.created_at);
    if (!Number.isFinite(time)) continue;
    minTime = Math.min(minTime, time);
    maxTime = Math.max(maxTime, time);
  }
  if (!Number.isFinite(minTime) || !Number.isFinite(maxTime)) {
    minTime = 0;
    maxTime = 1;
  }
  const timeSpan = Math.max(1, maxTime - minTime);
  const clusterSeen = new Map<string, number>();
  const positions = new Map<string, Memory3DLayoutNode>();
  for (const node of nodes) {
    const center = clusterCenters.get(node.cluster_id) ?? { x: 0, y: 0 };
    const index = clusterSeen.get(node.cluster_id) ?? 0;
    clusterSeen.set(node.cluster_id, index + 1);
    const count = clusterCounts.get(node.cluster_id) ?? 1;
    const localAngle = index * GOLDEN_ANGLE;
    // 用 sqrt 填充圆盘，而不是把所有节点放在同一个拥挤的圆环上。
    const localRadius =
      (clusterExtents.get(node.cluster_id) ?? 1) * Math.sqrt((index + 0.5) / count);
    const time = Date.parse(node.created_at);
    positions.set(node.id, {
      id: node.id,
      x: center.x + Math.cos(localAngle) * localRadius,
      y: center.y + Math.sin(localAngle) * localRadius,
      z: Number.isFinite(time) ? ((time - minTime) / timeSpan - 0.5) * 54 : 0,
    });
  }
  return { positions, clusterCenters };
}
