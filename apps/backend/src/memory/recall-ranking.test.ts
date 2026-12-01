import { describe, expect, it } from "vitest";
import {
  calibrateMemoryRecallWeight,
  combineRecallScores,
  selectDiverseCandidates,
  type RecallCandidateInput,
} from "./recall-ranking.js";

describe("recall ranking", () => {
  it("calibrates confidence without letting importance dominate recall", () => {
    expect(calibrateMemoryRecallWeight(0.9, 0.95, 1)).toBeGreaterThan(
      calibrateMemoryRecallWeight(0.9, 0.35, 1),
    );
    expect(calibrateMemoryRecallWeight(1, 1, 1)).toBeLessThanOrEqual(1);
    expect(calibrateMemoryRecallWeight(0.7, 0.7, 0.7, true)).toBeGreaterThan(
      calibrateMemoryRecallWeight(0.7, 0.7, 0.7),
    );
  });

  it("explains why a memory was selected", () => {
    const [item] = combineRecallScores(
      [candidate("memory-1", "topic-a", 0.8)],
      new Map([["memory-1", 0.72]]),
    );
    expect(item?.reasons).toEqual(
      expect.arrayContaining([
        expect.stringContaining("词项匹配"),
        expect.stringContaining("语义相关"),
        expect.stringContaining("置信度"),
      ]),
    );
  });

  it("keeps the strongest items while reserving room for other topics", () => {
    const items = combineRecallScores(
      [
        candidate("a-1", "topic-a", 0.95),
        candidate("a-2", "topic-a", 0.9),
        candidate("a-3", "topic-a", 0.85),
        candidate("a-4", "topic-a", 0.8),
        candidate("b-1", "topic-b", 0.55),
        candidate("c-1", "topic-c", 0.5),
      ],
      null,
    );
    const selected = selectDiverseCandidates(items, {
      limit: 4,
      maxPerCluster: 2,
    });
    expect(selected.map((item) => item.id)).toEqual([
      "a-1",
      "a-2",
      "b-1",
      "c-1",
    ]);
  });
});

function candidate(
  id: string,
  clusterKey: string,
  lexical: number,
): RecallCandidateInput {
  return {
    id,
    content: id,
    text: id,
    type: "preference",
    subject: clusterKey,
    clusterKey,
    lexical,
    importance: 0.8,
    confidence: 0.9,
  };
}
