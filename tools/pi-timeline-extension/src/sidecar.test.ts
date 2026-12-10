// This TypeScript file is executed with Bun.
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { lock } from "proper-lockfile";
import { afterEach, expect, test, vi } from "vitest";
import { openTimelineSidecar } from "./sidecar.ts";
import { apply } from "./tool.ts";
import { activeTree, EMPTY_BOARD } from "./tree.ts";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map(async (directory) => {
      await chmod(directory, 0o700).catch(() => null);
      await rm(directory, { force: true, recursive: true });
    }),
  );
});

test("releases the sidecar lock between operations and merges concurrent updates across instances", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pi-timeline-sidecar-"));
  directories.push(root);
  const directory = path.join(root, "session.jsonl.timeline-durable");
  const report = vi.fn();

  const first = await openTimelineSidecar(directory, report);
  const externalRelease = await lock(directory, { retries: 0 });
  await externalRelease();

  const second = await openTimelineSidecar(directory, report);
  const [afterFirst, afterSecond] = await Promise.all([
    first.store.update(first.board, (board) => apply(board, { action: "add", title: "Task A" })),
    second.store.update(second.board, (board) => apply(board, { action: "add", title: "Task B" })),
  ]);
  const syncedFirst = await first.store.sync(afterFirst.board);
  expect(activeTree(afterSecond.board).tasks.map((task) => task.title)).toStrictEqual([
    "Task A",
    "Task B",
  ]);
  expect(activeTree(syncedFirst.board).tasks.map((task) => task.title)).toStrictEqual([
    "Task A",
    "Task B",
  ]);
  await Promise.all([first.release(), second.release()]);
  expect(report).not.toHaveBeenCalled();
});

test("propagates validation errors thrown inside an atomic update", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pi-timeline-sidecar-invalid-"));
  directories.push(root);
  const directory = path.join(root, "session.jsonl.timeline-durable");
  const report = vi.fn();
  const opened = await openTimelineSidecar(directory, report);
  await expect(
    opened.store.update(EMPTY_BOARD, () => {
      throw new Error("bad task");
    }),
  ).rejects.toThrow("bad task");
  await opened.release();
  expect(report).not.toHaveBeenCalled();
});

test("reports a write failure once and skips later sidecar I/O", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pi-timeline-sidecar-"));
  directories.push(root);
  const directory = path.join(root, "session.jsonl.timeline-durable");
  const report = vi.fn();

  const opened = await openTimelineSidecar(directory, report);
  await chmod(directory, 0o500);
  await opened.store.update(EMPTY_BOARD, (board) => apply(board, { action: "add", title: "X" }));
  await opened.release();
  const afterClosedUpdate = await opened.store.update(EMPTY_BOARD, (board) => board);
  const afterClosedSync = await opened.store.sync(EMPTY_BOARD);
  await chmod(directory, 0o700);
  expect(afterClosedUpdate.board).toStrictEqual(EMPTY_BOARD);
  expect(afterClosedSync.board).toStrictEqual(EMPTY_BOARD);
  expect(report).toHaveBeenCalledTimes(1);
});

test("reports a sync failure when the sidecar cannot be locked", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pi-timeline-sidecar-sync-"));
  directories.push(root);
  const directory = path.join(root, "session.jsonl.timeline-durable");
  const report = vi.fn();

  const opened = await openTimelineSidecar(directory, report);
  const externalRelease = await lock(directory, { retries: 0 });
  try {
    const fallback = await opened.store.sync(EMPTY_BOARD);
    expect(fallback.board).toStrictEqual(EMPTY_BOARD);
  } finally {
    await externalRelease();
  }
  await opened.release();
  expect(report).toHaveBeenCalledTimes(1);
});
