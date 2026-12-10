// This TypeScript file is executed with Bun.
import { MemoryStorage } from "@earendil-works/pi-durable";
import { openNodeJsonlStorage } from "@earendil-works/pi-durable/storage/jsonl/node";
import { lock } from "proper-lockfile";
import { afterEach, expect, it, vi } from "vitest";
import type { TmuxExtensionHost } from "../index.ts";
import type { CompletionDeliveryContext } from "./delivery.ts";
import { durableTmuxHost } from "./durable-host.ts";

const release = vi.hoisted(() => vi.fn(async () => undefined));
const missingError = (): Error => Object.assign(new Error("missing"), { code: "ENOENT" });
vi.mock("node:fs/promises", () => ({
  mkdir: vi.fn(async () => undefined),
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

interface Fixture {
  readonly context: CompletionDeliveryContext;
  readonly handlers: Map<string, (event: unknown, context?: CompletionDeliveryContext) => unknown>;
  readonly host: TmuxExtensionHost;
  readonly original: TmuxExtensionHost;
}

function createFixture(file: string): Fixture {
  const handlers = new Map<
    string,
    (event: unknown, context?: CompletionDeliveryContext) => unknown
  >();
  const original: TmuxExtensionHost = {
    appendEntry: vi.fn(),
    exec: vi.fn().mockResolvedValue({ code: 0, stdout: "", stderr: "" }),
    on: (name, handler) => {
      handlers.set(name, handler);
    },
    registerCommand: vi.fn(),
    registerTool: vi.fn(),
    sendUserMessage: vi.fn(),
  };
  const context: CompletionDeliveryContext = {
    isIdle: () => true,
    sessionManager: {
      getEntries: () => [],
      getSessionFile: () => file,
      getSessionId: () => "owner",
    },
    ui: { notify: vi.fn(), setStatus: vi.fn() },
  };
  const host = durableTmuxHost(original);
  host.on("session_start", vi.fn());
  host.on("session_shutdown", vi.fn());
  return { context, handlers, host, original };
}

it("warns once and stays quiet on passive events when another process holds the lock", async () => {
  const { context, handlers, host, original } = createFixture("/sessions/locked.jsonl");
  const toolCall = vi.fn();
  const agentSettled = vi.fn();
  host.on("tool_call", toolCall);
  host.on("agent_settled", agentSettled);
  vi.mocked(lock).mockRejectedValueOnce(
    Object.assign(new Error("Lock file is already being held"), { code: "ELOCKED" }),
  );
  await expect(handlers.get("session_start")?.({}, context)).resolves.toBeUndefined();
  expect(context.ui.notify).toHaveBeenCalledWith(
    "Pi Durable tmux unavailable: another Pi process holds this session lock. Close the other session and run /reload or /tmux-tasks to take over.",
    "warning",
  );
  expect(openNodeJsonlStorage).not.toHaveBeenCalled();
  await Promise.all([
    expect(handlers.get("tool_call")?.({}, context)).resolves.toBeUndefined(),
    expect(handlers.get("agent_settled")?.({}, context)).resolves.toBeUndefined(),
  ]);
  expect(toolCall).not.toHaveBeenCalled();
  expect(agentSettled).not.toHaveBeenCalled();
  expect(context.ui.notify).toHaveBeenCalledOnce();
  await expect(host.exec("sh", [])).rejects.toThrow("locked by another Pi process");
  expect(original.exec).not.toHaveBeenCalled();
  await handlers.get("session_shutdown")?.({}, context);
});

it("retries lock acquisition on /tmux-tasks command and recovers once unlocked", async () => {
  const { context, handlers, host, original } = createFixture("/sessions/retry.jsonl");
  const command = vi.fn();
  host.registerCommand?.("tmux-tasks", { description: "test", handler: command });
  const definition =
    original.registerCommand === undefined
      ? undefined
      : vi.mocked(original.registerCommand).mock.calls[0]?.[1];
  const lockHeld = Object.assign(new Error("Lock file is already being held"), { code: "ELOCKED" });
  vi.mocked(lock).mockRejectedValueOnce(lockHeld).mockRejectedValueOnce(lockHeld);
  await handlers.get("session_start")?.({}, context);
  await expect(definition?.handler("status", context)).rejects.toThrow(
    "locked by another Pi process",
  );
  expect(command).not.toHaveBeenCalled();
  expect(context.ui.notify).toHaveBeenCalledOnce();
  await expect(definition?.handler("status", context)).resolves.toBeUndefined();
  expect(command).toHaveBeenCalledOnce();
  await handlers.get("session_shutdown")?.({}, context);
});

it("hands off an in-process session lock on reload before taking a new lock", async () => {
  const firstRelease = vi.fn(async () => undefined);
  const secondRelease = vi.fn(async () => undefined);
  vi.mocked(lock).mockResolvedValueOnce(firstRelease).mockResolvedValueOnce(secondRelease);
  const first = createFixture("/sessions/reload.jsonl");
  const second = createFixture("/sessions/reload.jsonl");
  await first.handlers.get("session_start")?.({}, first.context);
  await second.handlers.get("session_start")?.({}, second.context);
  expect(firstRelease).toHaveBeenCalledOnce();
  expect(secondRelease).not.toHaveBeenCalled();
  await first.handlers.get("session_shutdown")?.({}, first.context);
  expect(secondRelease).not.toHaveBeenCalled();
  await second.handlers.get("session_shutdown")?.({}, second.context);
  expect(secondRelease).toHaveBeenCalledOnce();
});

it("stops spamming passive events after a non-lock startup error", async () => {
  const { context, handlers, host } = createFixture("/sessions/eacces.jsonl");
  const agentSettled = vi.fn();
  host.on("agent_settled", agentSettled);
  vi.mocked(lock).mockRejectedValueOnce(
    Object.assign(new Error("permission denied"), { code: "EACCES" }),
  );
  await expect(handlers.get("session_start")?.({}, context)).rejects.toThrow("permission denied");
  await expect(handlers.get("agent_settled")?.({}, context)).resolves.toBeUndefined();
  expect(agentSettled).not.toHaveBeenCalled();
  await handlers.get("session_shutdown")?.({}, context);
});
