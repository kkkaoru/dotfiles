/** Runs with bun. Unit tests for deterministic scoring and latency statistics. */

import { describe, expect, it } from "vitest";
import { delta, scoreAnswer, stats, summarize, type RunSample } from "./score.ts";

describe("scoreAnswer", () => {
  it("passes every check for a conforming answer", () => {
    const result = scoreAnswer("git status", [
      { id: "git", kind: "contains", value: "git" },
      { id: "line", kind: "maxLines", value: 1 },
    ]);
    expect(result.score).toBe(1);
    expect(result.passed).toBe(2);
    expect(result.total).toBe(2);
    expect(result.outcomes.map((outcome) => outcome.id)).toStrictEqual(["git", "line"]);
  });

  it("weights checks and reports partial scores", () => {
    const result = scoreAnswer("git status", [
      { id: "heavy", kind: "contains", value: "nope", weight: 3 },
      { id: "light", kind: "contains", value: "git", weight: 1 },
    ]);
    expect(result.score).toBe(0.25);
    expect(result.passed).toBe(1);
  });

  it("names unnamed checks by kind and index", () => {
    const result = scoreAnswer("x", [
      { kind: "contains", value: "x" },
      { kind: "contains", value: "y" },
    ]);
    expect(result.outcomes.map((outcome) => outcome.id)).toStrictEqual([
      "contains-0",
      "contains-1",
    ]);
  });

  it("returns zero when there are no checks", () => {
    expect(scoreAnswer("x", []).score).toBe(0);
  });

  it("supports the negative and shape checks", () => {
    const result = scoreAnswer('Sure!\n```json\n{"ok":true}\n```', [
      { kind: "notContains", value: "```" },
      { kind: "notMatches", pattern: "^sure", flags: "iu" },
      { kind: "jsonEquals", value: { ok: true } },
      { kind: "maxChars", value: 10 },
    ]);
    expect(result.outcomes.map((outcome) => outcome.passed)).toStrictEqual([
      false,
      false,
      true,
      false,
    ]);
  });

  it("compares exact trimmed answers", () => {
    expect(scoreAnswer("  ok \n", [{ kind: "exact", value: "ok" }]).score).toBe(1);
    expect(scoreAnswer("ok!", [{ kind: "exact", value: "ok" }]).score).toBe(0);
  });

  it("counts lines after trimming blank edges", () => {
    expect(scoreAnswer("\n\na\nb\n\n", [{ kind: "maxLines", value: 2 }]).score).toBe(1);
    expect(scoreAnswer("", [{ kind: "maxLines", value: 0 }]).score).toBe(1);
  });
});

function json(answer: string, value: unknown): boolean {
  return scoreAnswer(answer, [{ kind: "jsonEquals", value }]).score === 1;
}

describe("jsonEquals", () => {
  it("accepts bare JSON and JSON inside prose or fences", () => {
    expect(json('{"value":1}', { value: 1 })).toBe(true);
    expect(json('Here you go:\n```json\n{"value":1}\n```', { value: 1 })).toBe(true);
    expect(json("[1, 2]", [1, 2])).toBe(true);
    expect(json("answer: [1, 2] done", [1, 2])).toBe(true);
  });

  it("rejects mismatched or unparsable answers", () => {
    expect(json('{"value":2}', { value: 1 })).toBe(false);
    expect(json('{"value":1,"extra":2}', { value: 1 })).toBe(false);
    expect(json("[1]", [1, 2])).toBe(false);
    expect(json("no json here", { value: 1 })).toBe(false);
    expect(json("]", [])).toBe(false);
  });

  it("compares null values", () => {
    expect(json("null", null)).toBe(true);
    expect(json("null", 0)).toBe(false);
  });
});

describe("stats", () => {
  it("returns zeros for an empty sample", () => {
    expect(stats([])).toStrictEqual({ count: 0, mean: 0, median: 0, p95: 0, min: 0, max: 0 });
  });

  it("averages the two middle values for an even count", () => {
    const result = stats([4, 1, 3, 2]);
    expect(result).toStrictEqual({ count: 4, mean: 2.5, median: 2.5, p95: 4, min: 1, max: 4 });
  });

  it("takes the middle value for an odd count", () => {
    expect(stats([10])).toStrictEqual({
      count: 1,
      mean: 10,
      median: 10,
      p95: 10,
      min: 10,
      max: 10,
    });
  });
});

function sample(quality: number, latencyMs: number, allPassed = true): RunSample {
  return { quality, latencyMs, allPassed, answerChars: 10 };
}

describe("summarize", () => {
  it("summarizes quality, latency, size, and pass rate", () => {
    const result = summarize([sample(1, 100), sample(0.5, 300, false)]);
    expect(result.runs).toBe(2);
    expect(result.quality.mean).toBe(0.75);
    expect(result.latencyMs.median).toBe(200);
    expect(result.answerChars.median).toBe(10);
    expect(result.passRate).toBe(0.5);
  });

  it("returns zeros for no samples", () => {
    expect(summarize([]).passRate).toBe(0);
    expect(summarize([]).quality.count).toBe(0);
  });
});

describe("delta", () => {
  it("subtracts the off summary from the on summary", () => {
    const on = summarize([sample(1, 100), sample(1, 100)]);
    const off = summarize([sample(0.5, 200), sample(0.5, 200, false)]);
    expect(delta(on, off)).toStrictEqual({
      qualityMean: 0.5,
      qualityMedian: 0.5,
      latencyMedianMs: -100,
      passRate: 0.5,
    });
  });
});
