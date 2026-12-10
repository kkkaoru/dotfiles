// This TypeScript file is executed with Bun.
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { lock } from "proper-lockfile";
import { afterEach, expect, test, vi } from "vitest";
import { openTimelineSidecar } from "./sidecar.ts";
import { EMPTY_BOARD } from "./tree.ts";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map(async (directory) => {
      await chmod(directory, 0o700).catch(() => null);
      await rm(directory, { force: true, recursive: true });
    }),
  );
});

test("releases the sidecar lock between operations so another session can open immediately", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pi-timeline-sidecar-"));
  directories.push(root);
  const directory = path.join(root, "session.jsonl.timeline-durable");
  const report = vi.fn();

  const first = await openTimelineSidecar(directory, report);
  const externalRelease = await lock(directory, { retries: 0 });
  await externalRelease();

  const second = await openTimelineSidecar(directory, report);
  first.store.save(EMPTY_BOARD);
  second.store.save(EMPTY_BOARD);
  await Promise.all([first.release(), second.release()]);
  first.store.save(EMPTY_BOARD);
  expect(report).not.toHaveBeenCalled();
});

test("reports a write failure once and skips queued and later saves", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pi-timeline-sidecar-"));
  directories.push(root);
  const directory = path.join(root, "session.jsonl.timeline-durable");
  const report = vi.fn();

  const opened = await openTimelineSidecar(directory, report);
  await chmod(directory, 0o500);
  opened.store.save(EMPTY_BOARD);
  opened.store.save(EMPTY_BOARD);
  await opened.release();
  await chmod(directory, 0o700);
  opened.store.save(EMPTY_BOARD);
  expect(report).toHaveBeenCalledTimes(1);
});
