// This TypeScript file is executed with Bun.
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { lock } from "proper-lockfile";
import { afterEach, expect, test, vi } from "vitest";
import { EMPTY_LEDGER, type Row } from "./ledger.ts";
import { openLedgerSidecar } from "./sidecar.ts";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map(async (directory) => {
      await chmod(directory, 0o700).catch(() => null);
      await rm(directory, { force: true, recursive: true });
    }),
  );
});

const sampleRow = (at: number, cached: number): Row => ({
  at,
  cached,
  model: "m",
  part: null,
  prompt: 1000,
  wrote: 0,
});

test("merges delta rows across concurrent instances without dropping either side", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pi-cache-sidecar-"));
  directories.push(root);
  const directory = path.join(root, "session.jsonl.cache-durable");
  const report = vi.fn();

  const first = await openLedgerSidecar(directory, report);
  const second = await openLedgerSidecar(directory, report);
  first.store.append(sampleRow(1, 900), EMPTY_LEDGER);
  first.store.append(sampleRow(2, 800), EMPTY_LEDGER);
  second.store.append(sampleRow(3, 700), EMPTY_LEDGER);
  await Promise.all([first.release(), second.release()]);
  await first.release();
  first.store.append(sampleRow(4, 600), EMPTY_LEDGER);

  const reopened = await openLedgerSidecar(directory, report);
  expect(reopened.ledger.rows.map((row) => row.at)).toStrictEqual([1, 3, 2]);
  const synced = await reopened.store.sync(reopened.ledger);
  expect(synced.rows.map((row) => row.at)).toStrictEqual([1, 3, 2]);
  await reopened.release();
  expect(report).not.toHaveBeenCalled();
});

test("reports a sync or write failure once and skips later sidecar I/O", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pi-cache-sidecar-fail-"));
  directories.push(root);
  const directory = path.join(root, "session.jsonl.cache-durable");
  const report = vi.fn();

  const opened = await openLedgerSidecar(directory, report);
  const externalRelease = await lock(directory, { retries: 0 });
  try {
    expect(await opened.store.sync(EMPTY_LEDGER)).toStrictEqual(EMPTY_LEDGER);
  } finally {
    await externalRelease();
  }
  expect(await opened.store.sync(EMPTY_LEDGER)).toStrictEqual(EMPTY_LEDGER);
  opened.store.append(sampleRow(1, 500), EMPTY_LEDGER);
  await opened.release();
  expect(report).toHaveBeenCalledTimes(1);
});

test("reports a write failure on commit and skips queued flushes", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pi-cache-sidecar-chmod-"));
  directories.push(root);
  const directory = path.join(root, "session.jsonl.cache-durable");
  const report = vi.fn();

  const opened = await openLedgerSidecar(directory, report);
  await chmod(directory, 0o500);
  opened.store.append(sampleRow(1, 500), EMPTY_LEDGER);
  opened.store.append(sampleRow(2, 500), EMPTY_LEDGER);
  await opened.release();
  await chmod(directory, 0o700);
  expect(report).toHaveBeenCalledTimes(1);
});
