// This TypeScript file is executed with Bun.
import { randomBytes } from "node:crypto";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  boundTailUtf8,
  DEFAULT_MAX_RESULT_BYTES,
  DEFAULT_READ_COUNT,
  sliceNewestLines,
  stripAnsi,
} from "./sanitize.ts";
import {
  createTmuxBackend,
  type PaneState,
  type TerminalBackend,
  type TerminalSignal,
} from "./tmux-backend.ts";

export const DEFAULT_COLS = 120;
export const DEFAULT_ROWS = 40;
export const DEFAULT_SCROLLBACK_LINES = 2000;
export const DEFAULT_WAIT_MS = 5000;
export const DEFAULT_QUIET_MS = 350;
export const DEFAULT_POLL_MS = 100;
export const MAX_WAIT_MS = 60_000;

export type TerminalStatus =
  | { readonly kind: "running" }
  | { readonly kind: "exited"; readonly exitCode: number | null };

export type WaitReason = "inferred_idle" | "timeout" | "session_exit";

export interface TerminalSnapshot {
  readonly sessionId: string;
  readonly name?: string;
  readonly cwd: string;
  readonly pid: number | null;
  readonly status: TerminalStatus;
}

export interface OpenTerminalInput {
  readonly baseCwd: string;
  readonly cwd?: string | undefined;
  readonly name?: string | undefined;
  readonly command?: string | undefined;
  readonly cols?: number | undefined;
  readonly rows?: number | undefined;
}

export interface OpenTerminalResult extends TerminalSnapshot {
  readonly motd: string;
  readonly truncated: boolean;
}

export interface SendTerminalInput {
  readonly sessionId: string;
  readonly text: string;
  readonly submit?: boolean | undefined;
  readonly waitMs?: number | undefined;
  readonly quietMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface SendTerminalResult {
  readonly sessionId: string;
  readonly viewport: string;
  readonly waitReason: WaitReason;
  readonly status: TerminalStatus;
  readonly truncated: boolean;
}

export interface ReadTerminalInput {
  readonly sessionId: string;
  readonly offset?: number | undefined;
  readonly count?: number | undefined;
}

export interface ReadTerminalResult {
  readonly sessionId: string;
  readonly text: string;
  readonly totalLines: number;
  readonly lineBegin: number;
  readonly lineEnd: number;
  readonly truncated: boolean;
}

export interface SignalTerminalResult {
  readonly sessionId: string;
  readonly signal: TerminalSignal;
  readonly targetPid: number | null;
}

export interface CloseTerminalResult {
  readonly sessionId: string;
  readonly closed: boolean;
}

export interface TerminalManagerOptions {
  readonly backend?: TerminalBackend | undefined;
  readonly maxResultBytes?: number | undefined;
  readonly scrollbackLines?: number | undefined;
  readonly pollIntervalMs?: number | undefined;
  readonly now?: (() => number) | undefined;
  readonly sleep?: ((ms: number, signal?: AbortSignal) => Promise<void>) | undefined;
}

export interface TerminalManager {
  open(input: OpenTerminalInput): Promise<OpenTerminalResult>;
  send(input: SendTerminalInput): Promise<SendTerminalResult>;
  read(input: ReadTerminalInput): ReadTerminalResult;
  signal(sessionId: string, signal: TerminalSignal): SignalTerminalResult;
  list(): TerminalSnapshot[];
  close(sessionId: string): CloseTerminalResult;
  closeAll(): void;
}

interface TrackedTerminal {
  readonly sessionId: string;
  readonly tmuxName: string;
  readonly name?: string | undefined;
  readonly cwd: string;
}

interface RuntimeConfig {
  readonly backend: TerminalBackend;
  readonly maxResultBytes: number;
  readonly scrollbackLines: number;
  readonly pollIntervalMs: number;
  readonly now: () => number;
  readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
}

interface WaitResult {
  readonly text: string;
  readonly waitReason: WaitReason;
  readonly status: TerminalStatus;
}

function toStatus(state: PaneState): TerminalStatus {
  if (!state.alive || state.dead) {
    return { kind: "exited", exitCode: state.exitCode };
  }
  return { kind: "running" };
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return delay(ms, undefined, signal === undefined ? undefined : { signal });
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function makeSessionId(): string {
  return `term-${randomBytes(4).toString("hex")}`;
}

function buildSnapshot(backend: TerminalBackend, record: TrackedTerminal): TerminalSnapshot {
  const state = backend.inspect(record.tmuxName);
  return {
    sessionId: record.sessionId,
    ...(record.name === undefined ? {} : { name: record.name }),
    cwd: record.cwd,
    pid: state.pid,
    status: toStatus(state),
  };
}

function requireTracked(
  sessions: ReadonlyMap<string, TrackedTerminal>,
  sessionId: string,
): TrackedTerminal {
  const record = sessions.get(sessionId.trim());
  if (record === undefined) {
    throw new Error(`Unknown terminal session "${sessionId}". Use terminal_list or terminal_open.`);
  }
  return record;
}

async function pollUntilSettled(
  cfg: RuntimeConfig,
  record: TrackedTerminal,
  params: {
    readonly start: number;
    readonly lastRaw: string;
    readonly lastChangedAt: number;
    readonly waitMs: number;
    readonly quietMs: number;
    readonly signal?: AbortSignal | undefined;
  },
): Promise<WaitResult> {
  const state = cfg.backend.inspect(record.tmuxName);
  const currentRaw = state.alive
    ? cfg.backend.capture(record.tmuxName, cfg.scrollbackLines)
    : params.lastRaw;
  const currentTime = cfg.now();
  const nextChangedAt = currentRaw === params.lastRaw ? params.lastChangedAt : currentTime;

  if (!state.alive || state.dead) {
    return { text: stripAnsi(currentRaw), waitReason: "session_exit", status: toStatus(state) };
  }
  if (currentTime - nextChangedAt >= params.quietMs) {
    return {
      text: stripAnsi(currentRaw),
      waitReason: "inferred_idle",
      status: { kind: "running" },
    };
  }
  if (currentTime - params.start >= params.waitMs) {
    return { text: stripAnsi(currentRaw), waitReason: "timeout", status: { kind: "running" } };
  }
  await cfg.sleep(cfg.pollIntervalMs, params.signal);
  return pollUntilSettled(cfg, record, {
    ...params,
    lastRaw: currentRaw,
    lastChangedAt: nextChangedAt,
  });
}

async function openSession(
  cfg: RuntimeConfig,
  sessions: Map<string, TrackedTerminal>,
  input: OpenTerminalInput,
): Promise<OpenTerminalResult> {
  const cwd =
    input.cwd === undefined ? path.resolve(input.baseCwd) : path.resolve(input.baseCwd, input.cwd);
  const sessionId = makeSessionId();
  const tmuxName = `pi-${sessionId}`;
  const cols = clamp(input.cols ?? DEFAULT_COLS, 20, 400);
  const rows = clamp(input.rows ?? DEFAULT_ROWS, 5, 200);
  cfg.backend.spawn({ sessionName: tmuxName, cwd, command: input.command, cols, rows });
  const record: TrackedTerminal = { sessionId, tmuxName, name: input.name, cwd };
  sessions.set(sessionId, record);
  await cfg.sleep(Math.min(200, cfg.pollIntervalMs));
  const snap = buildSnapshot(cfg.backend, record);
  const rawMotd = snap.status.kind === "running" ? cfg.backend.capture(tmuxName, rows) : "";
  const bounded = boundTailUtf8(stripAnsi(rawMotd).trimEnd(), cfg.maxResultBytes);
  return { ...snap, motd: bounded.text, truncated: bounded.truncated };
}

async function sendToSession(
  cfg: RuntimeConfig,
  sessions: ReadonlyMap<string, TrackedTerminal>,
  input: SendTerminalInput,
): Promise<SendTerminalResult> {
  const record = requireTracked(sessions, input.sessionId);
  const before = cfg.backend.capture(record.tmuxName, cfg.scrollbackLines);
  cfg.backend.send(record.tmuxName, input.text, input.submit ?? true);
  const waitMs = clamp(input.waitMs ?? DEFAULT_WAIT_MS, 50, MAX_WAIT_MS);
  const quietMs = clamp(input.quietMs ?? DEFAULT_QUIET_MS, 50, waitMs);
  const start = cfg.now();
  const settled = await pollUntilSettled(cfg, record, {
    start,
    lastRaw: before,
    lastChangedAt: start,
    waitMs,
    quietMs,
    signal: input.signal,
  });
  const bounded = boundTailUtf8(settled.text.trimEnd(), cfg.maxResultBytes);
  return {
    sessionId: record.sessionId,
    viewport: bounded.text,
    waitReason: settled.waitReason,
    status: settled.status,
    truncated: bounded.truncated,
  };
}

function resolveConfig(options?: TerminalManagerOptions): RuntimeConfig {
  const opts = options ?? {};
  return {
    backend: opts.backend ?? createTmuxBackend(),
    maxResultBytes: opts.maxResultBytes ?? DEFAULT_MAX_RESULT_BYTES,
    scrollbackLines: opts.scrollbackLines ?? DEFAULT_SCROLLBACK_LINES,
    pollIntervalMs: opts.pollIntervalMs ?? DEFAULT_POLL_MS,
    now: opts.now ?? (() => Date.now()),
    sleep: opts.sleep ?? defaultSleep,
  };
}

export function createTerminalManager(options?: TerminalManagerOptions): TerminalManager {
  const cfg = resolveConfig(options);
  const sessions = new Map<string, TrackedTerminal>();

  return {
    open: (input) => openSession(cfg, sessions, input),
    send: (input) => sendToSession(cfg, sessions, input),
    read(input) {
      const record = requireTracked(sessions, input.sessionId);
      const raw = cfg.backend.capture(record.tmuxName, cfg.scrollbackLines);
      const page = sliceNewestLines(raw, input.offset ?? 0, input.count ?? DEFAULT_READ_COUNT);
      const bounded = boundTailUtf8(page.text, cfg.maxResultBytes);
      return {
        sessionId: record.sessionId,
        text: bounded.text,
        totalLines: page.totalLines,
        lineBegin: page.lineBegin,
        lineEnd: page.lineEnd,
        truncated: page.truncated || bounded.truncated,
      };
    },
    signal(sessionId, signal) {
      const record = requireTracked(sessions, sessionId);
      const result = cfg.backend.signal(record.tmuxName, signal);
      return { sessionId: record.sessionId, signal, targetPid: result.targetPid };
    },
    list: () => [...sessions.values()].map((record) => buildSnapshot(cfg.backend, record)),
    close(sessionId) {
      const record = requireTracked(sessions, sessionId);
      sessions.delete(record.sessionId);
      return { sessionId: record.sessionId, closed: cfg.backend.kill(record.tmuxName) };
    },
    closeAll() {
      for (const record of sessions.values()) {
        cfg.backend.kill(record.tmuxName);
      }
      sessions.clear();
    },
  };
}
