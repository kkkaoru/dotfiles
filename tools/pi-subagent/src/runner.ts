// This TypeScript file is executed with Bun.
import { spawn } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";

export const DEFAULT_MAX_CONCURRENT = 4;
export const DEFAULT_MAX_DEPTH = 2;
export const DEFAULT_TIMEOUT_MS = 300_000;
export const MAX_TIMEOUT_MS = 1_800_000;
export const DEFAULT_MAX_RESULT_CHARS = 16_384;
export const DEPTH_ENV_KEY = "PI_SUBAGENT_DEPTH";

export interface SubagentRunRequest {
  readonly prompt: string;
  readonly baseCwd: string;
  readonly cwd?: string | undefined;
  readonly readOnly?: boolean | undefined;
  readonly model?: string | undefined;
  readonly thinking?: string | undefined;
  readonly systemPrompt?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface SubagentRunResult {
  readonly output: string;
  readonly stderr: string;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly truncated: boolean;
  readonly cwd: string;
}

export interface SubagentRunner {
  run(request: SubagentRunRequest): Promise<SubagentRunResult>;
}

export interface SpawnedProcessLike {
  readonly stdout: NodeJS.ReadableStream;
  readonly stderr: NodeJS.ReadableStream;
  kill(signal?: NodeJS.Signals): boolean;
  once(event: "error", listener: (error: Error) => void): this;
  once(event: "close", listener: (code: number | null) => void): this;
}

export type ProcessSpawner = (
  command: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly env: Record<string, string | undefined> },
) => SpawnedProcessLike;

export interface PiCliRunnerOptions {
  readonly piBinary?: string | undefined;
  readonly maxConcurrent?: number | undefined;
  readonly maxDepth?: number | undefined;
  readonly maxResultChars?: number | undefined;
  readonly env?: Record<string, string | undefined> | undefined;
  readonly spawner?: ProcessSpawner | undefined;
}

interface RunnerConfig {
  readonly piBinary: string;
  readonly maxConcurrent: number;
  readonly maxDepth: number;
  readonly maxResultChars: number;
  readonly env: Record<string, string | undefined>;
  readonly spawner: ProcessSpawner;
}

function defaultSpawner(
  command: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly env: Record<string, string | undefined> },
): SpawnedProcessLike {
  return spawn(command, [...args], {
    cwd: options.cwd,
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function buildPiSubagentArgs(request: SubagentRunRequest): string[] {
  const args = ["-p", "--no-session", "--mode", "text", "--exclude-tools", "subagent,ralph"];
  if (request.readOnly === true) {
    args.push("--tools", "read,grep,find,ls");
  }
  if (request.model !== undefined && request.model.trim().length > 0) {
    args.push("--model", request.model.trim());
  }
  if (request.thinking !== undefined && request.thinking.trim().length > 0) {
    args.push("--thinking", request.thinking.trim());
  }
  if (request.systemPrompt !== undefined && request.systemPrompt.trim().length > 0) {
    args.push("--append-system-prompt", request.systemPrompt.trim());
  }
  args.push("--", request.prompt);
  return args;
}

export function boundChars(
  text: string,
  maxChars: number,
): { readonly text: string; readonly truncated: boolean } {
  if (text.length <= maxChars) {
    return { text, truncated: false };
  }
  const notice = "[output truncated]\n";
  if (maxChars <= notice.length) {
    return { text: text.slice(-maxChars), truncated: true };
  }
  return { text: `${notice}${text.slice(-(maxChars - notice.length))}`, truncated: true };
}

function readDepth(env: Record<string, string | undefined>): number {
  const raw = env[DEPTH_ENV_KEY];
  if (raw === undefined || raw.trim().length === 0) {
    return 0;
  }
  const parsed = Math.trunc(Number(raw.trim()));
  return Number.isNaN(parsed) || parsed < 0 ? 0 : parsed;
}

function clampTimeout(timeoutMs: number | undefined): number {
  const raw = timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(100, Math.floor(raw)));
}

function resolveRunnerConfig(options?: PiCliRunnerOptions): RunnerConfig {
  const opts = options ?? {};
  return {
    piBinary: opts.piBinary ?? "pi",
    maxConcurrent: Math.max(1, Math.floor(opts.maxConcurrent ?? DEFAULT_MAX_CONCURRENT)),
    maxDepth: Math.max(1, Math.floor(opts.maxDepth ?? DEFAULT_MAX_DEPTH)),
    maxResultChars: Math.max(64, Math.floor(opts.maxResultChars ?? DEFAULT_MAX_RESULT_CHARS)),
    env: opts.env ?? process.env,
    spawner: opts.spawner ?? defaultSpawner,
  };
}

function createSemaphore(limit: number): {
  acquire: () => Promise<void>;
  release: () => void;
} {
  let active = 0;
  const waiters: (() => void)[] = [];
  return {
    acquire() {
      if (active < limit) {
        active += 1;
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        waiters.push(() => {
          active += 1;
          resolve();
        });
      });
    },
    release() {
      active = Math.max(0, active - 1);
      const next = waiters.shift();
      next?.();
    },
  };
}

function executeChild(
  cfg: RunnerConfig,
  request: SubagentRunRequest,
  cwd: string,
  childDepth: number,
): Promise<SubagentRunResult> {
  return new Promise((resolve, reject) => {
    const args = buildPiSubagentArgs(request);
    const childEnv: Record<string, string | undefined> = {
      ...cfg.env,
      [DEPTH_ENV_KEY]: String(childDepth),
    };
    const child = cfg.spawner(cfg.piBinary, args, { cwd, env: childEnv });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let aborted = false;

    child.stdout.on("data", (chunk: unknown) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk: unknown) => {
      stderr += String(chunk);
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, clampTimeout(request.timeoutMs));

    const onAbort = (): void => {
      aborted = true;
      child.kill("SIGTERM");
    };
    request.signal?.addEventListener("abort", onAbort, { once: true });

    const cleanup = (): void => {
      clearTimeout(timer);
      request.signal?.removeEventListener("abort", onAbort);
    };

    child.once("error", (error) => {
      cleanup();
      reject(error);
    });
    child.once("close", (exitCode) => {
      cleanup();
      const bounded = boundChars(stdout.trim(), cfg.maxResultChars);
      const boundedErr = boundChars(stderr.trim(), Math.min(4096, cfg.maxResultChars));
      resolve({
        output: bounded.text,
        stderr: boundedErr.text,
        exitCode,
        timedOut,
        aborted,
        truncated: bounded.truncated,
        cwd,
      });
    });
  });
}

export function createPiCliRunner(options?: PiCliRunnerOptions): SubagentRunner {
  const cfg = resolveRunnerConfig(options);
  const semaphore = createSemaphore(cfg.maxConcurrent);

  return {
    async run(request) {
      if (request.prompt.trim().length === 0) {
        throw new Error("Subagent prompt must be a non-empty string.");
      }
      if (request.signal?.aborted === true) {
        throw new Error("Subagent execution was aborted before start.");
      }
      const depth = readDepth(cfg.env);
      if (depth >= cfg.maxDepth) {
        throw new Error(
          `Subagent recursion limit reached (depth ${depth} >= max ${cfg.maxDepth}).`,
        );
      }
      const cwd =
        request.cwd === undefined
          ? path.resolve(request.baseCwd)
          : path.resolve(request.baseCwd, request.cwd);
      await semaphore.acquire();
      try {
        return await executeChild(cfg, request, cwd, depth + 1);
      } finally {
        semaphore.release();
      }
    },
  };
}
