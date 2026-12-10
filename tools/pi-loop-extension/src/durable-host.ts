// This TypeScript file is executed with Bun.
import { mkdir } from "node:fs/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { openNodeJsonlStorage } from "@earendil-works/pi-durable/storage/jsonl/node";
import type { LoopExtensionHost } from "../index.ts";
import type { LoopContext } from "./contracts.ts";
import { DurableLoopStore } from "./durable-store.ts";
import { acquireDirectoryLease, isLockHeldError } from "./lock-lease.ts";
import type { Scheduler } from "./scheduler.ts";
import { latestLoopState, LOOP_STATE_ENTRY_TYPE, type LoopRuntimeState } from "./state.ts";

interface DurableHost {
  readonly host: LoopExtensionHost;
  readonly scheduler: Scheduler;
}

const ACTIVE_HOLDERS_KEY: symbol = Symbol.for("dotfiles.loop.active-holders");
const LOCK_HELD_WARNING =
  "Pi Durable loop unavailable: another Pi process holds this session lock. Close the other session and run /reload or /loop to take over." satisfies string;

function holderRegistry(): object {
  const existing: unknown = Reflect.get(globalThis, ACTIVE_HOLDERS_KEY);
  if (existing instanceof Object) {
    return existing;
  }
  const created: object = {};
  Reflect.set(globalThis, ACTIVE_HOLDERS_KEY, created);
  return created;
}

async function releasePreviousHolder(directory: string): Promise<void> {
  const registry: object = holderRegistry();
  const previous: unknown = Reflect.get(registry, directory);
  if (typeof previous !== "function") {
    return;
  }
  Reflect.deleteProperty(registry, directory);
  await Promise.resolve(Reflect.apply(previous, undefined, []));
}

function registerHolder(directory: string, close: () => Promise<void>): void {
  Reflect.set(holderRegistry(), directory, close);
}

function unregisterHolder(directory: string, close: () => Promise<void>): void {
  const registry: object = holderRegistry();
  if (Reflect.get(registry, directory) === close) {
    Reflect.deleteProperty(registry, directory);
  }
}

function restoredContext(context: LoopContext, state: LoopRuntimeState | undefined): LoopContext {
  const entries =
    state === undefined ? [] : [{ type: "custom", customType: LOOP_STATE_ENTRY_TYPE, data: state }];
  const getSessionId = context.sessionManager?.getSessionId?.bind(context.sessionManager);
  return {
    ...context,
    sessionManager: {
      ...(getSessionId === undefined ? {} : { getSessionId }),
      getEntries: () => entries,
    },
  };
}

class DurableSession {
  store: DurableLoopStore | undefined;
  #directory: string | undefined;
  #holder: (() => Promise<void>) | undefined;
  #release: (() => Promise<void>) | undefined;
  #ready: Promise<void> | undefined;
  #stopping: Promise<void> | undefined;
  #lastContext: LoopContext | undefined;
  startHandler: Parameters<LoopExtensionHost["on"]>[1] | undefined;
  shutdownHandler: Parameters<LoopExtensionHost["on"]>[1] | undefined;
  stopped = false;
  #lockHeld = false;
  #lockNotified = false;
  #yielded = false;
  #failed = false;

  assertRunning(): void {
    if (this.stopped) {
      throw new Error("Pi Durable session is stopped.");
    }
  }

  isInactive(): boolean {
    return this.stopped || this.#lockHeld || this.#yielded || this.#failed;
  }

  async ensureReady(context: LoopContext, event?: unknown): Promise<void> {
    this.assertRunning();
    this.#ready ??= this.#initialize(context, event);
    return this.#ready;
  }

  async ensureActiveTurn(context: LoopContext): Promise<void> {
    if (this.stopped || this.#lockHeld || this.#failed) {
      return;
    }
    if (this.#yielded) {
      this.#yielded = false;
    }
    await this.ensureReady(context);
  }

  async ensureCommandReady(context: LoopContext): Promise<void> {
    this.assertRunning();
    if (this.#lockHeld || this.#yielded || this.#failed) {
      this.#lockHeld = false;
      this.#yielded = false;
      this.#failed = false;
    }
    await this.ensureReady(context);
    this.assertRunning();
    this.requireStore();
  }

  async #yieldOwnership(): Promise<void> {
    if (this.stopped || this.#yielded) {
      return;
    }
    this.#yielded = true;
    this.#ready = undefined;
    const context = this.#lastContext;
    try {
      if (context !== undefined) {
        await this.shutdownHandler?.({ type: "session_shutdown", reason: "yield" }, context);
      }
    } finally {
      await this.close();
    }
  }

  async #initialize(context: LoopContext, event: unknown): Promise<void> {
    try {
      const active = await this.open(context);
      await this.startHandler?.(event ?? { type: "session_start", reason: "startup" }, active);
      await this.requireStore().flush();
      this.#lockHeld = false;
      this.#lockNotified = false;
      this.#yielded = false;
      this.#failed = false;
    } catch (error) {
      await this.close();
      this.#ready = undefined;
      if (isLockHeldError(error)) {
        this.#lockHeld = true;
        if (!this.#lockNotified) {
          this.#lockNotified = true;
          context.ui.notify(LOCK_HELD_WARNING, "warning");
        }
        return;
      }
      this.#failed = true;
      throw error;
    }
  }

  async start(context: LoopContext, event: unknown): Promise<void> {
    if (this.#stopping !== undefined) {
      await this.#stopping;
      this.#stopping = undefined;
    }
    this.stopped = false;
    this.#lockHeld = false;
    this.#yielded = false;
    this.#failed = false;
    await this.ensureReady(context, event);
  }

  async stop(handler: () => unknown): Promise<void> {
    this.stopped = true;
    this.#stopping ??= this.#stop(handler);
    await this.#stopping;
  }

  async #stop(handler: () => unknown): Promise<void> {
    try {
      // Initialization errors are already reported by the event that awaited readiness.
      await this.#ready?.catch(() => {
        /* The originating event reports this failure. */
      });
      await handler();
    } finally {
      try {
        await this.close();
      } finally {
        this.#ready = undefined;
        this.#lockHeld = false;
        this.#lockNotified = false;
        this.#yielded = false;
        this.#failed = false;
      }
    }
  }

  requireStore(): DurableLoopStore {
    if (this.store === undefined) {
      throw new Error(
        this.#lockHeld || this.#yielded
          ? "Pi Durable loop session is locked by another Pi process."
          : "Pi Durable loop session is not ready.",
      );
    }
    return this.store;
  }

  wrap(
    event: Parameters<LoopExtensionHost["on"]>[0],
    handler: Parameters<LoopExtensionHost["on"]>[1],
  ): Parameters<LoopExtensionHost["on"]>[1] {
    if (event === "session_start") {
      this.startHandler = handler;
    }
    if (event === "session_shutdown") {
      this.shutdownHandler = handler;
    }
    return async (value, context) => {
      if (event === "session_shutdown") {
        await this.stop(async () => handler(value, context));
        return;
      }
      if (event === "session_start") {
        await this.start(context, value);
        return;
      }
      if (this.isInactive()) {
        return;
      }
      await this.ensureReady(context);
      if (this.isInactive()) {
        return;
      }
      const store = this.requireStore();
      await handler(value, context);
      if (this.store === store) {
        await store.flush();
      }
    };
  }

  async open(context: LoopContext): Promise<LoopContext> {
    await this.close();
    this.#lastContext = context;
    const file: string | undefined = context.sessionManager?.getSessionFile?.();
    const report = (error: unknown): void => {
      context.ui.notify(`Pi Durable loop stopped: ${String(error)}`, "error");
    };
    try {
      this.store = await this.#openStore(file, report);
      const state = await this.store.restore(
        latestLoopState(context.sessionManager?.getEntries() ?? []),
      );
      if (state !== undefined) {
        this.store.save(state);
        await this.store.flush();
      }
      return restoredContext(context, state);
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  async #openStore(
    file: string | undefined,
    report: (error: unknown) => void,
  ): Promise<DurableLoopStore> {
    if (file === undefined) {
      return DurableLoopStore.open(new MemoryStorage(), report);
    }
    const directory = `${file}.loop-durable`;
    await releasePreviousHolder(directory);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const lease = await acquireDirectoryLease({
      directory,
      onCompromised: (error) => this.store?.fail(error),
      onYield: async () => this.#yieldOwnership(),
    });
    this.#release = lease.release;
    const holder = async (): Promise<void> => {
      this.stopped = true;
      await this.close();
    };
    this.#directory = directory;
    this.#holder = holder;
    registerHolder(directory, holder);
    return DurableLoopStore.open(
      await openNodeJsonlStorage(directory, BACKGROUND_CONTEXT, { fsync: true }),
      report,
    );
  }

  async close(): Promise<void> {
    const { store } = this;
    const directory = this.#directory;
    const holder = this.#holder;
    const release = this.#release;
    this.#directory = undefined;
    this.#holder = undefined;
    this.#release = undefined;
    this.store = undefined;
    if (directory !== undefined && holder !== undefined) {
      unregisterHolder(directory, holder);
    }
    try {
      await store?.close();
    } finally {
      await release?.();
    }
  }
}

export function durableHost(original: LoopExtensionHost): DurableHost {
  const session = new DurableSession();
  original.on("before_agent_start", async (_event, context) => {
    await session.ensureActiveTurn(context);
  });
  return {
    scheduler: {
      now: () => Date.now(),
      clearInterval: (cancel) => cancel(),
      setInterval: (callback, interval) => {
        const { scheduler } = session.requireStore();
        if (scheduler === undefined) {
          throw new Error("Pi Durable scheduler is not ready.");
        }
        return scheduler.setInterval(callback, interval);
      },
    },
    host: {
      ...original,
      appendEntry: (customType, data) => {
        const state = latestLoopState([{ type: "custom", customType, data }]);
        if (state === undefined) {
          throw new Error("Invalid loop state write.");
        }
        const snapshot = globalThis.structuredClone(state);
        session.requireStore().save(snapshot, () => original.appendEntry?.(customType, snapshot));
      },
      flush: async () => session.requireStore().flush(),
      cancelDelivery: () => session.store?.cancelDelivery(),
      sendUserMessage: (text, options) =>
        session.requireStore().deliver(() => original.sendUserMessage(text, options)),
      registerCommand: (name, definition) =>
        original.registerCommand(name, {
          ...definition,
          handler: async (args, context) => {
            await session.ensureCommandReady(context);
            await definition.handler(args, context);
          },
        }),
      on: (event, handler) => original.on(event, session.wrap(event, handler)),
    },
  };
}
