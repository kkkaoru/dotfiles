// This TypeScript file is executed with Bun.
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { cappedLogCommand, MAX_LOG_BYTES, shellLoopWarnings, shellQuote } from "./log-cap.ts";
import { LAUNCH_METADATA_FILENAME, serializeLaunchMetadata } from "./persistence.ts";
import {
  type MutableBashInput,
  PI_FOREGROUND_TIMEOUT_SECONDS,
  shouldDetachBash,
} from "./policy.ts";
import {
  type Completion,
  type CompletionEvents,
  CompletionWaiter,
  type StatusOperations,
} from "./waiter.ts";

export type { MutableBashInput } from "./policy.ts";
export const DEFAULT_ESTIMATED_DURATION_SECONDS = 120;
export const RECONCILIATION_INTERVAL_MILLISECONDS = 60_000;
export const OVERDUE_REMINDER_INTERVAL_MILLISECONDS = 300_000;
// A checked job stays quiet longer than an unchecked one: inspection is a decision to keep it.
export const ACKNOWLEDGED_REMINDER_INTERVAL_MILLISECONDS = 1_800_000;
export const TMUX_LAUNCH_TIMEOUT_MILLISECONDS = 30_000;
export const TMUX_LAUNCH_TIMEOUT_SECONDS = 30;

export interface TmuxTiming {
  readonly estimatedDurationSeconds?: number;
  readonly timeoutSeconds?: number;
}

export interface CreateTmuxLaunchInput extends TmuxTiming {
  readonly command: string;
  readonly id: number;
  readonly namespace: string;
}

export interface TmuxLaunch {
  readonly command: string;
  readonly completionChannel: string;
  readonly estimatedCompletionAt?: string;
  readonly logPath: string;
  readonly sessionName: string;
  readonly socketName: string;
  readonly statusPath: string;
  readonly submittedAt: string;
  readonly taskCommand: string;
}

export interface TmuxRuntimeOptions {
  readonly events?: CompletionEvents;
  readonly monitor?: (reconcile: () => void) => () => void;
  readonly onActiveChange?: (launches: readonly TmuxLaunch[]) => void;
  readonly onComplete: (completion: Completion) => void;
  readonly onOverdue?: (launches: readonly TmuxLaunch[]) => void;
  readonly onReschedule?: (launch: TmuxLaunch) => void;
  readonly onTrack?: (launch: TmuxLaunch) => void;
  readonly operations?: StatusOperations;
}

function launchMessage(
  launch: Pick<TmuxLaunch, "logPath" | "sessionName" | "statusPath" | "taskCommand">,
): string {
  return [
    "Started detached tmux command.",
    `tmux session: ${launch.sessionName}`,
    `log: ${launch.logPath}`,
    `exit status: ${launch.statusPath}`,
    ...shellLoopWarnings(launch.taskCommand),
    "Return control now. Pi will wake automatically when the exit-status file appears.",
  ].join("\n");
}

export function tmuxSessionNamespace(sessionId: string): string {
  return createHash("sha256").update(sessionId).digest("hex").slice(0, 32);
}

export function estimatedCompletionTime(launch: TmuxLaunch): number {
  return launch.estimatedCompletionAt === undefined
    ? Date.parse(launch.submittedAt) + DEFAULT_ESTIMATED_DURATION_SECONDS * 1000
    : Date.parse(launch.estimatedCompletionAt);
}

function boundedTaskCommand(input: CreateTmuxLaunchInput): string {
  if (input.timeoutSeconds === undefined) {
    return input.command;
  }
  if (!Number.isFinite(input.timeoutSeconds) || input.timeoutSeconds <= 0) {
    throw new Error("timeoutSeconds must be a finite positive number");
  }
  return [
    String.raw`timeout_binary="$(command -v gtimeout || command -v timeout)" || { printf '%s\n' 'GNU timeout is required (macOS: brew install coreutils)' >&2; exit 127; }`,
    `"$timeout_binary" --verbose --kill-after=5s ${shellQuote(`${String(input.timeoutSeconds)}s`)} sh -lc ${shellQuote(input.command)}`,
  ].join("\n");
}

export function createTmuxLaunch(input: CreateTmuxLaunchInput): TmuxLaunch {
  const { command, id, namespace } = input;
  if (!/^[a-f0-9]{32}$/u.test(namespace)) {
    throw new Error("invalid tmux session namespace");
  }
  const socketName = `pi-tmux-${namespace}`;
  const sessionName = `${socketName}-${String(id)}`;
  const completionChannel = `${sessionName}-complete`;
  const outputDirectory = path.join(tmpdir(), sessionName);
  const logPath = path.join(outputDirectory, "output.log");
  const statusPath = path.join(outputDirectory, "exit-status");
  const submittedAt: string = new Date().toISOString();
  const estimatedDurationSeconds: number =
    input.estimatedDurationSeconds ?? DEFAULT_ESTIMATED_DURATION_SECONDS;
  const estimatedCompletionAt: string = new Date(
    Date.parse(submittedAt) + estimatedDurationSeconds * 1000,
  ).toISOString();
  const commandExitPath: string = path.join(outputDirectory, "command-exit");
  const detachedScript = `${cappedLogCommand({ command: boundedTaskCommand(input), commandExitPath, logPath, maxBytes: MAX_LOG_BYTES })}\nexit_code=$(cat ${shellQuote(commandExitPath)})\nprintf '%s\\n' "$exit_code" > ${shellQuote(statusPath)}\ntmux -L ${shellQuote(socketName)} wait-for -S ${shellQuote(completionChannel)}`;
  const message = launchMessage({ logPath, sessionName, statusPath, taskCommand: command });
  const launch: TmuxLaunch = {
    command: "",
    completionChannel,
    estimatedCompletionAt,
    logPath,
    sessionName,
    socketName,
    statusPath,
    submittedAt,
    taskCommand: command,
  };
  const metadataPath: string = path.join(outputDirectory, LAUNCH_METADATA_FILENAME);
  const launchCommand = `umask 077; mkdir -p ${shellQuote(outputDirectory)} && printf '%s' ${shellQuote(serializeLaunchMetadata(launch))} > ${shellQuote(metadataPath)} && tmux -L ${shellQuote(socketName)} new-session -d -s ${shellQuote(sessionName)} -- sh -lc ${shellQuote(detachedScript)} && printf '%s\\n' ${shellQuote(message)}`;
  return { ...launch, command: launchCommand };
}

export { shouldDetachBash } from "./policy.ts";

function launchIdForNamespace(launch: TmuxLaunch, namespace: string): number | undefined {
  const match = new RegExp(`^pi-tmux-${namespace}-(\\d+)$`, "u").exec(launch.sessionName);
  if (
    launch.socketName !== `pi-tmux-${namespace}` ||
    launch.completionChannel !== `${launch.sessionName}-complete` ||
    match?.[1] === undefined
  ) {
    return undefined;
  }
  return Number(match[1]);
}

function scheduleReconciliation(reconcile: () => void): () => void {
  const timer = globalThis.setInterval(reconcile, RECONCILIATION_INTERVAL_MILLISECONDS);
  timer.unref();
  return (): void => globalThis.clearInterval(timer);
}

export class TmuxRuntime {
  readonly #active = new Map<string, TmuxLaunch>();
  readonly #onActiveChange: (launches: readonly TmuxLaunch[]) => void;
  readonly #onComplete: (completion: Completion) => void;
  readonly #onTrack: (launch: TmuxLaunch) => void;
  readonly #onOverdue: (launches: readonly TmuxLaunch[]) => void;
  readonly #onReschedule: (launch: TmuxLaunch) => void;
  readonly #overdueReported = new Map<string, number>();
  readonly #waiter: CompletionWaiter;
  #nextId = 1;
  #reconciliationTimer: (() => void) | undefined;
  readonly #monitor: (reconcile: () => void) => () => void;
  #namespace = tmuxSessionNamespace(randomUUID());

  constructor(options: TmuxRuntimeOptions) {
    this.#onActiveChange = options.onActiveChange ?? ((): void => undefined);
    this.#onComplete = options.onComplete;
    this.#monitor = options.monitor ?? scheduleReconciliation;
    this.#onTrack = options.onTrack ?? ((): void => undefined);
    this.#onOverdue = options.onOverdue ?? ((): void => undefined);
    this.#onReschedule = options.onReschedule ?? ((): void => undefined);
    this.#waiter = new CompletionWaiter({
      ...options,
      onComplete: (completion: Completion): void => this.#complete(completion),
    });
  }

  startSession(sessionId: string): string {
    this.clear();
    this.#namespace = tmuxSessionNamespace(sessionId);
    this.#nextId = 1;
    return this.#namespace;
  }

  createLaunch(command: string, timing?: TmuxTiming): TmuxLaunch {
    const launch: TmuxLaunch = createTmuxLaunch({
      command,
      ...timing,
      id: this.#nextId,
      namespace: this.#namespace,
    });
    this.#nextId += 1;
    return launch;
  }

  rewriteLongBash(input: MutableBashInput): TmuxLaunch | undefined {
    if (!shouldDetachBash(input)) {
      // Bound uncategorized foreground commands so Pi's steering queue never stalls indefinitely.
      input.timeout ??= PI_FOREGROUND_TIMEOUT_SECONDS;
      return undefined;
    }
    const launch: TmuxLaunch = this.createLaunch(
      input.command,
      input.timeout === undefined
        ? undefined
        : { estimatedDurationSeconds: input.timeout, timeoutSeconds: input.timeout },
    );
    input.command = launch.command;
    input.timeout = TMUX_LAUNCH_TIMEOUT_SECONDS;
    return launch;
  }

  trackLaunch(launch: TmuxLaunch): void {
    this.#onTrack(launch);
    this.#active.set(launch.completionChannel, launch);
    this.#notifyActiveChange();
    this.#waiter.track(launch);
  }

  restore(
    launches: readonly TmuxLaunch[],
    nextId = 1,
    acknowledgedAt: Readonly<Record<string, number>> = {},
  ): void {
    this.#nextId = Math.max(this.#nextId, nextId);
    launches.map((launch: TmuxLaunch): boolean => {
      const id: number | undefined = launchIdForNamespace(launch, this.#namespace);
      if (id === undefined) {
        return false;
      }
      this.#nextId = Math.max(this.#nextId, id + 1);
      this.#active.set(launch.completionChannel, launch);
      const inspectedAt: number | undefined = acknowledgedAt[launch.sessionName];
      if (inspectedAt !== undefined && inspectedAt <= Date.now()) {
        this.#overdueReported.set(
          launch.completionChannel,
          inspectedAt + ACKNOWLEDGED_REMINDER_INTERVAL_MILLISECONDS,
        );
      }
      this.#waiter.track(launch);
      return true;
    });
    this.#notifyActiveChange();
    this.reconcile();
  }

  acknowledgeOverdue(launches: readonly TmuxLaunch[], now: number): void {
    launches.map((launch: TmuxLaunch): Map<string, number> =>
      this.#overdueReported.set(
        launch.completionChannel,
        now + ACKNOWLEDGED_REMINDER_INTERVAL_MILLISECONDS,
      ),
    );
  }

  /** Record an agent-decided next check for a live launch without touching the tmux process. */
  reschedule(
    sessionName: string,
    nextCheckSeconds: number,
    now = Date.now(),
  ): TmuxLaunch | undefined {
    const current: TmuxLaunch | undefined = [...this.#active.values()].find(
      (launch: TmuxLaunch): boolean => launch.sessionName === sessionName,
    );
    if (current === undefined) {
      return undefined;
    }
    const rescheduled: TmuxLaunch = {
      ...current,
      estimatedCompletionAt: new Date(now + nextCheckSeconds * 1000).toISOString(),
    };
    this.#active.set(rescheduled.completionChannel, rescheduled);
    this.#overdueReported.delete(rescheduled.completionChannel);
    this.#onReschedule(rescheduled);
    this.#notifyActiveChange();
    return rescheduled;
  }

  reconcile(): void {
    this.#waiter.reconcile();
    const overdue: readonly TmuxLaunch[] = [...this.#active.values()].filter(
      (launch: TmuxLaunch): boolean =>
        (this.#overdueReported.get(launch.completionChannel) ?? 0) <= Date.now() &&
        estimatedCompletionTime(launch) <= Date.now(),
    );
    if (overdue.length === 0) {
      return;
    }
    this.#onOverdue(overdue);
    overdue.map((launch: TmuxLaunch): Map<string, number> =>
      this.#overdueReported.set(
        launch.completionChannel,
        Date.now() + OVERDUE_REMINDER_INTERVAL_MILLISECONDS,
      ),
    );
    this.#notifyActiveChange();
  }

  clear(): void {
    this.#waiter.clear();
    this.#active.clear();
    this.#overdueReported.clear();
    this.#notifyActiveChange();
  }

  #complete(completion: Completion): void {
    this.#active.delete(completion.launch.completionChannel);
    this.#overdueReported.delete(completion.launch.completionChannel);
    this.#notifyActiveChange();
    this.#onComplete(completion);
  }

  #notifyActiveChange(): void {
    this.#onActiveChange([...this.#active.values()]);
    this.#updateReconciliationTimer();
  }

  #updateReconciliationTimer(): void {
    if (this.#active.size === 0) {
      if (this.#reconciliationTimer !== undefined) {
        this.#reconciliationTimer();
        this.#reconciliationTimer = undefined;
      }
      return;
    }
    if (this.#reconciliationTimer !== undefined) {
      return;
    }
    this.#reconciliationTimer = this.#monitor((): void => this.reconcile());
  }
}
