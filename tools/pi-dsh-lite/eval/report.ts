/** Runs with bun. Assembles the machine-readable A/B report and its markdown summary. */

import type { Mode } from "./plan.ts";
import { delta, summarize, type Delta, type ModeSummary, type RunSample } from "./score.ts";

export interface RunRecord extends RunSample {
  caseId: string;
  mode: Mode;
  repetition: number;
  failed: string[];
}

export interface ReportMeta {
  model: string;
  repetitions: number;
  generatedAt: string;
}

export interface CaseReport {
  id: string;
  on: ModeSummary;
  off: ModeSummary;
  delta: Delta;
  failedOn: string[];
  failedOff: string[];
}

export interface Totals {
  on: ModeSummary;
  off: ModeSummary;
  delta: Delta;
}

export interface Report {
  meta: ReportMeta;
  cases: CaseReport[];
  totals: Totals;
}

function samplesFor(runs: readonly RunRecord[], caseId: string, mode: Mode): RunRecord[] {
  return runs.filter((run) => run.caseId === caseId && run.mode === mode);
}

function failedIds(runs: readonly RunRecord[]): string[] {
  const ids = new Set<string>();
  for (const run of runs) {
    for (const id of run.failed) {
      ids.add(id);
    }
  }
  return [...ids].toSorted();
}

function pair(on: ModeSummary, off: ModeSummary): Delta {
  return delta(on, off);
}

export function buildReport(runs: readonly RunRecord[], meta: ReportMeta): Report {
  const caseIds: string[] = [];
  for (const run of runs) {
    if (!caseIds.includes(run.caseId)) {
      caseIds.push(run.caseId);
    }
  }
  const cases = caseIds.map((id) => {
    const onRuns = samplesFor(runs, id, "on");
    const offRuns = samplesFor(runs, id, "off");
    const on = summarize(onRuns);
    const off = summarize(offRuns);
    return {
      id,
      on,
      off,
      delta: pair(on, off),
      failedOn: failedIds(onRuns),
      failedOff: failedIds(offRuns),
    };
  });
  const on = summarize(runs.filter((run) => run.mode === "on"));
  const off = summarize(runs.filter((run) => run.mode === "off"));
  return { meta, cases, totals: { on, off, delta: pair(on, off) } };
}

function fixed(value: number, digits = 2): string {
  return value.toFixed(digits);
}

function signed(value: number, digits = 2): string {
  return `${value >= 0 ? "+" : ""}${value.toFixed(digits)}`;
}

export function formatMarkdown(report: Report): string {
  const lines = [
    `# pi-dsh-lite A/B (${report.meta.model})`,
    "",
    `Runs per case per mode: ${report.meta.repetitions} · generated ${report.meta.generatedAt}`,
    "",
    "| case | quality on | quality off | Δquality | pass on | pass off | median ms on | median ms off | Δms |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const entry of report.cases) {
    const cells = [
      entry.id,
      fixed(entry.on.quality.mean),
      fixed(entry.off.quality.mean),
      signed(entry.delta.qualityMean),
      fixed(entry.on.passRate),
      fixed(entry.off.passRate),
      fixed(entry.on.latencyMs.median, 0),
      fixed(entry.off.latencyMs.median, 0),
      signed(entry.delta.latencyMedianMs, 0),
    ];
    lines.push(`| ${cells.join(" | ")} |`);
  }
  const { totals } = report;
  lines.push(
    "",
    `Total quality: on ${fixed(totals.on.quality.mean)} vs off ${fixed(totals.off.quality.mean)} (Δ ${signed(totals.delta.qualityMean)})`,
    `Total pass rate: on ${fixed(totals.on.passRate)} vs off ${fixed(totals.off.passRate)}`,
    `Total median latency: on ${fixed(totals.on.latencyMs.median, 0)} ms vs off ${fixed(totals.off.latencyMs.median, 0)} ms (Δ ${signed(totals.delta.latencyMedianMs, 0)} ms)`,
    `Total p95 latency: on ${fixed(totals.on.latencyMs.p95, 0)} ms vs off ${fixed(totals.off.latencyMs.p95, 0)} ms`,
    `Latency range: on ${fixed(totals.on.latencyMs.min, 0)}-${fixed(totals.on.latencyMs.max, 0)} ms vs off ${fixed(totals.off.latencyMs.min, 0)}-${fixed(totals.off.latencyMs.max, 0)} ms`,
    `Median answer size: on ${fixed(totals.on.answerChars.median, 0)} chars vs off ${fixed(totals.off.answerChars.median, 0)} chars`,
  );
  const failed = report.cases.filter(
    (entry) => entry.failedOn.length > 0 || entry.failedOff.length > 0,
  );
  if (failed.length > 0) {
    lines.push("", "Failed checks:");
    for (const entry of failed) {
      lines.push(
        `- ${entry.id}: on [${entry.failedOn.join(", ")}] off [${entry.failedOff.join(", ")}]`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}
