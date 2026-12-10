// This TypeScript file is executed with Bun.
import { mkdir } from "node:fs/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openNodeJsonlStorage } from "@earendil-works/pi-durable/storage/jsonl/node";
import { lock } from "proper-lockfile";
import { EMPTY_LEDGER, record, type Ledger, type Row } from "./ledger.ts";
import { DurableLedgerStore, retireOversizedSidecars } from "./store.ts";

export interface LedgerStore {
  readonly append: (row: Row, ledger: Ledger) => void;
  readonly sync: (fallback: Ledger) => Promise<Ledger>;
}

export interface OpenedLedger {
  readonly ledger: Ledger;
  readonly release: () => Promise<void>;
  readonly store: LedgerStore;
}

const COMMIT_INTERVAL_MS = 60_000;
const LOCK_OPTIONS = {
  retries: { factor: 1.5, maxTimeout: 100, minTimeout: 20, retries: 5 },
};
const SILENT_REPORT = (): void => {
  /* TransientLedgerStore awaits flush() and reports failures once. */
};

/**
 * Serializes transient sidecar reads/writes per directory within the same process so a /reload
 * sees any in-flight commit from the previous copy without holding a session-long lock.
 */
const QUEUE_KEY: symbol = Symbol.for("dotfiles.prompt-cache.queue");

function queueRegistry(): object {
  const existing: unknown = Reflect.get(globalThis, QUEUE_KEY);
  if (existing instanceof Object) {
    return existing;
  }
  const created: object = {};
  Reflect.set(globalThis, QUEUE_KEY, created);
  return created;
}

async function runSerialized<Value>(directory: string, work: () => Promise<Value>): Promise<Value> {
  const registry: object = queueRegistry();
  const previous: unknown = Reflect.get(registry, directory);
  const prior: Promise<unknown> = previous instanceof Promise ? previous : Promise.resolve();
  const current: Promise<Value> = prior.then(work);
  const settled: Promise<null> = current.then(
    () => null,
    () => null,
  );
  Reflect.set(registry, directory, settled);
  try {
    return await current;
  } finally {
    if (Reflect.get(registry, directory) === settled) {
      Reflect.deleteProperty(registry, directory);
    }
  }
}

/** Acquires the sidecar lock only for the duration of one read or commit, then releases it. */
async function withSidecar<Value>(
  directory: string,
  action: (store: DurableLedgerStore) => Promise<Value>,
): Promise<Value> {
  return runSerialized(directory, async () => {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const release = await lock(directory, LOCK_OPTIONS);
    try {
      await retireOversizedSidecars(directory);
      const storage = await openNodeJsonlStorage(directory, BACKGROUND_CONTEXT, { fsync: true });
      const store = await DurableLedgerStore.open(storage, SILENT_REPORT);
      try {
        return await action(store);
      } finally {
        await store.close();
      }
    } finally {
      await release();
    }
  });
}

function appendRows(base: Ledger, rows: readonly Row[]): Ledger {
  const merged = { ledger: base };
  for (const row of rows) {
    merged.ledger = record(merged.ledger, row);
  }
  return merged.ledger;
}

/** Throttled ledger writer that merges delta rows under a transient lock, never locking while idle. */
class TransientLedgerStore implements LedgerStore {
  readonly #directory: string;
  readonly #report: (error: unknown) => void;
  #pending: Promise<void> = Promise.resolve();
  #failed = false;
  #closed = false;
  #lastCommit = 0;
  readonly #unsavedRows: Row[] = [];

  constructor(directory: string, report: (error: unknown) => void) {
    this.#directory = directory;
    this.#report = report;
  }

  append(row: Row): void {
    if (this.#closed || this.#failed) {
      return;
    }
    this.#unsavedRows.push(row);
    if (Date.now() - this.#lastCommit < COMMIT_INTERVAL_MS) {
      return;
    }
    this.#enqueueFlush();
  }

  async sync(fallback: Ledger): Promise<Ledger> {
    if (this.#closed || this.#failed) {
      return fallback;
    }
    await this.#pending;
    try {
      const stored = await withSidecar(this.#directory, async (store) => store.restore());
      return appendRows(stored ?? EMPTY_LEDGER, this.#unsavedRows);
    } catch (error) {
      this.#failed = true;
      this.#report(error);
      return fallback;
    }
  }

  async close(): Promise<void> {
    if (this.#closed) {
      return;
    }
    if (this.#unsavedRows.length > 0 && !this.#failed) {
      this.#enqueueFlush();
    }
    this.#closed = true;
    await this.#pending;
  }

  #enqueueFlush(): void {
    const batch: readonly Row[] = this.#unsavedRows.splice(0);
    this.#lastCommit = Date.now();
    this.#pending = this.#pending
      .then(async () => {
        if (this.#failed) {
          return;
        }
        await withSidecar(this.#directory, async (store) => {
          const current: Ledger = (await store.restore()) ?? EMPTY_LEDGER;
          store.save(appendRows(current, batch));
          await store.flush();
        });
      })
      .catch((error: unknown) => {
        this.#failed = true;
        this.#report(error);
      });
  }
}

/** Restore this session's ledger under a transient lock and release it immediately afterward. */
export async function openLedgerSidecar(
  directory: string,
  report: (error: unknown) => void,
): Promise<OpenedLedger> {
  const stored = await withSidecar(directory, async (store) => store.restore());
  const store = new TransientLedgerStore(directory, report);
  return {
    ledger: stored ?? EMPTY_LEDGER,
    release: async () => store.close(),
    store,
  };
}
