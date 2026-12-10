// This TypeScript file is executed with Bun.
import { mkdir } from "node:fs/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openNodeJsonlStorage } from "@earendil-works/pi-durable/storage/jsonl/node";
import { lock } from "proper-lockfile";
import { DurableTimelineStore, lastWrite } from "./store.ts";
import { EMPTY_BOARD, type Board } from "./tree.ts";

export interface TimelineStore {
  readonly close: () => Promise<void>;
  readonly save: (board: Board) => void;
}

export interface OpenedSidecar {
  readonly board: Board;
  readonly release: () => Promise<void>;
  readonly store: TimelineStore;
  readonly updatedAt: number | undefined;
}

const LOCK_OPTIONS = {
  retries: { factor: 1.5, maxTimeout: 100, minTimeout: 20, retries: 5 },
};

/**
 * Serializes transient sidecar reads/writes per directory within the same process so a /reload
 * sees any in-flight commit from the previous copy without holding a session-long lock.
 */
const QUEUE_KEY: symbol = Symbol.for("dotfiles.timeline.queue");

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

const SILENT_REPORT = (): void => {
  /* TransientTimelineStore awaits flush() and reports failures once. */
};

/** Acquires the sidecar lock only for the duration of one read or commit, then releases it. */
async function withSidecar<Value>(
  directory: string,
  action: (store: DurableTimelineStore) => Promise<Value>,
): Promise<Value> {
  return runSerialized(directory, async () => {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const release = await lock(directory, LOCK_OPTIONS);
    try {
      const storage = await openNodeJsonlStorage(directory, BACKGROUND_CONTEXT, { fsync: true });
      const store = await DurableTimelineStore.open(storage, SILENT_REPORT);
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

/** Timeline writer that locks the sidecar only while committing, never while idle. */
class TransientTimelineStore implements TimelineStore {
  readonly #directory: string;
  readonly #report: (error: unknown) => void;
  #pending: Promise<void> = Promise.resolve();
  #failed = false;
  #closed = false;

  constructor(directory: string, report: (error: unknown) => void) {
    this.#directory = directory;
    this.#report = report;
  }

  save(board: Board): void {
    if (this.#closed || this.#failed) {
      return;
    }
    const snapshot: Board = globalThis.structuredClone(board);
    this.#pending = this.#pending
      .then(async () => {
        if (this.#failed) {
          return;
        }
        await withSidecar(this.#directory, async (store) => {
          store.save(snapshot);
          await store.flush();
        });
      })
      .catch((error: unknown) => {
        this.#failed = true;
        this.#report(error);
      });
  }

  async close(): Promise<void> {
    this.#closed = true;
    await this.#pending;
  }
}

/** Restore this session's tree under a transient lock and release it immediately afterward. */
export async function openTimelineSidecar(
  directory: string,
  report: (error: unknown) => void,
): Promise<OpenedSidecar> {
  const restored = await withSidecar(directory, async (store) => ({
    board: (await store.restore()) ?? EMPTY_BOARD,
    updatedAt: await lastWrite(directory),
  }));
  const store = new TransientTimelineStore(directory, report);
  return {
    board: restored.board,
    release: async () => store.close(),
    store,
    updatedAt: restored.updatedAt,
  };
}
