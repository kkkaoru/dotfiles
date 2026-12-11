// This TypeScript file is executed with Bun.
import { isRecord } from "./settings.ts";

export interface RepeatToolReminderConfig {
  readonly thresholds?: readonly number[];
  readonly exclude?: readonly string[];
  readonly restartCountAfter?: readonly string[];
  readonly argumentsPreviewChars?: number;
}

const DEFAULT_THRESHOLDS: readonly number[] = [3, 5, 8];
const DEFAULT_EXCLUDE: readonly string[] = [
  "todo_write",
  "update_goal",
  "timeline",
  "team_task_update",
];
const DEFAULT_RESTART_AFTER: readonly string[] = [
  "tmux_check_in",
  "goal_wait",
  "loop_wakeup",
  "wait_agent",
  "job_output",
  "ask_user_question",
];
const DEFAULT_ARGUMENTS_PREVIEW_CHARS = 500;

const GENTLE_REMINDER =
  "<system-reminder>You are repeating the exact same tool call with identical arguments. Carefully analyze the previous result before calling again: if the task is not complete, try a different approach or different arguments instead of repeating the call.</system-reminder>";

function detailedReminder(toolName: string, count: number, canonicalArguments: string): string {
  return [
    "<system-reminder>Repeated tool call detected:",
    `- tool: ${toolName}`,
    `- consecutive_calls: ${String(count)}`,
    `- arguments: ${canonicalArguments}`,
    "The repeated calls are not making progress. Do not call this tool with these exact arguments again. Inspect the latest result and choose a different action, different arguments, or finish the task if enough evidence has been gathered.</system-reminder>",
  ].join("\n");
}

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sortJsonValue(item));
  }
  if (isRecord(value)) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).toSorted()) {
      sorted[key] = sortJsonValue(value[key]);
    }
    return sorted;
  }
  return value;
}

/** Deep-key-sorted canonical JSON representation of tool arguments. */
export function canonicalizeToolArguments(value: unknown): string {
  return JSON.stringify(sortJsonValue(value)) ?? "null";
}

function wildcardToRegExp(pattern: string): RegExp {
  const escaped = pattern.replaceAll(/[|\\{}()[\]^$+?.]/gu, String.raw`\$&`);
  return new RegExp(`^${escaped.replaceAll("*", ".*")}$`, "u");
}

function previewArguments(canonical: string, cap: number): string {
  if (canonical.length <= cap) {
    return canonical;
  }
  return `${canonical.slice(0, cap)}… (+${String(canonical.length - cap)} more chars)`;
}

function validateThresholds(values: readonly number[]): readonly number[] {
  if (values.length === 0) {
    throw new Error("repeat-tool-reminder: thresholds must not be empty");
  }
  for (const value of values) {
    if (!Number.isInteger(value) || value < 2) {
      throw new Error(
        `repeat-tool-reminder: invalid threshold ${String(value)} — every threshold must be an integer >= 2`,
      );
    }
  }
  if (new Set(values).size !== values.length) {
    throw new Error("repeat-tool-reminder: thresholds must not contain duplicates");
  }
  return values.toSorted((left, right) => left - right);
}

/**
 * Advisory consecutive repeat-tool-call detector ported from deepseek-harness.
 * Catches repeated identical tool calls (including succeeding reads/greps) and returns an
 * escalating reminder at configured thresholds without vetoing or rewriting the call.
 */
export class RepeatToolReminder {
  readonly #thresholds: readonly number[];
  readonly #thresholdSet: ReadonlySet<number>;
  readonly #excludePatterns: readonly RegExp[];
  readonly #restartPatterns: readonly RegExp[];
  readonly #argumentsPreviewChars: number;
  #lastKey = "";
  #count = 0;

  constructor(config: RepeatToolReminderConfig = {}) {
    this.#thresholds = validateThresholds(config.thresholds ?? DEFAULT_THRESHOLDS);
    this.#thresholdSet = new Set(this.#thresholds);
    this.#excludePatterns = (config.exclude ?? DEFAULT_EXCLUDE).map((pattern) =>
      wildcardToRegExp(pattern),
    );
    this.#restartPatterns = (config.restartCountAfter ?? DEFAULT_RESTART_AFTER).map((pattern) =>
      wildcardToRegExp(pattern),
    );
    const previewChars = config.argumentsPreviewChars ?? DEFAULT_ARGUMENTS_PREVIEW_CHARS;
    if (!Number.isInteger(previewChars) || previewChars < 1) {
      throw new Error(
        `repeat-tool-reminder: invalid argumentsPreviewChars ${String(previewChars)} — must be an integer >= 1`,
      );
    }
    this.#argumentsPreviewChars = previewChars;
  }

  reset(): void {
    this.#lastKey = "";
    this.#count = 0;
  }

  observe(toolName: string, input: unknown, isError: boolean): string | undefined {
    if (!isError && this.#restartPatterns.some((pattern) => pattern.test(toolName))) {
      this.reset();
      return undefined;
    }
    if (this.#excludePatterns.some((pattern) => pattern.test(toolName))) {
      return undefined;
    }
    const canonical = canonicalizeToolArguments(input);
    const key = JSON.stringify([toolName, canonical]);
    this.#count = this.#lastKey === key ? this.#count + 1 : 1;
    this.#lastKey = key;
    if (!this.#thresholdSet.has(this.#count)) {
      return undefined;
    }
    if (this.#count === this.#thresholds[0]) {
      return GENTLE_REMINDER;
    }
    return detailedReminder(
      toolName,
      this.#count,
      previewArguments(canonical, this.#argumentsPreviewChars),
    );
  }
}
