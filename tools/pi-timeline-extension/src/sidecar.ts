// This TypeScript file is executed with Bun.
import { mkdir } from "node:fs/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openNodeJsonlStorage } from "@earendil-works/pi-durable/storage/jsonl/node";
import { lock } from "proper-lockfile";
import { DurableTimelineStore, lastWrite } from "./store.ts";
import { EMPTY_BOARD, type Board } from "./tree.ts";

export interface BoardSnapshot {
  readonly board: Board;
  readonly updatedAt: number | undefined;
}

export interface TimelineStore {
  readonly sync: (fallback: Board) => Promise<BoardSnapshot>;
  readonly update: (
    fallback: Board,
    transform: (current: Board) => Board,
  ) => Promise<BoardSnapshot>;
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

const SILENT_REPORT = (): void => {
  /* TransientTimelineStore awaits flush() and reports failures once. */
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

/** Timeline store that locks the sidecar only while reading/committing, never while idle. */
class TransientTimelineStore implements TimelineStore {
  readonly #directory: string;
  readonly #report: (error: unknown) => void;
  #failed = false;
  #closed = false;

  constructor(directory: string, report: (error: unknown) => void) {
    this.#directory = directory;
    this.#report = report;
  }

  async sync(fallback: Board): Promise<BoardSnapshot> {
    if (this.#closed || this.#failed) {
      return { board: fallback, updatedAt: undefined };
    }
    try {
      return await withSidecar(this.#directory, async (store) => ({
        board: (await store.restore()) ?? fallback,
        updatedAt: await lastWrite(this.#directory),
      }));
    } catch (error) {
      this.#failed = true;
      this.#report(error);
      return { board: fallback, updatedAt: undefined };
    }
  }

  async update(fallback: Board, transform: (current: Board) => Board): Promise<BoardSnapshot> {
    if (this.#closed || this.#failed) {
      return { board: transform(fallback), updatedAt: undefined };
    }
    const failure: { error: unknown; raised: boolean } = { error: undefined, raised: false };
    try {
      return await withSidecar(this.#directory, async (store) => {
        const current: Board = (await store.restore()) ?? fallback;
        const next: Board = ((): Board => {
          try {
            return transform(current);
          } catch (error) {
            failure.raised = true;
            failure.error = error;
            throw error;
          }
        })();
        if (next !== current) {
          store.save(globalThis.structuredClone(next));
          await store.flush();
        }
        return { board: next, updatedAt: await lastWrite(this.#directory) };
      });
    } catch (error) {
      if (failure.raised) {
        throw failure.error;
      }
      this.#failed = true;
      this.#report(error);
      return { board: transform(fallback), updatedAt: undefined };
    }
  }

  async close(): Promise<void> {
    this.#closed = true;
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
