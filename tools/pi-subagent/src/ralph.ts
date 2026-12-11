// This TypeScript file is executed with Bun.
import type { SubagentRunner } from "./runner.ts";

export const DEFAULT_RALPH_MAX_ROUNDS = 20;
export const CEILING_RALPH_MAX_ROUNDS = 256;
export const DEFAULT_MAX_HANDOFF_CHARS = 16_384;

export type RalphRoundStatus = "continue" | "complete" | "blocked";

export interface RalphRoundReport {
  readonly status: RalphRoundStatus;
  readonly summary: string;
  readonly evidence: readonly string[];
  readonly nextSteps: readonly string[];
  readonly blocker: string;
}

export type RalphRunResult =
  | {
      readonly status: "complete" | "blocked" | "budget-limited";
      readonly roundsStarted: number;
      readonly report: RalphRoundReport;
    }
  | {
      readonly status: "round-failed";
      readonly roundsStarted: number;
      readonly error: string;
      readonly lastReport?: RalphRoundReport | undefined;
    };

export interface RunRalphInput {
  readonly objective: string;
  readonly baseCwd: string;
  readonly cwd?: string | undefined;
  readonly maxRounds?: number | undefined;
  readonly maxHandoffChars?: number | undefined;
  readonly model?: string | undefined;
  readonly thinking?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly onRound?:
    | ((round: number, maxRounds: number, report?: RalphRoundReport) => void)
    | undefined;
  readonly runner: SubagentRunner;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNormalizedText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value === value.trim();
}

function isNormalizedList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => isNormalizedText(item));
}

function validateStatusInvariants(report: RalphRoundReport): void {
  if (report.status === "continue") {
    if (report.nextSteps.length === 0 || report.blocker !== "") {
      throw new Error("A continuing Ralph report needs nextSteps and an empty blocker.");
    }
    return;
  }
  if (report.status === "complete") {
    if (report.evidence.length === 0 || report.nextSteps.length > 0 || report.blocker !== "") {
      throw new Error(
        "A complete Ralph report needs evidence, no nextSteps, and an empty blocker.",
      );
    }
    return;
  }
  if (!isNormalizedText(report.blocker)) {
    throw new Error("A blocked Ralph report needs a concrete non-empty blocker.");
  }
}

function parseRoundStatus(value: unknown): RalphRoundStatus {
  if (value === "continue" || value === "complete" || value === "blocked") {
    return value;
  }
  throw new Error("Ralph round report status must be continue, complete, or blocked.");
}

export function validateRalphReport(
  raw: unknown,
  maxHandoffChars = DEFAULT_MAX_HANDOFF_CHARS,
): RalphRoundReport {
  if (!isRecord(raw)) {
    throw new Error("Ralph child returned no structured JSON report.");
  }
  const { status: rawStatus, summary, evidence, nextSteps, blocker } = raw;
  const status = parseRoundStatus(rawStatus);
  if (!isNormalizedText(summary)) {
    throw new Error("Ralph round report summary must be non-empty and trimmed.");
  }
  if (!isNormalizedList(evidence) || !isNormalizedList(nextSteps)) {
    throw new Error(
      "Ralph round report evidence and nextSteps must contain non-empty trimmed strings.",
    );
  }
  if (typeof blocker !== "string" || blocker !== blocker.trim()) {
    throw new Error("Ralph round report blocker must be a trimmed string.");
  }
  const report: RalphRoundReport = { status, summary, evidence, nextSteps, blocker };
  validateStatusInvariants(report);
  const serialized = JSON.stringify(report);
  if (serialized.length > maxHandoffChars) {
    throw new Error(
      `Ralph round report exceeds maxHandoffChars (${serialized.length} > ${maxHandoffChars}).`,
    );
  }
  return report;
}

export function extractJsonObject(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    throw new Error("Ralph child produced empty output.");
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    // Fall through to fenced or embedded JSON extraction.
  }
  const fencedMatches = [...trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/giu)];
  const lastFenced = fencedMatches.at(-1)?.[1]?.trim();
  if (lastFenced !== undefined && lastFenced.length > 0) {
    return JSON.parse(lastFenced);
  }
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
  }
  throw new Error("Ralph child output did not contain a valid JSON object.");
}

export function buildRalphRoundPrompt(
  objective: string,
  round: number,
  maxRounds: number,
  previous?: RalphRoundReport,
): string {
  const prior =
    previous === undefined ? "(none - this is the first round)" : JSON.stringify(previous);
  return [
    "You are one fresh worker in a foreground Ralph loop. You receive no parent conversation and no prior child session. Do not call ralph or subagent.",
    `Immutable objective:\n${objective}`,
    `Ralph round: ${round} of ${maxRounds}.`,
    "The shared workspace and its current working tree are the long-term memory and source of truth. Inspect them before acting, preserve existing work, perform concrete in-scope work, and verify what you change. Treat the previous report only as a bounded handoff; confirm it against the workspace.",
    `Previous structured handoff:\n${prior}`,
    'Respond with ONLY a single JSON object matching this exact schema: {"status":"continue"|"complete"|"blocked","summary":"...","evidence":["..."],"nextSteps":["..."],"blocker":""}. Use status "continue" with non-empty nextSteps and empty blocker while work remains; "complete" only with non-empty evidence, empty nextSteps, and empty blocker; "blocked" only when human input or external state is required with non-empty blocker.',
  ].join("\n\n");
}

function clampRounds(maxRounds: number | undefined): number {
  const value = maxRounds ?? DEFAULT_RALPH_MAX_ROUNDS;
  return Math.min(CEILING_RALPH_MAX_ROUNDS, Math.max(1, Math.floor(value)));
}

function describeChildFailure(
  child: {
    readonly aborted: boolean;
    readonly timedOut: boolean;
    readonly exitCode: number | null;
    readonly stderr: string;
  },
  round: number,
): string | undefined {
  let reason: string | undefined = undefined;
  if (child.aborted) {
    reason = "aborted";
  } else if (child.timedOut) {
    reason = "timed out";
  } else if (child.exitCode !== 0) {
    reason = `exited with code ${child.exitCode ?? "unknown"}`;
  }
  if (reason === undefined) {
    return undefined;
  }
  const detail = child.stderr.length > 0 ? `: ${child.stderr}` : "";
  return `Ralph round ${round} ${reason}${detail}`;
}

function tryParseReport(
  output: string,
  maxHandoffChars: number,
):
  | { readonly ok: true; readonly report: RalphRoundReport }
  | { readonly ok: false; readonly error: string } {
  try {
    return { ok: true, report: validateRalphReport(extractJsonObject(output), maxHandoffChars) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

async function runSingleRound(
  input: RunRalphInput,
  round: number,
  maxRounds: number,
  maxHandoffChars: number,
  previous?: RalphRoundReport,
): Promise<RalphRunResult> {
  input.onRound?.(round, maxRounds);
  const prompt = buildRalphRoundPrompt(input.objective, round, maxRounds, previous);
  const child = await input.runner.run({
    prompt,
    baseCwd: input.baseCwd,
    cwd: input.cwd,
    model: input.model,
    thinking: input.thinking,
    timeoutMs: input.timeoutMs,
    signal: input.signal,
  });
  const failure = describeChildFailure(child, round);
  if (failure !== undefined) {
    return { status: "round-failed", roundsStarted: round, error: failure, lastReport: previous };
  }
  const parsed = tryParseReport(child.output, maxHandoffChars);
  if (!parsed.ok) {
    return {
      status: "round-failed",
      roundsStarted: round,
      error: parsed.error,
      lastReport: previous,
    };
  }
  const { report } = parsed;
  input.onRound?.(round, maxRounds, report);
  if (report.status === "complete" || report.status === "blocked") {
    return { status: report.status, roundsStarted: round, report };
  }
  if (round >= maxRounds) {
    return { status: "budget-limited", roundsStarted: round, report };
  }
  return runSingleRound(input, round + 1, maxRounds, maxHandoffChars, report);
}

export async function runRalphLoop(input: RunRalphInput): Promise<RalphRunResult> {
  const objective = input.objective.trim();
  if (objective.length === 0) {
    throw new Error("Ralph objective must be a non-empty string.");
  }
  const maxRounds = clampRounds(input.maxRounds);
  const maxHandoffChars = Math.max(
    256,
    Math.floor(input.maxHandoffChars ?? DEFAULT_MAX_HANDOFF_CHARS),
  );
  return runSingleRound({ ...input, objective }, 1, maxRounds, maxHandoffChars);
}
