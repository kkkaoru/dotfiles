// This TypeScript file is executed with Bun.
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { lock } from "proper-lockfile";
import { afterEach, expect, it, vi } from "vitest";
import type { LoopExtensionHost } from "../index.ts";
import type { LoopContext } from "./contracts.ts";
import { durableHost } from "./durable-host.ts";
import { acquireDirectoryLease, isLockHeldError } from "./lock-lease.ts";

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
  const root = await mkdtemp(path.join(tmpdir(), "pi-loop-lease-"));
  directories.push(root);
  const directory = path.join(root, "session.jsonl.loop-durable");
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
  const root = await mkdtemp(path.join(tmpdir(), "pi-loop-lease-ignore-"));
  directories.push(root);
  const directory = path.join(root, "session.jsonl.loop-durable");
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
  const root = await mkdtemp(path.join(tmpdir(), "pi-loop-lease-stuck-"));
  directories.push(root);
  const directory = path.join(root, "session.jsonl.loop-durable");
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

it("yields durable loop ownership on external takeover claim and reclaims it on the next turn", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pi-loop-yield-"));
  directories.push(root);
  const file = path.join(root, "session.jsonl");
  const handlers = new Map<string, Parameters<LoopExtensionHost["on"]>[1]>();
  const shutdown = vi.fn();
  const bridge = durableHost({
    on: (name, handler) => {
      handlers.set(name, handler);
    },
    registerCommand: vi.fn(),
    registerTool: vi.fn(),
    sendUserMessage: vi.fn(),
  });
  bridge.host.on("session_start", vi.fn());
  bridge.host.on("session_shutdown", shutdown);
  const context: LoopContext = {
    isIdle: () => true,
    sessionManager: { getEntries: () => [], getSessionFile: () => file },
    ui: { notify: vi.fn(), setStatus: vi.fn() },
  };
  await handlers.get("session_start")?.({}, context);
  const rival = await acquireDirectoryLease({
    directory: `${file}.loop-durable`,
    onCompromised: vi.fn(),
    onYield: async () => rival.release(),
  });
  expect(shutdown).toHaveBeenCalledOnce();
  expect(() => bridge.host.sendUserMessage("yielded")).toThrow("locked by another Pi process");
  await handlers.get("before_agent_start")?.({}, context);
  await expect(bridge.host.flush?.()).resolves.toBeUndefined();
  expect(context.ui.notify).not.toHaveBeenCalled();
  await handlers.get("session_shutdown")?.({}, context);
});

it("closes the watcher cleanly if a yield callback rejects", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pi-loop-yield-err-"));
  directories.push(root);
  const directory = path.join(root, "session.jsonl.loop-durable");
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
