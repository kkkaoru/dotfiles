// This TypeScript file is executed with Bun.
import { mkdir } from "node:fs/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { openNodeJsonlStorage } from "@earendil-works/pi-durable/storage/jsonl/node";
import { lock } from "proper-lockfile";
import { changedPart, fingerprint, type Fingerprint, type Part } from "./src/fingerprint.ts";
import {
  EMPTY_LEDGER,
  isMiss,
  record,
  renderLedger,
  statusText,
  type Ledger,
  type Row,
} from "./src/ledger.ts";
import { withoutCacheMarkers, withoutMessageBreakpoints } from "./src/markers.ts";
import { wasteText, writesWasted } from "./src/premium.ts";
import { DurableLedgerStore, retireOversizedSidecars } from "./src/store.ts";

const STATUS_KEY = "prompt-cache";
const COMMIT_INTERVAL_MS = 60_000;
const LOCK_OPTIONS = {
  retries: { factor: 1.5, maxTimeout: 100, minTimeout: 20, retries: 5 },
};

interface LedgerStore {
  readonly close: () => Promise<void>;
  readonly save: (ledger: Ledger) => void;
}

interface Opened {
  readonly ledger: Ledger;
  readonly release: () => Promise<void>;
  readonly store: LedgerStore;
}

interface Session extends Opened {
  ledger: Ledger;
  /** The last request's prefix, so the next one can be compared with it. */
  previous: Fingerprint | undefined;
  /** Set by a request whose prefix changed: the answer to it is the recomputed prompt. */
  pending: Part;
  /** Whether a miss with an unchanged prefix was already reported in this session. */
  reported: boolean;
  /** Whether the previous request reported cached tokens, so losing them is a drop. */
  warm: boolean;
  /** Whether the provider stopped reading back what it was paid to write, so nothing is marked. */
  stopped: boolean;
}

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

const SILENT_REPORT = (): void => {
  /* TransientLedgerStore awaits flush() and reports failures once. */
};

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

/** Throttled ledger writer that locks the sidecar only while committing, never while idle. */
class TransientLedgerStore implements LedgerStore {
  readonly #directory: string;
  readonly #report: (error: unknown) => void;
  #pending: Promise<void> = Promise.resolve();
  #failed = false;
  #closed = false;
  #lastCommit = 0;
  #unsaved: Ledger | undefined;

  constructor(directory: string, report: (error: unknown) => void) {
    this.#directory = directory;
    this.#report = report;
  }

  save(ledger: Ledger): void {
    if (this.#closed || this.#failed) {
      return;
    }
    this.#unsaved = ledger;
    if (Date.now() - this.#lastCommit < COMMIT_INTERVAL_MS) {
      return;
    }
    this.#enqueueWrite(ledger);
  }

  async close(): Promise<void> {
    if (this.#closed) {
      return;
    }
    const unsaved = this.#unsaved;
    if (unsaved !== undefined && !this.#failed) {
      this.#enqueueWrite(unsaved);
    }
    this.#closed = true;
    await this.#pending;
  }

  #enqueueWrite(ledger: Ledger): void {
    this.#lastCommit = Date.now();
    this.#unsaved = undefined;
    this.#pending = this.#pending
      .then(async () => {
        if (this.#failed) {
          return;
        }
        await withSidecar(this.#directory, async (store) => {
          store.save(ledger);
          await store.flush();
        });
      })
      .catch((error: unknown) => {
        this.#failed = true;
        this.#report(error);
      });
  }
}

interface Usage {
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
  readonly input?: number;
}

interface AssistantMessage {
  readonly model?: string;
  readonly role?: string;
  readonly usage?: Usage;
}

function reportWith(context: ExtensionContext): (error: unknown) => void {
  return (error): void => {
    context.ui.notify(`Prompt cache storage stopped: ${String(error)}`, "error");
  };
}

async function openStore(context: ExtensionContext): Promise<Opened> {
  const file: string | undefined = context.sessionManager.getSessionFile();
  const report = reportWith(context);
  const inMemory = async (): Promise<Opened> => {
    const store = await DurableLedgerStore.open(new MemoryStorage(), report);
    return { ledger: EMPTY_LEDGER, release: async () => store.close(), store };
  };
  if (file === undefined) {
    return inMemory();
  }
  // The sidecar stays with the session file, so a resumed session keeps its own hit rate.
  const directory = `${file}.cache-durable`;
  try {
    const stored = await withSidecar(directory, async (store) => store.restore());
    const store = new TransientLedgerStore(directory, report);
    return {
      ledger: stored ?? EMPTY_LEDGER,
      release: async () => store.close(),
      store,
    };
  } catch (error) {
    // Another process holds an incompatible lock, or the sidecar cannot be opened. Keeping the
    // Ledger in memory beats failing every request.
    context.ui.notify(
      `Prompt cache: this session's ledger stays in memory (${String(error)}).`,
      "warning",
    );
    return inMemory();
  }
}

function rowOf(message: AssistantMessage, part: Part, at: number): Row | undefined {
  const { usage } = message;
  if (usage === undefined) {
    return undefined;
  }
  const prompt = (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
  return {
    at,
    cached: usage.cacheRead ?? 0,
    model: message.model ?? "",
    part,
    prompt,
    wrote: usage.cacheWrite ?? 0,
  };
}

async function open(context: ExtensionContext): Promise<Session> {
  const opened = await openStore(context);
  return {
    ...opened,
    pending: null,
    previous: undefined,
    reported: false,
    stopped: false,
    warm: false,
  };
}

function noticeFor(rows: readonly Row[]): string | undefined {
  return writesWasted(rows)
    ? `Cache writes are not paying off: ${wasteText(rows)}. Breakpoints after the system prompt are off for this session.`
    : undefined;
}

/** Names the prompt the provider recomputed, and why, when it was large enough to cost something. */
function reportMiss(active: Session, context: ExtensionContext, row: Row, warm: boolean): void {
  if (!isMiss(row)) {
    return;
  }
  if (row.part !== null) {
    context.ui.notify(
      `Cache break: ${String(row.prompt)} tokens recomputed after the ${row.part} changed.`,
      "info",
    );
    return;
  }
  if (warm && !active.reported) {
    active.reported = true;
    context.ui.notify(
      `Cache miss: ${String(row.prompt)} tokens recomputed although the prefix was unchanged; the provider dropped it.`,
      "warning",
    );
  }
}

/** Records one answer, and names the cost that was paid for nothing the first time it happens. */
function measure(active: Session, context: ExtensionContext, message: AssistantMessage): void {
  const row = rowOf(message, active.pending, Date.now());
  if (row === undefined) {
    return;
  }
  active.pending = null;
  // Nothing is dropped when no earlier reply was cached: an uncached prefix is then just cold.
  const { warm } = active;
  active.warm = row.cached > 0;
  active.ledger = record(active.ledger, row);
  active.store.save(active.ledger);
  context.ui.setStatus(STATUS_KEY, statusText(active.ledger));
  if (active.stopped) {
    return;
  }
  // A cache write is billed above the input price, so writes nothing reads back are pure loss.
  const notice = noticeFor(active.ledger.rows);
  if (notice !== undefined) {
    active.stopped = true;
    context.ui.notify(notice, "warning");
    return;
  }
  reportMiss(active, context, row, warm);
}

export default function promptCacheExtension(pi: ExtensionAPI): void {
  let session: Session | null = null;
  // Events can overlap, and a second lock() would fail against the first, so they share one open.
  let opening: Promise<Session> | null = null;

  const close = async (): Promise<void> => {
    // An open still in flight would otherwise assign a session after its lock was never released.
    try {
      await opening;
    } catch {
      // An open that failed has no store to close.
    }
    const closing = session;
    session = null;
    await closing?.release();
  };

  const ensure = async (context: ExtensionContext): Promise<Session> => {
    if (session !== null) {
      return session;
    }
    opening ??= open(context).finally(() => {
      opening = null;
    });
    session = await opening;
    return session;
  };

  pi.on("session_start", async (_event, context) => {
    await close();
    const active = await ensure(context);
    context.ui.setStatus(STATUS_KEY, statusText(active.ledger));
  });

  pi.on("before_provider_request", async (event, context) => {
    const active = await ensure(context);
    // The breakpoints are compared away: one that moved is not a prefix the provider had to recompute.
    const current = fingerprint(withoutCacheMarkers(event.payload));
    active.pending = active.previous === undefined ? null : changedPart(active.previous, current);
    active.previous = current;
    return active.stopped ? withoutMessageBreakpoints(event.payload) : undefined;
  });

  pi.on("message_end", async (event, context) => {
    const message = event.message as AssistantMessage;
    if (message.role !== "assistant") {
      return;
    }
    measure(await ensure(context), context, message);
  });

  pi.registerCommand("cache", {
    description: "Show this session's prompt cache hit rate and the prompts that were recomputed",
    handler: async (_args, context) => {
      const active = await ensure(context);
      const lines = renderLedger(active.ledger);
      if (active.stopped) {
        lines.push(
          "Breakpoints after the system prompt are off for this session: the writes were never read back.",
        );
      }
      context.ui.notify(lines.join("\n"), "info");
    },
  });

  pi.on("session_shutdown", async () => {
    await close();
  });
}
