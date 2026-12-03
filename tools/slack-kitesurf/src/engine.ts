/**
 * The kitesurf engine this tool drives. `SLACK_KITESURF_CDP` names its CDP endpoint; when nothing
 * answers there, the published image is started with Docker, so a first run needs no checkout and
 * no Bazel build.
 */
import { spawn } from "node:child_process";
import type { Env } from "./config.ts";

export const KITESURF_IMAGE = "ghcr.io/cloudflare/kitesurf";
export const KITESURF_CONTAINER = "slack-kitesurf";

export interface EngineConfig {
  readonly cdpUrl: string;
  readonly healthUrl: string;
  readonly inspectorUrl: string;
  readonly port: number;
}

export class EngineError extends Error {
  override readonly name = "EngineError";
}

export function engineConfig(env: Env = process.env): EngineConfig {
  const cdpUrl = env["SLACK_KITESURF_CDP"]?.trim() ?? "";
  const url = cdpUrl === "" ? "ws://127.0.0.1:8787/devtools/browser" : cdpUrl;
  const parsed = new URL(url);
  const port = parsed.port === "" ? (parsed.protocol === "wss:" ? 443 : 80) : Number(parsed.port);
  const http = `${parsed.protocol === "wss:" ? "https:" : "http:"}//${parsed.host}`;
  return {
    cdpUrl: url,
    healthUrl: `${http}/health`,
    inspectorUrl: `${http}/`,
    port,
  };
}

export interface ExecResult {
  readonly code: number;
  readonly stderr: string;
  readonly stdout: string;
}

export type ExecFn = (command: readonly string[]) => Promise<ExecResult>;

export const execCommand: ExecFn = (command) =>
  new Promise<ExecResult>((resolve) => {
    const child = spawn(command[0] ?? "", command.slice(1), { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => {
      resolve({ code: 127, stderr: `${stderr}${error.message}`, stdout });
    });
    child.on("close", (code) => {
      resolve({ code: code ?? 0, stderr, stdout });
    });
  });

export interface EngineDeps {
  readonly exec?: ExecFn;
  readonly fetchImpl?: typeof fetch;
  readonly log?: (message: string) => void;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly timeoutMs?: number;
}

const sleepDefault = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export async function isHealthy(healthUrl: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const response = await fetchImpl(healthUrl, { signal: AbortSignal.timeout(2_000) });
    return response.ok;
  } catch {
    return false;
  }
}

export async function ensureEngine(
  config: EngineConfig,
  deps: EngineDeps = {},
): Promise<"running" | "started"> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const log = deps.log ?? (() => undefined);
  const exec = deps.exec ?? execCommand;
  const sleep = deps.sleep ?? sleepDefault;
  if (await isHealthy(config.healthUrl, fetchImpl)) {
    return "running";
  }
  log(`starting kitesurf on port ${String(config.port)}…`);
  const started = await exec([
    "docker",
    "run",
    "--detach",
    "--rm",
    "--name",
    KITESURF_CONTAINER,
    "--publish",
    `127.0.0.1:${String(config.port)}:8787`,
    KITESURF_IMAGE,
  ]);
  if (started.code !== 0) {
    throw new EngineError(
      `no kitesurf engine at ${config.healthUrl} and Docker could not start one: ${started.stderr.trim() || "unknown error"}. Start the engine yourself (docker run --rm -p 127.0.0.1:${String(config.port)}:8787 ${KITESURF_IMAGE}) or point SLACK_KITESURF_CDP at a running one.`,
    );
  }
  const deadline = Date.now() + (deps.timeoutMs ?? 60_000);
  while (Date.now() < deadline) {
    if (await isHealthy(config.healthUrl, fetchImpl)) {
      return "started";
    }
    await sleep(500);
  }
  throw new EngineError(`kitesurf did not answer ${config.healthUrl} within ${String((deps.timeoutMs ?? 60_000) / 1000)}s`);
}
