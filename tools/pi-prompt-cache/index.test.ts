// This TypeScript file is executed with Bun.
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { lock } from "proper-lockfile";
import { afterEach, expect, test, vi } from "vitest";
import promptCacheExtension from "./index.ts";

interface Harness {
  readonly notify: ReturnType<typeof vi.fn>;
  readonly run: (name: string, event: unknown) => Promise<unknown>;
  readonly setStatus: ReturnType<typeof vi.fn>;
  readonly command: (args: string) => Promise<void>;
}

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map(async (dir) => rm(dir, { force: true, recursive: true })),
  );
});

async function start(file?: string): Promise<Harness> {
  const handlers = new Map<
    string,
    (event: unknown, context: ExtensionContext) => Promise<unknown>
  >();
  let command: ((args: string, context: ExtensionContext) => Promise<void>) | undefined;
  promptCacheExtension({
    on: (
      name: string,
      handler: (event: unknown, context: ExtensionContext) => Promise<unknown>,
    ) => {
      handlers.set(name, handler);
    },
    registerCommand: (_name: string, definition: { handler: typeof command }) => {
      command = definition.handler;
    },
  } as unknown as ExtensionAPI);

  const notify = vi.fn();
  const setStatus = vi.fn();
  const context = {
    sessionManager: { getSessionFile: () => file },
    ui: { notify, setStatus },
  } as unknown as ExtensionContext;
  const run = async (name: string, event: unknown): Promise<unknown> =>
    handlers.get(name)?.(event, context);
  await run("session_start", {});
  return {
    command: async (args) => {
      await command?.(args, context);
    },
    notify,
    run,
    setStatus,
  };
}

const request = (messages: readonly unknown[]): { payload: unknown } => ({
  payload: { messages, tools: [{ name: "bash" }] },
});

const answer = (input: number, cacheRead: number, cacheWrite = 0): unknown => ({
  message: { model: "m", role: "assistant", usage: { cacheRead, cacheWrite, input } },
});

test("the footer shows the hit rate of the requests the provider answered", async () => {
  const box = await start();
  await box.run("before_provider_request", request([{ role: "user", content: "a" }]));
  await box.run("message_end", answer(100, 900));
  expect(box.setStatus).toHaveBeenLastCalledWith("prompt-cache", "cache 90%");
});

test("a recomputed prompt names the part that changed", async () => {
  const box = await start();
  await box.run("before_provider_request", request([{ role: "user", content: "a" }]));
  await box.run("message_end", answer(100, 900));
  await box.run(
    "before_provider_request",
    request([
      { role: "user", content: "b" },
      { role: "user", content: "c" },
    ]),
  );
  await box.run("message_end", answer(20_000, 400));
  expect(box.notify).toHaveBeenCalledWith(
    "Cache break: 20400 tokens recomputed after the messages changed.",
    "info",
  );
});

test("a provider that drops an unchanged prefix is reported once", async () => {
  const box = await start();
  await box.run("before_provider_request", request([{ role: "user", content: "a" }]));
  await box.run("message_end", answer(100, 900));
  await box.run(
    "before_provider_request",
    request([
      { role: "user", content: "a" },
      { role: "user", content: "b" },
    ]),
  );
  await box.run("message_end", answer(20_000, 0));
  await box.run("message_end", answer(20_000, 0));
  expect(box.notify).toHaveBeenCalledTimes(1);
  expect(box.notify).toHaveBeenCalledWith(
    "Cache miss: 20000 tokens recomputed although the prefix was unchanged; the provider dropped it.",
    "warning",
  );
});

test("a first request that comes back mostly uncached is not called a drop", async () => {
  const box = await start();
  await box.run("before_provider_request", request([{ role: "user", content: "a" }]));
  await box.run("message_end", answer(16_640, 2240));
  expect(box.notify).not.toHaveBeenCalled();
});

test("a small prompt, a user message and a reply without usage are ignored", async () => {
  const box = await start();
  await box.run("before_provider_request", request([{ role: "user", content: "a" }]));
  await box.run("message_end", { message: { role: "user", usage: { input: 20_000 } } });
  await box.run("message_end", { message: { role: "assistant" } });
  await box.run("message_end", answer(100, 0));
  expect(box.notify).not.toHaveBeenCalled();
  expect(box.setStatus).toHaveBeenLastCalledWith("prompt-cache", "cache 0%");
});

test("the ledger survives a reload of the same session", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "pi-prompt-cache-"));
  directories.push(directory);
  const file = path.join(directory, "session.jsonl");

  const first = await start(file);
  await first.run("before_provider_request", request([{ role: "user", content: "a" }]));
  await first.run("message_end", answer(100, 900));
  await first.run("session_shutdown", {});

  const second = await start(file);
  await second.command("");
  expect(second.notify).toHaveBeenCalledWith(
    "90% cached · 1 requests · 1,000 prompt, 900 cached\nNo large prompt was recomputed.",
    "info",
  );
});

test("a reload reuses the ledger its previous copy still holds", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "pi-prompt-cache-"));
  directories.push(directory);
  const file = path.join(directory, "session.jsonl");

  const first = await start(file);
  await first.run("before_provider_request", request([{ role: "user", content: "a" }]));
  await first.run("message_end", answer(100, 900));

  // A reload evaluates the module again before the previous copy is shut down.
  const second = await start(file);
  expect(second.notify).not.toHaveBeenCalled();
  await second.run("message_end", answer(100, 900));
  expect(second.setStatus).toHaveBeenLastCalledWith("prompt-cache", "cache 90%");

  // The first copy letting go leaves the second one its ledger, and its shutdown frees the lock.
  await first.run("session_shutdown", {});
  await second.run("message_end", answer(100, 900));
  expect(second.setStatus).toHaveBeenLastCalledWith("prompt-cache", "cache 90%");
  await second.run("session_shutdown", {});
});

test("a save that fails is reported to the user", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "pi-prompt-cache-"));
  directories.push(directory);
  const file = path.join(directory, "session.jsonl");
  const box = await start(file);
  await chmod(`${file}.cache-durable`, 0o500);
  await box.run("message_end", answer(100, 900));
  await vi.waitFor(() => {
    expect(box.notify).toHaveBeenCalledWith(
      expect.stringContaining("Prompt cache storage stopped"),
      "error",
    );
  });
  await chmod(`${file}.cache-durable`, 0o700);
  await box.run("session_shutdown", {});
});

test("a reply without a model or a cache write is still measured", async () => {
  const box = await start();
  await box.run("message_end", { message: { role: "assistant", usage: { input: 10 } } });
  expect(box.setStatus).toHaveBeenLastCalledWith("prompt-cache", "cache 0%");
});

test("usage that reports only a cache read still counts as the prompt", async () => {
  const box = await start();
  await box.run("message_end", { message: { role: "assistant", usage: { cacheRead: 50 } } });
  expect(box.setStatus).toHaveBeenLastCalledWith("prompt-cache", "cache 100%");
});

test("a session without a file keeps its ledger in memory", async () => {
  const box = await start();
  await box.command("");
  expect(box.notify).toHaveBeenCalledWith("No request recorded yet.", "info");
});

test("a ledger another pi holds is kept in memory instead of failing every request", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "pi-prompt-cache-"));
  directories.push(directory);
  const file = path.join(directory, "session.jsonl");
  await mkdir(`${file}.cache-durable`, { recursive: true });
  const release = await lock(`${file}.cache-durable`, { retries: 0 });

  const box = await start(file);
  expect(box.notify).toHaveBeenCalledWith(expect.stringContaining("stays in memory"), "warning");
  await box.run("before_provider_request", request([{ role: "user", content: "a" }]));
  await box.run("message_end", answer(100, 900));
  expect(box.setStatus).toHaveBeenLastCalledWith("prompt-cache", "cache 90%");
  // One warning, not one error per event: the failed open is not retried.
  expect(box.notify).toHaveBeenCalledTimes(1);
  await box.run("session_shutdown", {});
  await release();
});

/** A request the way pi sends it: a static system breakpoint and one on the latest message. */
const marked = (last: string): { payload: unknown } => ({
  payload: {
    messages: [{ content: [{ cachePoint: { type: "default" } }, { text: last }], role: "user" }],
    system: [{ cachePoint: { type: "default" } }, { text: "sys" }],
  },
});

test("a breakpoint that moved is not reported as a changed prefix", async () => {
  const box = await start();
  await box.run("before_provider_request", marked("a"));
  await box.run("message_end", answer(100, 900));
  await box.run("before_provider_request", marked("a"));
  // Served from the cache it was written to, so no miss either: only a moved breakpoint was in play.
  await box.run("message_end", answer(20_000, 20_000));
  expect(box.notify).not.toHaveBeenCalled();
});

test("writes nothing reads back turn the breakpoints after the system prompt off", async () => {
  const box = await start();
  const wasted = async (): Promise<void> => {
    await box.run("before_provider_request", marked("a"));
    await box.run("message_end", answer(100, 0, 20_000));
  };
  await wasted();
  await wasted();
  await wasted();
  await wasted();
  expect(box.notify).toHaveBeenCalledWith(
    "Cache writes are not paying off: 80,000 tokens written, 0 read back. Breakpoints after the system prompt are off for this session.",
    "warning",
  );

  const sent = await box.run("before_provider_request", marked("a"));
  expect(sent).toStrictEqual({
    messages: [{ content: [{ text: "a" }], role: "user" }],
    system: [{ cachePoint: { type: "default" } }, { text: "sys" }],
  });

  // The reads are zero by construction now, so no miss is reported for them.
  await box.run("message_end", answer(20_000, 0));
  expect(box.notify).toHaveBeenCalledTimes(1);

  await box.command("");
  expect(box.notify).toHaveBeenLastCalledWith(
    expect.stringContaining("Breakpoints after the system prompt are off for this session"),
    "info",
  );
});

test("a request that is not a body object is sent untouched", async () => {
  const box = await start();
  expect(await box.run("before_provider_request", { payload: { model: "m" } })).toBeUndefined();
});
