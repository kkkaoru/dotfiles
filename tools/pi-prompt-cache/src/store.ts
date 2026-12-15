// This TypeScript file is executed with Bun.
import { readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import {
  createRegistry,
  defineDoc,
  Harness,
  type JsonObject,
  type Storage,
} from "@earendil-works/pi-durable";
import { parseLedger, type Ledger } from "./ledger.ts";

interface LedgerDocument extends JsonObject {
  state: string;
}

const DOCUMENT = defineDoc<LedgerDocument>({
  kind: "dotfiles.prompt-cache",
  version: 1,
  scope: "session",
  initial: () => ({ state: "" }),
  /* Every commit replaces the full serialized ledger, so checkpointing keeps doc-2.jsonl at one line. */
  checkpointWhen: (): boolean => true,
});
const CONTEXT = BACKGROUND_CONTEXT;
/**
 * One commit a minute keeps main.jsonl small and avoids disk chatter on every response; the ledger
 * in memory is what the status line and /cache read.
 */
const COMMIT_INTERVAL_MS = 60_000;
/** A ledger holds 200 rows, so a healthy sidecar is kilobytes. This large is one written before the
 * throttle, which is an out-of-memory crash on open: it is derived accounting, so it starts over. */
const SIDECAR_LIMIT = 32 * 1024 * 1024;

/** Deletes the sidecars of a ledger directory that no longer fit in memory when the session opens. */
export async function retireOversizedSidecars(
  directory: string,
  limit: number = SIDECAR_LIMIT,
): Promise<void> {
  const names = await readdir(directory);
  const paths = names
    .filter((name) => name.endsWith(".jsonl"))
    .map((name) => path.join(directory, name));
  const sizes = await Promise.all(
    paths.map(async (file) => {
      const info = await stat(file);
      return info.size;
    }),
  );
  if (!sizes.some((size) => size > limit)) {
    return;
  }
  // The markers go first: records without a marker are read and then ignored, not corruption.
  const main = paths.find((file) => file.endsWith("main.jsonl"));
  if (main !== undefined) {
    await rm(main, { force: true });
  }
  await Promise.all(paths.map(async (file) => rm(file, { force: true })));
}

/** The request ledger, committed to Pi Durable storage before the next request is measured. */
export class DurableLedgerStore {
  readonly #harness: Harness;
  readonly #report: (error: unknown) => void;
  #pending: Promise<void> = Promise.resolve();
  #failure: Error | undefined;
  #closed = false;
  #lastCommit = 0;
  #unsaved: Ledger | undefined;

  private constructor(harness: Harness, report: (error: unknown) => void) {
    this.#harness = harness;
    this.#report = report;
  }

  static async open(
    storage: Storage,
    report: (error: unknown) => void,
  ): Promise<DurableLedgerStore> {
    const harness = await Harness.open(
      storage,
      { models: createModels(), registry: createRegistry(), onReport: report },
      CONTEXT,
    );
    return new DurableLedgerStore(harness, report);
  }

  async restore(): Promise<Ledger | undefined> {
    const doc = await this.#harness.snapshot(DOCUMENT, CONTEXT);
    if (doc === undefined || doc.state === "") {
      return undefined;
    }
    return parseLedger(doc.state);
  }

  save(ledger: Ledger): void {
    this.#unsaved = ledger;
    if (Date.now() - this.#lastCommit < COMMIT_INTERVAL_MS) {
      return;
    }
    this.#write(ledger);
  }

  #write(ledger: Ledger): void {
    const serialized: string = JSON.stringify(ledger);
    this.#lastCommit = Date.now();
    this.#unsaved = undefined;
    this.#enqueue(async () => {
      await this.#harness.commit(async (tx) => {
        const doc = await tx.doc(DOCUMENT);
        doc.state = serialized;
      }, CONTEXT);
    });
  }

  async flush(): Promise<void> {
    await this.#pending;
    if (this.#failure !== undefined) {
      throw this.#failure;
    }
  }

  async close(): Promise<void> {
    if (this.#closed) {
      return;
    }
    const unsaved = this.#unsaved;
    if (unsaved !== undefined) {
      this.#write(unsaved);
    }
    this.#closed = true;
    try {
      // The failure was already reported; shutting down must not throw it again.
      await this.#pending;
    } finally {
      await this.#harness.close(CONTEXT);
    }
  }

  #enqueue(change: () => Promise<void>): void {
    if (this.#closed) {
      // A save that lands after shutdown cannot be written anywhere; the session is already gone.
      return;
    }
    this.#pending = this.#pending
      .then(async () => {
        if (this.#failure === undefined) {
          await change();
        }
      })
      .catch((error: unknown) => {
        this.#failure = error instanceof Error ? error : new Error(String(error));
        this.#report(error);
      });
  }
}
