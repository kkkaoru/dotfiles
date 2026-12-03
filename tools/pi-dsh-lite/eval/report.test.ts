/** Runs with bun. Tests for the A/B report assembly and its markdown summary. */

import { describe, expect, it } from "vitest";
import { buildReport, formatMarkdown, type RunRecord, type ReportMeta } from "./report.ts";

const META: ReportMeta = {
  model: "test/model",
  repetitions: 1,
  generatedAt: "2026-01-01T00:00:00Z",
};

function run(
  caseId: string,
  mode: "on" | "off",
  quality: number,
  latencyMs: number,
  failed: string[] = [],
): RunRecord {
  return {
    caseId,
    mode,
    repetition: 0,
    quality,
    latencyMs,
    allPassed: failed.length === 0,
    answerChars: 20,
    failed,
  };
}

describe("buildReport", () => {
  it("pairs on and off runs per case in first-seen order", () => {
    const report = buildReport(
      [
        run("b", "on", 1, 100),
        run("b", "off", 0.5, 200),
        run("a", "on", 1, 100),
        run("a", "off", 1, 100),
      ],
      META,
    );
    expect(report.cases.map((entry) => entry.id)).toStrictEqual(["b", "a"]);
    expect(report.cases[0]?.delta.qualityMean).toBe(0.5);
    expect(report.cases[1]?.delta.qualityMean).toBe(0);
  });

  it("collects sorted unique failed check ids per mode", () => {
    const report = buildReport(
      [run("a", "on", 0, 100, ["z", "a"]), run("a", "on", 0, 100, ["a"]), run("a", "off", 1, 100)],
      META,
    );
    expect(report.cases[0]?.failedOn).toStrictEqual(["a", "z"]);
    expect(report.cases[0]?.failedOff).toStrictEqual([]);
  });

  it("aggregates totals across cases", () => {
    const report = buildReport(
      [
        run("a", "on", 1, 100),
        run("b", "on", 0, 300),
        run("a", "off", 0, 200),
        run("b", "off", 0, 200),
      ],
      META,
    );
    expect(report.totals.on.quality.mean).toBe(0.5);
    expect(report.totals.off.quality.mean).toBe(0);
    expect(report.totals.delta.qualityMean).toBe(0.5);
    expect(report.totals.delta.latencyMedianMs).toBe(0);
    expect(report.meta).toStrictEqual(META);
  });

  it("handles a missing mode", () => {
    const report = buildReport([run("a", "on", 1, 100)], META);
    expect(report.cases[0]?.off.runs).toBe(0);
    expect(report.cases[0]?.delta.qualityMean).toBe(1);
  });
});

describe("formatMarkdown", () => {
  it("renders a table row per case and the totals", () => {
    const report = buildReport([run("a", "on", 1, 100), run("a", "off", 0.5, 250, ["line"])], META);
    const text = formatMarkdown(report);
    expect(text).toContain("| case |");
    expect(text).toContain("| a | 1.00 | 0.50 | +0.50 |");
    expect(text).toContain("| a | 1.00 | 0.50 | +0.50 | 1.00 | 0.00 | 100 | 250 | -150 |");
    expect(text).toContain("Total quality: on 1.00 vs off 0.50 (Δ +0.50)");
    expect(text).toContain("Failed checks:");
    expect(text).toContain("- a: on [] off [line]");
  });

  it("omits the failure section when nothing failed", () => {
    const text = formatMarkdown(buildReport([run("a", "on", 1, 1), run("a", "off", 1, 1)], META));
    expect(text).not.toContain("Failed checks:");
  });
});
