import { describe, expect, test, vi } from "vitest";
import { EngineError, type ExecFn, engineConfig, ensureEngine, execCommand, isHealthy } from "./engine.ts";

const okFetch = (async () => ({ ok: true, status: 200 }) as Response) as unknown as typeof fetch;
const badFetch = (async () => ({ ok: false, status: 503 }) as Response) as unknown as typeof fetch;
const throwFetch = (async () => {
  throw new Error("connect ECONNREFUSED");
}) as unknown as typeof fetch;

describe("engineConfig", () => {
  test("defaults to a local engine on 8787", () => {
    expect(engineConfig({})).toEqual({
      cdpUrl: "ws://127.0.0.1:8787/devtools/browser",
      healthUrl: "http://127.0.0.1:8787/health",
      inspectorUrl: "http://127.0.0.1:8787/",
      port: 8787,
    });
  });

  test("follows SLACK_KITESURF_CDP, including its port", () => {
    const config = engineConfig({ SLACK_KITESURF_CDP: "ws://127.0.0.1:9123/devtools/browser" });
    expect(config.healthUrl).toBe("http://127.0.0.1:9123/health");
    expect(config.port).toBe(9123);
  });

  test("uses the default scheme port when the URL names none", () => {
    expect(engineConfig({ SLACK_KITESURF_CDP: "wss://engine.example/devtools/browser" })).toMatchObject({
      healthUrl: "https://engine.example/health",
      port: 443,
    });
    expect(engineConfig({ SLACK_KITESURF_CDP: "ws://engine.example/devtools/browser" }).port).toBe(80);
  });

  test("treats a blank endpoint as unset", () => {
    expect(engineConfig({ SLACK_KITESURF_CDP: "  " }).port).toBe(8787);
  });
});

describe("isHealthy", () => {
  test("is true only for an ok answer", async () => {
    await expect(isHealthy("http://e/health", okFetch)).resolves.toBe(true);
    await expect(isHealthy("http://e/health", badFetch)).resolves.toBe(false);
    await expect(isHealthy("http://e/health", throwFetch)).resolves.toBe(false);
  });
});

describe("ensureEngine", () => {
  const config = engineConfig({});

  test("reports a running engine without starting one", async () => {
    const exec = vi.fn<ExecFn>();
    await expect(ensureEngine(config, { exec, fetchImpl: okFetch })).resolves.toBe("running");
    expect(exec).not.toHaveBeenCalled();
  });

  test("starts the image and waits for health", async () => {
    const exec = vi.fn<ExecFn>(async () => ({ code: 0, stderr: "", stdout: "container" }));
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return { ok: calls > 1, status: 200 } as Response;
    }) as unknown as typeof fetch;
    const logs: string[] = [];
    await expect(
      ensureEngine(config, { exec, fetchImpl, log: (line) => logs.push(line), sleep: async () => undefined }),
    ).resolves.toBe("started");
    expect(exec).toHaveBeenCalledWith([
      "docker",
      "run",
      "--detach",
      "--rm",
      "--name",
      "slack-kitesurf",
      "--publish",
      "127.0.0.1:8787:8787",
      "ghcr.io/cloudflare/kitesurf",
    ]);
    expect(logs[0]).toContain("starting kitesurf");
  });

  test("explains how to start the engine when Docker cannot", async () => {
    const exec = vi.fn<ExecFn>(async () => ({ code: 125, stderr: "daemon not running", stdout: "" }));
    await expect(ensureEngine(config, { exec, fetchImpl: throwFetch })).rejects.toThrow(EngineError);
    await expect(ensureEngine(config, { exec, fetchImpl: throwFetch })).rejects.toThrow(/daemon not running/);
  });

  test("names the container start as the alternative when Docker prints nothing", async () => {
    const exec = vi.fn<ExecFn>(async () => ({ code: 1, stderr: "  ", stdout: "" }));
    await expect(ensureEngine(config, { exec, fetchImpl: throwFetch })).rejects.toThrow(/unknown error/);
  });

  test("gives up when the engine never becomes healthy", async () => {
    const exec = vi.fn<ExecFn>(async () => ({ code: 0, stderr: "", stdout: "" }));
    await expect(
      ensureEngine(config, { exec, fetchImpl: badFetch, sleep: async () => undefined, timeoutMs: 0 }),
    ).rejects.toThrow(/did not answer/);
  });
});

describe("execCommand", () => {
  test("runs a command and collects its output", async () => {
    const result = await execCommand(["sh", "-c", "echo out; echo err 1>&2; exit 3"]);
    expect(result).toEqual({ code: 3, stderr: "err\n", stdout: "out\n" });
  });

  test("reports a missing binary as exit 127", async () => {
    const result = await execCommand(["definitely-not-a-command-xyz"]);
    expect(result.code).toBe(127);
    expect(result.stderr).not.toBe("");
  });
});
