// This TypeScript file is executed with Bun.
import { MemoryStorage } from "@earendil-works/pi-durable";
import { openNodeJsonlStorage } from "@earendil-works/pi-durable/storage/jsonl/node";
import { lock } from "proper-lockfile";
import { afterEach, expect, it, vi } from "vitest";
import type { LoopCommandDefinition, LoopExtensionHost } from "../index.ts";
import type { LoopContext } from "./contracts.ts";
import { durableHost } from "./durable-host.ts";

const release = vi.hoisted(() => vi.fn(async () => undefined));
const missingError = (): Error => Object.assign(new Error("missing"), { code: "ENOENT" });
vi.mock("node:fs/promises", () => ({
  mkdir: vi.fn(),
  readFile: vi.fn(async () => {
    throw missingError();
  }),
  rm: vi.fn(async () => undefined),
  writeFile: vi.fn(async () => {
    throw missingError();
  }),
}));
vi.mock("proper-lockfile", () => ({ lock: vi.fn(async () => release) }));
vi.mock("@earendil-works/pi-durable/storage/jsonl/node", () => ({
  openNodeJsonlStorage: vi.fn(async () => new MemoryStorage()),
}));
afterEach(() => {
  vi.clearAllMocks();
});

it("warns once and stays quiet on passive events when another process holds the lock", async () => {
  const handlers = new Map<string, Parameters<LoopExtensionHost["on"]>[1]>();
  const agentEnd = vi.fn();
  const agentSettled = vi.fn();
  const bridge = durableHost({
    on: (name, handler) => {
      handlers.set(name, handler);
    },
    registerCommand: vi.fn(),
    registerTool: vi.fn(),
    sendUserMessage: vi.fn(),
  });
  bridge.host.on("session_start", vi.fn());
  bridge.host.on("agent_end", agentEnd);
  bridge.host.on("agent_settled", agentSettled);
  bridge.host.on("session_shutdown", vi.fn());
  const context: LoopContext = {
    isIdle: () => true,
    sessionManager: { getEntries: () => [], getSessionFile: () => "/sessions/locked.jsonl" },
    ui: { notify: vi.fn(), setStatus: vi.fn() },
  };
  vi.mocked(lock).mockRejectedValueOnce(
    Object.assign(new Error("Lock file is already being held"), { code: "ELOCKED" }),
  );
  await expect(handlers.get("session_start")?.({}, context)).resolves.toBeUndefined();
  expect(context.ui.notify).toHaveBeenCalledWith(
    "Pi Durable loop unavailable: another Pi process holds this session lock. Close the other session and run /reload or /loop to take over.",
    "warning",
  );
  expect(openNodeJsonlStorage).not.toHaveBeenCalled();
  await expect(handlers.get("before_agent_start")?.({}, context)).resolves.toBeUndefined();
  await Promise.all([
    expect(handlers.get("agent_end")?.({}, context)).resolves.toBeUndefined(),
    expect(handlers.get("agent_settled")?.({}, context)).resolves.toBeUndefined(),
  ]);
  expect(agentEnd).not.toHaveBeenCalled();
  expect(agentSettled).not.toHaveBeenCalled();
  expect(context.ui.notify).toHaveBeenCalledOnce();
  expect(() => bridge.host.sendUserMessage("blocked")).toThrow("locked by another Pi process");
  await handlers.get("session_shutdown")?.({}, context);
});

it("retries lock acquisition on /loop command and recovers once the other process exits", async () => {
  const handlers = new Map<string, Parameters<LoopExtensionHost["on"]>[1]>();
  const commands: LoopCommandDefinition[] = [];
  const command = vi.fn();
  const bridge = durableHost({
    on: (name, handler) => {
      handlers.set(name, handler);
    },
    registerCommand: (_name, definition) => {
      commands.push(definition);
    },
    registerTool: vi.fn(),
    sendUserMessage: vi.fn(),
  });
  bridge.host.registerCommand("loop", {
    description: "test",
    getArgumentCompletions: () => null,
    handler: command,
  });
  bridge.host.on("session_start", vi.fn());
  bridge.host.on("session_shutdown", vi.fn());
  const context: LoopContext = {
    isIdle: () => true,
    sessionManager: { getEntries: () => [], getSessionFile: () => "/sessions/retry.jsonl" },
    ui: { notify: vi.fn(), setStatus: vi.fn() },
  };
  const lockHeld = Object.assign(new Error("Lock file is already being held"), { code: "ELOCKED" });
  vi.mocked(lock).mockRejectedValueOnce(lockHeld).mockRejectedValueOnce(lockHeld);
  await handlers.get("session_start")?.({}, context);
  await expect(commands[0]?.handler("list", context)).rejects.toThrow(
    "locked by another Pi process",
  );
  expect(command).not.toHaveBeenCalled();
  expect(context.ui.notify).toHaveBeenCalledOnce();
  await expect(commands[0]?.handler("list", context)).resolves.toBeUndefined();
  expect(command).toHaveBeenCalledOnce();
  await handlers.get("session_shutdown")?.({}, context);
});

it("hands off an in-process session lock on reload before taking a new lock", async () => {
  const firstRelease = vi.fn(async () => undefined);
  const secondRelease = vi.fn(async () => undefined);
  vi.mocked(lock).mockResolvedValueOnce(firstRelease).mockResolvedValueOnce(secondRelease);
  const firstHandlers = new Map<string, Parameters<LoopExtensionHost["on"]>[1]>();
  const secondHandlers = new Map<string, Parameters<LoopExtensionHost["on"]>[1]>();
  const first = durableHost({
    on: (name, handler) => {
      firstHandlers.set(name, handler);
    },
    registerCommand: vi.fn(),
    registerTool: vi.fn(),
    sendUserMessage: vi.fn(),
  });
  const second = durableHost({
    on: (name, handler) => {
      secondHandlers.set(name, handler);
    },
    registerCommand: vi.fn(),
    registerTool: vi.fn(),
    sendUserMessage: vi.fn(),
  });
  first.host.on("session_start", vi.fn());
  first.host.on("session_shutdown", vi.fn());
  second.host.on("session_start", vi.fn());
  second.host.on("session_shutdown", vi.fn());
  const context: LoopContext = {
    isIdle: () => true,
    sessionManager: { getEntries: () => [], getSessionFile: () => "/sessions/reload.jsonl" },
    ui: { notify: vi.fn(), setStatus: vi.fn() },
  };
  await firstHandlers.get("session_start")?.({}, context);
  await secondHandlers.get("session_start")?.({}, context);
  expect(firstRelease).toHaveBeenCalledOnce();
  expect(secondRelease).not.toHaveBeenCalled();
  await firstHandlers.get("session_shutdown")?.({}, context);
  expect(secondRelease).not.toHaveBeenCalled();
  await secondHandlers.get("session_shutdown")?.({}, context);
  expect(secondRelease).toHaveBeenCalledOnce();
});

it("stops spamming passive events after a non-lock startup error", async () => {
  const handlers = new Map<string, Parameters<LoopExtensionHost["on"]>[1]>();
  const agentEnd = vi.fn();
  const bridge = durableHost({
    on: (name, handler) => {
      handlers.set(name, handler);
    },
    registerCommand: vi.fn(),
    registerTool: vi.fn(),
    sendUserMessage: vi.fn(),
  });
  bridge.host.on("session_start", vi.fn());
  bridge.host.on("agent_end", agentEnd);
  bridge.host.on("session_shutdown", vi.fn());
  const context: LoopContext = {
    isIdle: () => true,
    sessionManager: { getEntries: () => [], getSessionFile: () => "/sessions/eacces.jsonl" },
    ui: { notify: vi.fn(), setStatus: vi.fn() },
  };
  vi.mocked(lock).mockRejectedValueOnce(
    Object.assign(new Error("permission denied"), { code: "EACCES" }),
  );
  await expect(handlers.get("session_start")?.({}, context)).rejects.toThrow("permission denied");
  await expect(handlers.get("before_agent_start")?.({}, context)).resolves.toBeUndefined();
  await expect(handlers.get("agent_end")?.({}, context)).resolves.toBeUndefined();
  expect(agentEnd).not.toHaveBeenCalled();
  await handlers.get("session_shutdown")?.({}, context);
});
