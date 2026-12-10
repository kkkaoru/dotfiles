// This TypeScript file is executed with Bun.
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { lock } from "proper-lockfile";
import { Type } from "typebox";
import { afterEach, expect, it, vi } from "vitest";
import type { TmuxExtensionHost } from "../index.ts";
import type { CompletionDeliveryContext } from "./delivery.ts";
import { durableTmuxHost } from "./durable-host.ts";
import { acquireDirectoryLease, isLockHeldError } from "./lock-lease.ts";
import { createTmuxLaunch } from "./tmux.ts";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map(async (directory) => {
      await chmod(directory, 0o700).catch(() => null);
      await rm(directory, { force: true, recursive: true });
    }),
  );
});

it("cooperatively hands over a live lock to a newer requester without errors", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pi-tmux-lease-"));
  directories.push(root);
  const directory = path.join(root, "session.jsonl.tmux-durable");
  await mkdir(directory, { recursive: true, mode: 0o700 });

  const yielded = vi.fn();
  const holder: { release?: () => Promise<void> } = {};
  const first = await acquireDirectoryLease({
    directory,
    onCompromised: vi.fn(),
    onYield: async () => {
      yielded();
      await holder.release?.();
    },
  });
  holder.release = first.release;

  const second = await acquireDirectoryLease({
    directory,
    onCompromised: vi.fn(),
    onYield: vi.fn(async () => undefined),
  });
  expect(yielded).toHaveBeenCalledOnce();
  await second.release();
});

it("ignores unrelated sibling files and empty claims while watching", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pi-tmux-lease-ignore-"));
  directories.push(root);
  const directory = path.join(root, "session.jsonl.tmux-durable");
  await mkdir(directory, { recursive: true, mode: 0o700 });

  const yielded = vi.fn(async () => undefined);
  const lease = await acquireDirectoryLease({
    directory,
    onCompromised: vi.fn(),
    onYield: yielded,
  });
  await writeFile(path.join(root, "other.txt"), "ignore", "utf8");
  await writeFile(`${directory}.takeover`, "   ", "utf8");
  await new Promise((resolve) => {
    globalThis.setTimeout(resolve, 150);
  });
  await rm(`${directory}.takeover`, { force: true });
  await new Promise((resolve) => {
    globalThis.setTimeout(resolve, 150);
  });
  expect(yielded).not.toHaveBeenCalled();
  await lease.release();
});

it("reports ELOCKED when an external non-yielding holder keeps the lock", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pi-tmux-lease-stuck-"));
  directories.push(root);
  const directory = path.join(root, "session.jsonl.tmux-durable");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const externalRelease = await lock(directory, { retries: 0 });
  try {
    await expect(
      acquireDirectoryLease({
        directory,
        onCompromised: vi.fn(),
        onYield: vi.fn(async () => undefined),
      }),
    ).rejects.toThrow("Lock file is already being held");
  } finally {
    await externalRelease();
  }
  const heldError = Object.assign(new Error("held"), { code: "ELOCKED" });
  expect(isLockHeldError(heldError)).toBe(true);
  expect(isLockHeldError(new Error("other"))).toBe(false);
});

it("yields durable tmux ownership on external takeover claim and reclaims it on agent_start", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pi-tmux-yield-"));
  directories.push(root);
  const file = path.join(root, "session.jsonl");
  const handlers = new Map<
    string,
    (event: unknown, context?: CompletionDeliveryContext) => unknown
  >();
  const shutdown = vi.fn();
  const original: TmuxExtensionHost = {
    appendEntry: vi.fn(),
    exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
    on: (name, handler) => {
      handlers.set(name, handler);
    },
    registerCommand: vi.fn(),
    registerTool: vi.fn(),
    sendUserMessage: vi.fn(),
  };
  const host = durableTmuxHost(original);
  host.on("session_start", vi.fn());
  host.on("agent_start", vi.fn());
  host.on("session_shutdown", shutdown);
  const context: CompletionDeliveryContext = {
    isIdle: () => true,
    sessionManager: {
      getEntries: () => [],
      getSessionFile: () => file,
      getSessionId: () => "owner",
    },
    ui: { notify: vi.fn(), setStatus: vi.fn() },
  };
  await handlers.get("session_start")?.({}, context);
  const rival = await acquireDirectoryLease({
    directory: `${file}.tmux-durable`,
    onCompromised: vi.fn(),
    onYield: async () => rival.release(),
  });
  expect(shutdown).toHaveBeenCalledOnce();
  await expect(host.exec("sh", [])).rejects.toThrow("locked by another Pi process");
  await handlers.get("agent_start")?.({}, context);
  await expect(host.flush?.()).resolves.toBeUndefined();
  expect(context.ui.notify).not.toHaveBeenCalled();
  await handlers.get("session_shutdown")?.({}, context);
});

it("reclaims durable tmux ownership when a registered tool runs after yielding", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pi-tmux-tool-reclaim-"));
  directories.push(root);
  const file = path.join(root, "session.jsonl");
  const handlers = new Map<
    string,
    (event: unknown, context?: CompletionDeliveryContext) => unknown
  >();
  const original: TmuxExtensionHost = {
    appendEntry: vi.fn(),
    exec: vi.fn(async () => ({ code: 0, stderr: "", stdout: "" })),
    on: (name, handler) => {
      handlers.set(name, handler);
    },
    registerCommand: vi.fn(),
    registerTool: vi.fn(),
    sendUserMessage: vi.fn(),
  };
  const host = durableTmuxHost(original);
  host.on("session_start", vi.fn());
  host.on("session_shutdown", vi.fn());
  const launch = createTmuxLaunch({
    command: "echo ok",
    id: 1,
    namespace: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  });
  const content: readonly [{ readonly text: string; readonly type: "text" }] = [
    { text: "ok", type: "text" },
  ];
  const toolExecute = vi.fn(async () => ({
    content,
    details: launch,
  }));
  host.registerTool({
    description: "test",
    executionMode: "parallel",
    execute: toolExecute,
    label: "Test",
    name: "tmux_exec",
    parameters: Type.Object({}),
    promptGuidelines: [],
    promptSnippet: "test",
  });
  const context: CompletionDeliveryContext = {
    isIdle: () => true,
    sessionManager: {
      getEntries: () => [],
      getSessionFile: () => file,
      getSessionId: () => "owner",
    },
    ui: { notify: vi.fn(), setStatus: vi.fn() },
  };
  await handlers.get("session_start")?.({}, context);
  const rival = await acquireDirectoryLease({
    directory: `${file}.tmux-durable`,
    onCompromised: vi.fn(),
    onYield: async () => rival.release(),
  });
  const registeredTool = vi.mocked(original.registerTool).mock.calls[0]?.[0];
  await registeredTool?.execute("id", {}, undefined);
  expect(toolExecute).toHaveBeenCalledOnce();
  await expect(host.flush?.()).resolves.toBeUndefined();
  await handlers.get("session_shutdown")?.({}, context);
});

it("closes the watcher cleanly if a yield callback rejects", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pi-tmux-yield-err-"));
  directories.push(root);
  const directory = path.join(root, "session.jsonl.tmux-durable");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const failed = vi.fn(async () => {
    throw new Error("yield failed");
  });
  const lease = await acquireDirectoryLease({
    directory,
    onCompromised: vi.fn(),
    onYield: failed,
  });
  await writeFile(`${directory}.takeover`, "other-owner", "utf8");
  await vi.waitFor(() => {
    expect(failed).toHaveBeenCalledOnce();
  });
  await lease.release();
});
