// This TypeScript file is executed with Bun.

const PI_LONG_RUNNING_TIMEOUT_SECONDS = 30;
export const PI_FOREGROUND_TIMEOUT_SECONDS = 30;
const CLAUDE_LONG_RUNNING_TIMEOUT_MILLISECONDS = 30_000;
export const CLAUDEX_BACKGROUND_BASH_GUIDANCE =
  "Prefer run_in_background=true for any Bash command that may block, has uncertain duration, accesses external services, or performs tests, builds, deploys, containers, database/data work, or broad repository inspection. Use foreground Bash only for bounded local commands confidently expected to finish within 30 seconds, and give intentionally foregrounded external or otherwise risky commands an explicit timeout below 30 seconds. Claude Code will return a task ID and output path, accept user input while background work runs, and deliver a completion notification. End the launch turn promptly and do not poll on a timer.";
const LONG_RUNNING_COMMAND = /(?:^|[;&|]\s*)(?:gh\s+run\s+watch|tail\s+-f\b|watch\b)/imu;
const PACKAGE_WORK_COMMAND =
  /\b(?:bun|npm|pnpm|yarn|deno)\s+(?:run\s+)?(?:build|check|ci|coverage|install|lint|test|typecheck)\b/iu;
const LANGUAGE_WORK_COMMAND =
  /\b(?:actionlint|cargo\s+(?:build|check|clippy|test)|go\s+test|mypy|oxfmt\s+--check|oxlint|pytest|pyright|ruff\s+check|swift\s+(?:build|test)|tsc\b|uv\s+run\s+(?:mypy|python|pytest|ruff)|xcodebuild)\b/iu;
const INFRASTRUCTURE_WORK_COMMAND =
  /\b(?:(?:docker|podman)\s+(?:build|compose|pull|push|run)|git\s+(?:clone|fetch|pull|push)|kubectl\s+(?:apply|rollout|wait)|(?:pulumi|terraform)\s+(?:apply|destroy|plan|preview|up)|wrangler\s+(?:deploy|dev|tail))\b/iu;
const DATA_WORK_COMMAND =
  /\b(?:alembic|backfill|dbt\b|flyway|liquibase|migration|prisma\s+migrate|train(?:ing)?)\b/iu;
const EXTERNAL_COMMAND = /\b(?:curl|rsync|scp|ssh|wget)\b/iu;
const BROAD_INSPECTION_COMMAND = /\b(?:du\s+-|find\s+[^;&|]*)/iu;
// Build runners and media jobs have no upper bound worth waiting on in the foreground.
const BUILD_WORK_COMMAND =
  /\b(?:bunx|cmake|dotnet|ffmpeg|ffprobe|gradle|just|make|mvn|ninja|npx|yt-dlp)\b/iu;
const TMUX_COMMAND = /(?:^|\s)tmux(?:\s|$)/iu;
const SHELL_QUOTED_TEXT = /'[^']*'|"(?:\\.|[^"\\])*"/gu;
const SHELL_SEGMENT_SEPARATOR = /[;&|\n]+/u;
const SHELL_TIMEOUT_SEGMENT =
  /^\s*(?:\{\s*)*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*g?timeout\b(?:\s+(?:(?:--kill-after|--signal|-[ks])\s+\S+|-\S+))*\s+(\d+(?:\.\d+)?)([smhd])?\b/iu;
const SHELL_GREP_SEGMENT = /^\s*(?:\{\s*)*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:e|f)?grep\b/iu;
const RECURSIVE_GREP_FLAG = /\s(?:-[a-zA-Z]*[rR][a-zA-Z]*\b|--recursive\b)/u;
const BROAD_GREP_TARGET = /\s(?:\.|\.\.|\/)(?:\s|$|\d?>|\})/u;
const DURATION_UNIT_SECONDS: ReadonlyMap<string, number> = new Map<string, number>([
  ["m", 60],
  ["h", 3600],
  ["d", 86_400],
]);
const POTENTIALLY_BLOCKING_COMMANDS = [
  LONG_RUNNING_COMMAND,
  PACKAGE_WORK_COMMAND,
  LANGUAGE_WORK_COMMAND,
  INFRASTRUCTURE_WORK_COMMAND,
  DATA_WORK_COMMAND,
  EXTERNAL_COMMAND,
  BROAD_INSPECTION_COMMAND,
  BUILD_WORK_COMMAND,
] as const satisfies readonly RegExp[];

export interface MutableBashInput {
  command: string;
  timeout?: number;
}

export interface ClaudexBashInput extends MutableBashInput {
  run_in_background?: boolean;
}

function twoDigits(value: number): string {
  return String(value).padStart(2, "0");
}

function isEligibleCommand(command: string): boolean {
  return !TMUX_COMMAND.test(command);
}

function shellSegments(command: string): readonly string[] {
  return command.replace(SHELL_QUOTED_TEXT, '""').split(SHELL_SEGMENT_SEPARATOR);
}

function hasLongShellTimeoutSegment(segment: string): boolean {
  const match = SHELL_TIMEOUT_SEGMENT.exec(segment);
  if (match?.[1] === undefined) {
    return false;
  }
  const multiplier: number =
    match[2] === undefined ? 1 : (DURATION_UNIT_SECONDS.get(match[2].toLowerCase()) ?? 1);
  return Number(match[1]) * multiplier >= PI_LONG_RUNNING_TIMEOUT_SECONDS;
}

function hasBroadRecursiveGrepSegment(segment: string): boolean {
  return (
    SHELL_GREP_SEGMENT.test(segment) &&
    RECURSIVE_GREP_FLAG.test(segment) &&
    BROAD_GREP_TARGET.test(segment)
  );
}

function isPotentiallyBlocking(command: string): boolean {
  if (POTENTIALLY_BLOCKING_COMMANDS.some((pattern: RegExp): boolean => pattern.test(command))) {
    return true;
  }
  return shellSegments(command).some(
    (segment: string): boolean =>
      hasLongShellTimeoutSegment(segment) || hasBroadRecursiveGrepSegment(segment),
  );
}

function shouldRunInBackground(input: MutableBashInput, longRunningTimeout: number): boolean {
  if (!isEligibleCommand(input.command)) {
    return false;
  }
  // An explicit timeout is a decision, not a hint: a short one keeps the call in the foreground.
  if (input.timeout !== undefined) {
    return input.timeout >= longRunningTimeout;
  }
  // Without a budget, detach only work that is known to block. Detaching everything that merely was not on a short whitelist turned trivial commands into jobs: the agent then read a log file for output a foreground call would have returned, and a long session accumulated thousands.
  return isPotentiallyBlocking(input.command);
}

/** Today's times need no date, so a running row stays short; another day keeps `MM-DD`. */
export function formatLocalTimestamp(
  date: Date,
  format: "completed" | "submitted",
  now: Date = new Date(),
): string {
  const time = `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
  const today =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  return format === "completed" || today
    ? time
    : `${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())} ${time}`;
}

const DELAY_FIRST_COMMAND = /^\s*(?:cd\s+[^;&|]+?&&\s*)*sleep\s+\d+(?:\.\d+)?[smhd]?\b/u;

/**
 * A detached job that only sleeps is a poll, not work: the completion notice already wakes the agent.
 * Refuse it so a timer cannot stand in for loop pacing.
 */
export function delayFirstCommandReason(command: string): string | undefined {
  if (!DELAY_FIRST_COMMAND.test(command)) {
    return undefined;
  }
  return "tmux_exec cannot start with sleep: a timer is not a job. Return control now and let the completion notice wake you; for a later check use loop_wakeup (or goal_wait), and for a running job past its estimate use tmux_check_in.";
}

export function assertNotDelayFirst(command: string): void {
  const delay: string | undefined = delayFirstCommandReason(command);
  if (delay !== undefined) {
    throw new Error(delay);
  }
}

export function shouldDetachBash(input: MutableBashInput): boolean {
  return shouldRunInBackground(input, PI_LONG_RUNNING_TIMEOUT_SECONDS);
}

export function shouldBackgroundClaudexBash(input: ClaudexBashInput): boolean {
  return (
    input.run_in_background !== true &&
    shouldRunInBackground(input, CLAUDE_LONG_RUNNING_TIMEOUT_MILLISECONDS)
  );
}
