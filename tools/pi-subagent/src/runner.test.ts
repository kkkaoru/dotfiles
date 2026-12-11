// This TypeScript file is executed with Bun.
import { PassThrough } from "node:stream";
import { setTimeout } from "node:timers";
import { expect, it } from "vitest";
import {
  boundChars,
  buildPiSubagentArgs,
  createPiCliRunner,
  DEPTH_ENV_KEY,
  type ProcessSpawner,
  type SpawnedProcessLike,
} from "./runner.ts";

class FakeChild implements SpawnedProcessLike {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  killedSignals: (NodeJS.Signals | undefined)[] = [];
  private readonly closeListeners: ((code: number | null) => void)[] = [];
  private readonly errorListeners: ((error: Error) => void)[] = [];

  once(event: "error", listener: (error: Error) => void): this;
  once(event: "close", listener: (code: number | null) => void): this;
  once(
    event: "error" | "close",
    listener: ((error: Error) => void) | ((code: number | null) => void),
  ): this {
    if (event === "error") {
      this.errorListeners.push(listener as (error: Error) => void);
    } else {
      this.closeListeners.push(listener as (code: number | null) => void);
    }
    return this;
  }

  emitClose(code: number | null): void {
    for (const listener of this.closeListeners.splice(0)) {
      listener(code);
    }
  }

  emitError(error: Error): void {
    for (const listener of this.errorListeners.splice(0)) {
      listener(error);
    }
  }

  kill(signal?: NodeJS.Signals): boolean {
    this.killedSignals.push(signal);
    this.emitClose(null);
    return true;
  }
}

it("builds CLI flags and bounds output characters cleanly", () => {
  const args = buildPiSubagentArgs({
    prompt: "audit auth",
    baseCwd: "/repo",
    readOnly: true,
    model: "openai/gpt-5",
    thinking: "high",
    systemPrompt: "Be terse.",
  });
  expect(args).toEqual([
    "-p",
    "--no-session",
    "--mode",
    "text",
    "--exclude-tools",
    "subagent,ralph",
    "--tools",
    "read,grep,find,ls",
    "--model",
    "openai/gpt-5",
    "--thinking",
    "high",
    "--append-system-prompt",
    "Be terse.",
    "--",
    "audit auth",
  ]);
  expect(boundChars("ok", 10)).toEqual({ text: "ok", truncated: false });
  expect(boundChars("0123456789abcdef", 6)).toEqual({ text: "abcdef", truncated: true });
  const capped = boundChars("a".repeat(40), 25);
  expect(capped.truncated).toBe(true);
  expect(capped.text.startsWith("[output truncated]\n")).toBe(true);
});

it("enforces depth, prompt validation, pre-abort, and concurrency semaphore", async () => {
  const activeChildren: FakeChild[] = [];
  let inFlight = 0;
  let maxObserved = 0;
  const spawner: ProcessSpawner = (_cmd, _args, options) => {
    expect(options.env[DEPTH_ENV_KEY]).toBe("1");
    const child = new FakeChild();
    activeChildren.push(child);
    inFlight += 1;
    maxObserved = Math.max(maxObserved, inFlight);
    setTimeout(() => {
      child.stdout.end("done\n");
      child.stderr.end("");
      inFlight -= 1;
      child.emitClose(0);
    }, 10);
    return child;
  };
  const runner = createPiCliRunner({ maxConcurrent: 1, env: {}, spawner });
  const [first, second] = await Promise.all([
    runner.run({ prompt: "task 1", baseCwd: "/repo", cwd: "sub" }),
    runner.run({ prompt: "task 2", baseCwd: "/repo" }),
  ]);
  expect(maxObserved).toBe(1);
  expect(first.cwd).toBe("/repo/sub");
  expect(second.output).toBe("done");

  await expect(runner.run({ prompt: "  ", baseCwd: "/repo" })).rejects.toThrow(/non-empty string/u);
  const preAborted = new globalThis.AbortController();
  preAborted.abort();
  await expect(
    runner.run({ prompt: "x", baseCwd: "/repo", signal: preAborted.signal }),
  ).rejects.toThrow(/aborted before start/u);

  const deepRunner = createPiCliRunner({ maxDepth: 2, env: { [DEPTH_ENV_KEY]: "2" }, spawner });
  await expect(deepRunner.run({ prompt: "x", baseCwd: "/repo" })).rejects.toThrow(
    /recursion limit/u,
  );
});

it("handles timeout, mid-run abort, spawn error, and default spawner execution", async () => {
  const hangingSpawner: ProcessSpawner = () => new FakeChild();
  const timeoutRunner = createPiCliRunner({
    env: { [DEPTH_ENV_KEY]: "bad" },
    spawner: hangingSpawner,
  });
  const timedOut = await timeoutRunner.run({ prompt: "slow", baseCwd: "/repo", timeoutMs: 100 });
  expect(timedOut.timedOut).toBe(true);

  const abortController = new globalThis.AbortController();
  const abortPromise = timeoutRunner.run({
    prompt: "cancel me",
    baseCwd: "/repo",
    signal: abortController.signal,
  });
  setTimeout(() => abortController.abort(), 15);
  const aborted = await abortPromise;
  expect(aborted.aborted).toBe(true);

  const errorSpawner: ProcessSpawner = () => {
    const child = new FakeChild();
    setTimeout(() => child.emitError(new Error("ENOENT")), 5);
    return child;
  };
  const failingRunner = createPiCliRunner({ env: {}, spawner: errorSpawner });
  await expect(failingRunner.run({ prompt: "boom", baseCwd: "/repo" })).rejects.toThrow(/ENOENT/u);

  // Exercise the real default spawner using /bin/echo cleanly.
  const realRunner = createPiCliRunner({ piBinary: "/bin/echo", env: {} });
  const echoed = await realRunner.run({ prompt: "hello", baseCwd: "/tmp" });
  expect(echoed.exitCode).toBe(0);
  expect(echoed.output).toContain("hello");
});
