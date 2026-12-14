// This TypeScript file is executed with Bun.
import { mkdir } from "node:fs/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { openNodeJsonlStorage } from "@earendil-works/pi-durable/storage/jsonl/node";
import type { TmuxExtensionHost } from "../index.ts";
import type { CompletionDeliveryContext } from "./delivery.ts";
import { DurableTmuxState } from "./durable-state.ts";
import { acquireDirectoryLease, isLockHeldError } from "./lock-lease.ts";
import { TMUX_SESSION_ENTRY_TYPE, TMUX_COMPLETED_ENTRY_TYPE } from "./persistence.ts";
import { SessionEntryLog } from "./session-entry-log.ts";

const LOCK_HELD_WARNING =
  "Pi Durable tmux unavailable: another Pi process holds this session lock. Close the other session and run /reload or /tmux-tasks to take over." satisfies string;

function requireContext(context: CompletionDeliveryContext | undefined): CompletionDeliveryContext {
  if (context === undefined) {
    throw new Error("Missing Pi tmux session context");
  }
  return context;
}

class DurableSession {
  state: DurableTmuxState | undefined;
  readonly pending = new Set<string>();
  #release: (() => Promise<void>) | undefined;
  #ready: Promise<void> | undefined;
  #stopping: Promise<void> | undefined;
  #lastContext: CompletionDeliveryContext | undefined;
  startHandler: Parameters<TmuxExtensionHost["on"]>[1] | undefined;
  shutdownHandler: Parameters<TmuxExtensionHost["on"]>[1] | undefined;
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

  async ensureReady(context: CompletionDeliveryContext, event?: unknown): Promise<void> {
    this.assertRunning();
    this.#lastContext = context;
    this.#ready ??= this.#initialize(context, event);
    return this.#ready;
  }

  async ensureCommandReady(context: CompletionDeliveryContext): Promise<DurableTmuxState> {
    this.assertRunning();
    if (this.#lockHeld || this.#yielded || this.#failed) {
      this.#lockHeld = false;
      this.#yielded = false;
      this.#failed = false;
    }
    await this.ensureReady(context);
    this.assertRunning();
    return this.requireState();
  }

  async ensureToolReady(): Promise<void> {
    if ((this.#lockHeld || this.#yielded) && this.#lastContext !== undefined && !this.stopped) {
      await this.ensureCommandReady(this.#lastContext);
    }
  }

  async #yieldOwnership(): Promise<void> {
    if (this.stopped || this.#yielded) {
      return;
    }
    this.#yielded = true;
    this.#ready = undefined;
    try {
      await this.shutdownHandler?.({ type: "session_shutdown", reason: "yield" });
    } finally {
      await this.close();
    }
  }

  async #initialize(context: CompletionDeliveryContext, event: unknown): Promise<void> {
    try {
      const active = await this.open(context);
      await this.startHandler?.(event ?? { type: "session_start", reason: "startup" }, active);
      await this.requireState().flush();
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

  async start(context: CompletionDeliveryContext, event: unknown): Promise<void> {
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

  requireState(): DurableTmuxState {
    if (this.state === undefined) {
      throw new Error(
        this.#lockHeld || this.#yielded
          ? "Pi Durable tmux session is locked by another Pi process."
          : "Pi Durable tmux session is not ready",
      );
    }
    this.state.assertHealthy();
    return this.state;
  }

  async #runEvent(
    event: Parameters<TmuxExtensionHost["on"]>[0],
    handler: Parameters<TmuxExtensionHost["on"]>[1],
    value: unknown,
    context: CompletionDeliveryContext | undefined,
  ): Promise<unknown> {
    if (event === "agent_start" && this.#yielded && !this.stopped) {
      this.#yielded = false;
    }
    if (this.isInactive()) {
      return undefined;
    }
    const activeContext = requireContext(context);
    await this.ensureReady(activeContext);
    if (this.isInactive()) {
      return undefined;
    }
    const state = this.requireState();
    const result: unknown = await handler(value, activeContext);
    if (this.state === state) {
      await state.flush();
    }
    return result;
  }

  wrap(
    event: Parameters<TmuxExtensionHost["on"]>[0],
    handler: Parameters<TmuxExtensionHost["on"]>[1],
  ): Parameters<TmuxExtensionHost["on"]>[1] {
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
        await this.start(requireContext(context), value);
        return;
      }
      return this.#runEvent(event, handler, value, context);
    };
  }

  async open(context: CompletionDeliveryContext): Promise<CompletionDeliveryContext> {
    await this.close();
    const { sessionManager } = context;
    if (sessionManager === undefined) {
      throw new Error("A Pi session is required for tmux ownership");
    }
    const report = (error: unknown): void =>
      context.ui.notify(`Pi Durable tmux stopped: ${String(error)}`, "error");
    try {
      const file = sessionManager.getSessionFile?.();
      this.state = await this.#openState(file, report);
      const entries = await this.state.restore(sessionManager.getEntries());
      return {
        ...context,
        sessionManager: {
          getEntries: () => entries,
          getSessionId: () => sessionManager.getSessionId(),
        },
      };
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  async #openState(
    file: string | undefined,
    report: (error: unknown) => void,
  ): Promise<DurableTmuxState> {
    if (file === undefined) {
      return DurableTmuxState.open(new MemoryStorage(), report);
    }
    const directory = `${file}.tmux-durable`;
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const lease = await acquireDirectoryLease({
      directory,
      onCompromised: (error) => this.state?.fail(error),
      onReplace: async () => {
        this.stopped = true;
        await this.close();
      },
      onYield: async () => this.#yieldOwnership(),
    });
    this.#release = lease.release;
    return DurableTmuxState.open(
      await openNodeJsonlStorage(directory, BACKGROUND_CONTEXT, { fsync: true }),
      report,
    );
  }

  async close(): Promise<void> {
    const { state } = this;
    const release = this.#release;
    this.#release = undefined;
    this.state = undefined;
    this.pending.clear();
    try {
      await state?.close();
    } finally {
      await release?.();
    }
  }
}

export function durableTmuxHost(original: TmuxExtensionHost): TmuxExtensionHost {
  const session = new DurableSession();
  const entryLog = new SessionEntryLog(() => session.requireState(), original.appendEntry);
  const persist = (type: string, data: unknown): void => {
    entryLog.write(type, data);
  };
  return {
    ...original,
    appendEntry: persist,
    flush: async () => session.requireState().flush(),
    prepareLaunch: async (launch) => {
      persist(TMUX_SESSION_ENTRY_TYPE, launch);
      await session.requireState().flush();
    },
    monitor: (callback) => {
      const { monitor } = session.requireState();
      if (monitor === undefined) {
        throw new Error("Pi Durable monitor is not ready");
      }
      return monitor(callback);
    },
    pendingTasks: () => [...session.pending],
    complete: (completion, deliver) => {
      const { sessionName } = completion.launch;
      session.pending.add(sessionName);
      const state = session.requireState();
      state.save(TMUX_COMPLETED_ENTRY_TYPE, { sessionName, completion }, () => {
        // Drop the name even for a replaced session, or it reports as a running task forever.
        session.pending.delete(sessionName);
        if (session.state !== state) {
          return;
        }
        deliver();
      });
    },
    sendUserMessage: (text, options) => {
      session.requireState().assertHealthy();
      original.sendUserMessage(text, options);
    },
    exec: async (command, args, options) => {
      const state = session.requireState();
      await state.flush();
      if (session.stopped || session.state !== state) {
        throw new Error("Pi Durable tmux session changed or stopped before execution.");
      }
      state.assertHealthy();
      return original.exec(command, args, options);
    },
    registerCommand: (name, definition) =>
      original.registerCommand?.(name, {
        ...definition,
        handler: async (args, context) => {
          const state = await session.ensureCommandReady(context);
          await definition.handler(args, context);
          if (!session.stopped && session.state === state) {
            await state.flush();
          }
        },
      }),
    registerTool: (definition) =>
      original.registerTool({
        ...definition,
        execute: async (id, params, signal) =>
          session.ensureToolReady().then(async () => definition.execute(id, params, signal)),
      }),
    on: (event, handler) => original.on(event, session.wrap(event, handler)),
  };
}
