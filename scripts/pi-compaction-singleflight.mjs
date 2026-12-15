import { pathToFileURL } from "node:url";

// Pi 0.85.1 stores each compaction controller in one mutable session field. Overlapping runs can
// replace or clear that field across an await and crash on the next `.signal` read. Keep the public
// behavior single-flight until Pi ships per-run controllers; stop applying the guard automatically
// once those vulnerable field reads disappear.
const PATCH_MARKER = Symbol.for("kkkaoru.pi.compaction-singleflight");
const STATUS_RENDER_PATCH_MARKER = Symbol.for("kkkaoru.pi.large-session-status-render-throttle");
const EXTENSION_UI_DEDUPE_PATCH_MARKER = Symbol.for("kkkaoru.pi.extension-ui-render-dedupe");
const USER_PROMPT_PRIORITY_PATCH_MARKER = Symbol.for("kkkaoru.pi.user-prompt-priority");
const USER_COMPACTION_QUEUE_PATCH_MARKER = Symbol.for("kkkaoru.pi.user-compaction-queue-priority");
const ORIGINAL_SESSION_PROMPT_SYMBOL = Symbol.for("kkkaoru.pi.original-session-prompt");
const FOOTER_RENDER_CACHE_PATCH_MARKER = Symbol.for("kkkaoru.pi.footer-render-cache");
const COMPACTION_PREPARATION_PATCH_MARKER = Symbol.for(
  "kkkaoru.pi.compaction-preparation-reliability",
);
const COMPACTION_EVENT_PATCH_MARKER = Symbol.for("kkkaoru.pi.compaction-event-reliability");
const LATEST_COMPACTION_EVENT_PATCH_MARKER = Symbol.for("kkkaoru.pi.latest-compaction-event-entry");
const COMPACT_COMMAND_PATCH_MARKER = Symbol.for("kkkaoru.pi.compact-command-visibility");
const ACTIVE_COMPACTIONS = new WeakSet();
const AUTO_COMPACTIONS_VISIBLE_TO_CORE = new WeakSet();
const FOOTER_RENDER_CACHE = new WeakMap();
const USER_PRIORITY_STATE = new WeakMap();
const DEFAULT_USER_STEER_GRACE_MS = 5_000;
const PREEMPTION_IDLE_TIMEOUT_MS = 10_000;
const PREEMPTION_POLL_INTERVAL_MS = 20;
const AUTO_CONTROLLER_ACCESS = "this._autoCompactionAbortController.signal";
const MANUAL_CONTROLLER_ACCESS = "this._compactionAbortController.signal";
const ALREADY_RUNNING_MESSAGE =
  "Compaction is already in progress. Wait for it to finish and retry.";
const FOOTER_RENDER_CACHE_TTL_MS = 1_000;
const LARGE_SESSION_ENTRY_THRESHOLD = 10_000;
const LARGE_SESSION_STATUS_INTERVAL_MS = 750;
const COMPACTION_SUMMARY_INSTRUCTIONS =
  "Keep the resulting summary concise and under 4,000 words. Consolidate duplicate or outdated details instead of repeating them. Preserve current goals, constraints, unresolved work, exact file paths, function names, error messages, and decisions needed to continue.";
const SPLIT_TURN_SUMMARY_INSTRUCTIONS =
  "The final messages are the prefix of the currently retained turn. Clearly preserve their active turn context so the retained suffix remains understandable.";
const THROTTLED_STATUS_KINDS = new Set(["branchSummary", "compaction", "working"]);
const COMPACTION_LIFECYCLE_EVENTS = new Set(["compaction_start", "compaction_end"]);

function methodDescriptor(prototype, name) {
  const descriptor = Object.getOwnPropertyDescriptor(prototype, name);
  if (descriptor === undefined || typeof descriptor.value !== "function") {
    throw new Error(`Pi compaction guard: ${name}() is unavailable.`);
  }
  return descriptor;
}

function compactionGetter(prototype) {
  const descriptor = Object.getOwnPropertyDescriptor(prototype, "isCompacting");
  if (descriptor === undefined || typeof descriptor.get !== "function") {
    throw new Error("Pi compaction guard: isCompacting getter is unavailable.");
  }
  return descriptor;
}

function hasVulnerableControllerAccess(autoDescriptor, manualDescriptor) {
  return (
    Function.prototype.toString.call(autoDescriptor.value).includes(AUTO_CONTROLLER_ACCESS) &&
    Function.prototype.toString.call(manualDescriptor.value).includes(MANUAL_CONTROLLER_ACCESS)
  );
}

async function runExclusive({ session, operation, visibleToCore }) {
  ACTIVE_COMPACTIONS.add(session);
  if (visibleToCore) {
    AUTO_COMPACTIONS_VISIBLE_TO_CORE.add(session);
  }
  try {
    return await operation();
  } finally {
    AUTO_COMPACTIONS_VISIBLE_TO_CORE.delete(session);
    ACTIVE_COMPACTIONS.delete(session);
    session._resolveIdleWaitIfIdle?.();
  }
}

export async function waitForCancellation(promise, signal) {
  if (signal === undefined) return promise;
  const cancelled = Promise.withResolvers();
  const abort = () => cancelled.reject(new DOMException("Compaction cancelled", "AbortError"));
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  try {
    const result = await Promise.race([promise, cancelled.promise]);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

function yieldToPaint() {
  return new Promise((resolve) => setImmediate(resolve));
}

function announceManualCompactionStart(session) {
  session._emit?.({ type: "compaction_start", reason: "manual" });
  return yieldToPaint();
}

async function runAutoWithCancellation(session, operation) {
  if (typeof session._getSummarizationRequestAuth !== "function") return operation();
  const authDescriptor = Object.getOwnPropertyDescriptor(session, "_getSummarizationRequestAuth");
  const controllerDescriptor = Object.getOwnPropertyDescriptor(
    session,
    "_autoCompactionAbortController",
  );
  const auth = session._getSummarizationRequestAuth;
  const controller = new AbortController();
  const state = { controller };
  // Preserve one signal across auth, start notifications, and core controller assignment.
  Object.defineProperty(session, "_autoCompactionAbortController", {
    configurable: true,
    get: () => state.controller,
    set: (value) => {
      state.controller = value === undefined ? undefined : controller;
    },
  });
  Object.defineProperty(session, "_getSummarizationRequestAuth", {
    configurable: true,
    value: (...args) =>
      waitForCancellation(
        Promise.resolve().then(() => auth.apply(session, args)),
        controller.signal,
      ),
  });
  try {
    return await operation();
  } finally {
    if (authDescriptor)
      Object.defineProperty(session, "_getSummarizationRequestAuth", authDescriptor);
    else delete session._getSummarizationRequestAuth;
    if (controllerDescriptor)
      Object.defineProperty(session, "_autoCompactionAbortController", controllerDescriptor);
    else delete session._autoCompactionAbortController;
  }
}

async function runManualWithCancellation(session, operation) {
  if (typeof session._getSummarizationRequestAuth !== "function") return operation();
  const descriptor = Object.getOwnPropertyDescriptor(session, "_getSummarizationRequestAuth");
  const auth = session._getSummarizationRequestAuth;
  Object.defineProperty(session, "_getSummarizationRequestAuth", {
    configurable: true,
    value: (...args) =>
      waitForCancellation(
        Promise.resolve().then(() => auth.apply(session, args)),
        session._compactionAbortController.signal,
      ),
  });
  try {
    return await operation();
  } finally {
    if (descriptor) Object.defineProperty(session, "_getSummarizationRequestAuth", descriptor);
    else delete session._getSummarizationRequestAuth;
  }
}

function validateSummary(result) {
  if (
    typeof result?.summary !== "string" ||
    !result.summary.replace(/<(read-files|modified-files)>[\s\S]*?<\/\1>/g, "").trim()
  ) {
    throw new Error("Compaction returned an empty summary; checkpoint was not saved");
  }
}

function guardedCompactionContext(session) {
  const stream = session.agent?.streamFunction;
  if (typeof stream !== "function") return session;
  const guardedStream = async (...args) => {
    const output = await stream(...args);
    return {
      result: async () => {
        const response = await output.result();
        if (response.stopReason === "aborted") {
          throw new DOMException("Compaction cancelled", "AbortError");
        }
        return response;
      },
    };
  };
  // Override only the generator's stream; do not change the live agent's provider binding.
  const context = Object.create(session);
  Object.defineProperty(context, "agent", {
    value: new Proxy(session.agent, {
      get: (target, key) =>
        key === "streamFunction" ? guardedStream : Reflect.get(target, key, target),
    }),
  });
  return context;
}

export function installCompactionSingleFlight(AgentSession) {
  const prototype = AgentSession.prototype;
  if (prototype[PATCH_MARKER] === true) {
    return "already-installed";
  }

  const autoDescriptor = methodDescriptor(prototype, "_runAutoCompaction");
  const manualDescriptor = methodDescriptor(prototype, "compact");
  const getterDescriptor = compactionGetter(prototype);
  if (!hasVulnerableControllerAccess(autoDescriptor, manualDescriptor)) {
    return "not-needed";
  }

  const originalAutoCompaction = autoDescriptor.value;
  const originalManualCompaction = manualDescriptor.value;
  const originalIsCompacting = getterDescriptor.get;

  Object.defineProperty(prototype, "isCompacting", {
    ...getterDescriptor,
    get() {
      return AUTO_COMPACTIONS_VISIBLE_TO_CORE.has(this) || originalIsCompacting.call(this);
    },
  });
  Object.defineProperty(prototype, "_runAutoCompaction", {
    ...autoDescriptor,
    async value(...args) {
      if (ACTIVE_COMPACTIONS.has(this) || originalIsCompacting.call(this)) {
        return false;
      }
      return runExclusive({
        session: this,
        operation: () =>
          runAutoWithCancellation(this, () => originalAutoCompaction.apply(this, args)),
        visibleToCore: true,
      });
    },
  });
  Object.defineProperty(prototype, "compact", {
    ...manualDescriptor,
    async value(...args) {
      if (ACTIVE_COMPACTIONS.has(this) || originalIsCompacting.call(this)) {
        throw new Error(ALREADY_RUNNING_MESSAGE);
      }
      return runExclusive({
        session: this,
        operation: async () => {
          await announceManualCompactionStart(this);
          return runManualWithCancellation(this, () => originalManualCompaction.apply(this, args));
        },
        visibleToCore: false,
      });
    },
  });
  Object.defineProperty(prototype, PATCH_MARKER, { value: true });
  return "installed";
}

function compactPreparation(preparation) {
  const messagesToSummarize = preparation.isSplitTurn
    ? [...preparation.messagesToSummarize, ...preparation.turnPrefixMessages]
    : preparation.messagesToSummarize;
  return {
    ...preparation,
    isSplitTurn: false,
    messagesToSummarize,
    turnPrefixMessages: [],
  };
}

function compactInstructions(customInstructions, isSplitTurn) {
  const reliabilityInstructions = isSplitTurn
    ? `${SPLIT_TURN_SUMMARY_INSTRUCTIONS}\n\n${COMPACTION_SUMMARY_INSTRUCTIONS}`
    : COMPACTION_SUMMARY_INSTRUCTIONS;
  return customInstructions === undefined
    ? reliabilityInstructions
    : `${customInstructions}\n\n${reliabilityInstructions}`;
}

export function installCompactionPreparationReliability(AgentSession) {
  const prototype = AgentSession.prototype;
  if (prototype[COMPACTION_PREPARATION_PATCH_MARKER] === true) {
    return "already-installed";
  }
  const descriptor = Object.getOwnPropertyDescriptor(prototype, "_runDefaultCompaction");
  if (descriptor === undefined || typeof descriptor.value !== "function") {
    return "not-needed";
  }
  const original = descriptor.value;

  Object.defineProperty(prototype, "_runDefaultCompaction", {
    ...descriptor,
    async value(
      preparation,
      requestModel,
      apiKey,
      headers,
      customInstructions,
      signal,
      env,
      reason,
    ) {
      try {
        if (signal?.aborted) throw new DOMException("Compaction cancelled", "AbortError");
        const result = await waitForCancellation(
          original.call(
            guardedCompactionContext(this),
            compactPreparation(preparation),
            requestModel,
            apiKey,
            headers,
            compactInstructions(customInstructions, preparation.isSplitTurn),
            signal,
            env,
            reason,
          ),
          signal,
        );
        if (signal?.aborted) throw new DOMException("Compaction cancelled", "AbortError");
        validateSummary(result);
        return result;
      } catch (error) {
        if (signal?.aborted) throw new DOMException("Compaction cancelled", "AbortError");
        throw error;
      }
    },
  });
  Object.defineProperty(prototype, COMPACTION_PREPARATION_PATCH_MARKER, { value: true });
  return "installed";
}

function normalizedCompactionFailure(session, event) {
  if (
    event?.result !== undefined ||
    event?.reason === "manual" ||
    event?.aborted === true ||
    (session._autoCompactionAbortController?.signal.aborted !== true &&
      !event?.errorMessage?.endsWith(": Compaction cancelled"))
  ) {
    return event;
  }
  return { ...event, aborted: true, errorMessage: undefined, willRetry: false };
}

function reportCompactionListenerError(error) {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  console.error(`Pi compaction lifecycle listener failed: ${message}`);
}

function notifyCompactionListener(listener, event) {
  try {
    Promise.resolve(listener(event)).catch(reportCompactionListenerError);
  } catch (error) {
    reportCompactionListenerError(error);
  }
}

export function installCompactionEventReliability(AgentSession) {
  const prototype = AgentSession.prototype;
  if (prototype[COMPACTION_EVENT_PATCH_MARKER] === true) {
    return "already-installed";
  }
  const emitDescriptor = Object.getOwnPropertyDescriptor(prototype, "_emit");
  const failedDescriptor = Object.getOwnPropertyDescriptor(prototype, "_emitSessionCompactFailed");
  if (
    emitDescriptor === undefined ||
    typeof emitDescriptor.value !== "function" ||
    failedDescriptor === undefined ||
    typeof failedDescriptor.value !== "function"
  ) {
    return "not-needed";
  }
  const originalEmit = emitDescriptor.value;
  const originalEmitFailed = failedDescriptor.value;

  Object.defineProperty(prototype, "_emit", {
    ...emitDescriptor,
    value(event) {
      const normalizedEvent =
        event?.type === "compaction_end" ? normalizedCompactionFailure(this, event) : event;
      if (
        COMPACTION_LIFECYCLE_EVENTS.has(normalizedEvent?.type) &&
        Array.isArray(this._eventListeners)
      ) {
        this._eventListeners
          .slice()
          .forEach((listener) => notifyCompactionListener(listener, normalizedEvent));
        return undefined;
      }
      try {
        return originalEmit.call(this, normalizedEvent);
      } catch (error) {
        if (!COMPACTION_LIFECYCLE_EVENTS.has(normalizedEvent?.type)) {
          throw error;
        }
        reportCompactionListenerError(error);
        return undefined;
      }
    },
  });
  Object.defineProperty(prototype, "_emitSessionCompactFailed", {
    ...failedDescriptor,
    value(event) {
      return originalEmitFailed.call(this, normalizedCompactionFailure(this, event));
    },
  });
  Object.defineProperty(prototype, COMPACTION_EVENT_PATCH_MARKER, { value: true });
  return "installed";
}

export function installCompactCommandVisibility(InteractiveMode) {
  const prototype = InteractiveMode.prototype;
  if (prototype[COMPACT_COMMAND_PATCH_MARKER] === true) {
    return "already-installed";
  }
  const descriptor = Object.getOwnPropertyDescriptor(prototype, "handleCompactCommand");
  if (descriptor === undefined || typeof descriptor.value !== "function") {
    return "not-needed";
  }

  Object.defineProperty(prototype, "handleCompactCommand", {
    ...descriptor,
    async value(customInstructions) {
      this.session?._emit?.({ type: "compaction_start", reason: "manual" });
      this.ui?.requestRender?.();
      await yieldToPaint();
      try {
        await this.session.compact(customInstructions);
      } catch {
        // Ignore, will be emitted as an event
      }
    },
  });
  Object.defineProperty(prototype, COMPACT_COMMAND_PATCH_MARKER, { value: true });
  return "installed";
}

const RELOAD_PATCH_MARKER = Symbol.for("kkkaoru.pi.graceful-reload");

/** Pi refuses `/reload` while a response or compaction is live and prints "Wait for the current
 *  response to finish before reloading.". Aborting the run instead keeps the partial answer in the
 *  transcript and reloads at once, so typing resumes without a second `/reload`. */
export function installGracefulReload(InteractiveMode) {
  const prototype = InteractiveMode.prototype;
  if (prototype[RELOAD_PATCH_MARKER] === true) {
    return "already-installed";
  }
  const descriptor = Object.getOwnPropertyDescriptor(prototype, "handleReloadCommand");
  if (descriptor === undefined || typeof descriptor.value !== "function") {
    return "not-needed";
  }
  const original = descriptor.value;

  Object.defineProperty(prototype, "handleReloadCommand", {
    ...descriptor,
    async value(...args) {
      const session = this.session;
      if (session?.isStreaming === true) {
        await session.abort();
      }
      if (session?.isCompacting === true) {
        session.abortCompaction();
      }
      // An aborted run settles a tick later; reloading while it is still live would throw.
      for (let waited = 0; waited < 3000 && (session?.isStreaming || session?.isCompacting); waited += 25) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return original.apply(this, args);
    },
  });
  Object.defineProperty(prototype, RELOAD_PATCH_MARKER, { value: true });
  return "installed";
}

export function installLatestCompactionEventEntry(ExtensionRunner) {
  const prototype = ExtensionRunner.prototype;
  if (prototype[LATEST_COMPACTION_EVENT_PATCH_MARKER] === true) {
    return "already-installed";
  }
  const descriptor = Object.getOwnPropertyDescriptor(prototype, "emit");
  if (descriptor === undefined || typeof descriptor.value !== "function") {
    return "not-needed";
  }
  const originalEmit = descriptor.value;

  Object.defineProperty(prototype, "emit", {
    ...descriptor,
    async value(event) {
      if (event?.type === "session_before_compact") {
        const result = await waitForCancellation(originalEmit.call(this, event), event.signal);
        if (!result?.cancel && result?.compaction) validateSummary(result.compaction);
        return result;
      }
      if (event?.type !== "session_compact") {
        return originalEmit.call(this, event);
      }
      const entries = this.sessionManager?.getEntries?.();
      const latestEntry = Array.isArray(entries)
        ? entries.findLast(
            (entry) =>
              entry.type === "compaction" && entry.summary === event.compactionEntry?.summary,
          )
        : undefined;
      const normalizedEvent =
        latestEntry?.type === "compaction" ? { ...event, compactionEntry: latestEntry } : event;
      try {
        return await originalEmit.call(this, normalizedEvent);
      } catch (error) {
        reportCompactionListenerError(error);
        return undefined;
      }
    },
  });
  Object.defineProperty(prototype, LATEST_COMPACTION_EVENT_PATCH_MARKER, { value: true });
  return "installed";
}

function shouldThrottleStatusRender(mode, indicator) {
  if (!THROTTLED_STATUS_KINDS.has(indicator?.kind)) {
    return false;
  }
  if (
    typeof indicator.intervalMs !== "number" ||
    indicator.intervalMs >= LARGE_SESSION_STATUS_INTERVAL_MS ||
    typeof indicator.restartAnimation !== "function"
  ) {
    return false;
  }

  const sessionManager = mode.sessionManager;
  if (sessionManager === undefined || typeof sessionManager.getEntries !== "function") {
    return false;
  }
  return sessionManager.getEntries().length >= LARGE_SESSION_ENTRY_THRESHOLD;
}

export function installLargeSessionStatusRenderThrottle(InteractiveMode) {
  const prototype = InteractiveMode.prototype;
  if (prototype[STATUS_RENDER_PATCH_MARKER] === true) {
    return "already-installed";
  }

  const showDescriptor = Object.getOwnPropertyDescriptor(prototype, "showStatusIndicator");
  if (showDescriptor === undefined || typeof showDescriptor.value !== "function") {
    return "not-needed";
  }
  const originalShowStatusIndicator = showDescriptor.value;

  Object.defineProperty(prototype, "showStatusIndicator", {
    ...showDescriptor,
    value(indicator) {
      const result = originalShowStatusIndicator.call(this, indicator);
      if (shouldThrottleStatusRender(this, indicator)) {
        indicator.intervalMs = LARGE_SESSION_STATUS_INTERVAL_MS;
        indicator.restartAnimation();
      }
      return result;
    },
  });
  Object.defineProperty(prototype, STATUS_RENDER_PATCH_MARKER, { value: true });
  return "installed";
}

function extensionStatuses(footerData) {
  const statuses = footerData?.getExtensionStatuses?.();
  return statuses instanceof Map ? [...statuses.entries()] : undefined;
}

function footerRenderFingerprint(footer, width) {
  const session = footer.session;
  const sessionManager = session?.sessionManager;
  const footerData = footer.footerData;
  const statuses = extensionStatuses(footerData);
  if (
    sessionManager === undefined ||
    footerData === undefined ||
    statuses === undefined ||
    typeof sessionManager.getLeafId !== "function"
  ) {
    return undefined;
  }

  const state = session.state;
  const model = state?.model;
  return JSON.stringify([
    width,
    footer.autoCompactEnabled,
    sessionManager.getLeafId(),
    sessionManager.getCwd?.(),
    sessionManager.getSessionId?.(),
    footerData.getGitBranch?.(),
    footerData.getAvailableProviderCount?.(),
    statuses,
    model?.provider,
    model?.id,
    model?.reasoning,
    state?.thinkingLevel,
    session.settingsManager?.getTheme?.(),
    model === undefined ? undefined : session.modelRuntime?.isUsingSubscription?.(model.provider),
  ]);
}

export function installFooterRenderCache(FooterComponent) {
  const prototype = FooterComponent.prototype;
  if (prototype[FOOTER_RENDER_CACHE_PATCH_MARKER] === true) {
    return "already-installed";
  }
  const renderDescriptor = Object.getOwnPropertyDescriptor(prototype, "render");
  if (renderDescriptor === undefined || typeof renderDescriptor.value !== "function") {
    return "not-needed";
  }
  const originalRender = renderDescriptor.value;

  Object.defineProperty(prototype, "render", {
    ...renderDescriptor,
    value(width) {
      const fingerprint = footerRenderFingerprint(this, width);
      const cached = FOOTER_RENDER_CACHE.get(this);
      if (
        fingerprint !== undefined &&
        cached?.session === this.session &&
        cached.fingerprint === fingerprint &&
        Date.now() - cached.createdAt < FOOTER_RENDER_CACHE_TTL_MS
      ) {
        return cached.lines;
      }
      const lines = originalRender.call(this, width);
      if (fingerprint !== undefined) {
        FOOTER_RENDER_CACHE.set(this, {
          createdAt: Date.now(),
          fingerprint,
          lines,
          session: this.session,
        });
      }
      return lines;
    },
  });
  Object.defineProperty(prototype, FOOTER_RENDER_CACHE_PATCH_MARKER, { value: true });
  return "installed";
}

export function installExtensionUiRenderDedupe(InteractiveMode) {
  const prototype = InteractiveMode.prototype;
  if (prototype[EXTENSION_UI_DEDUPE_PATCH_MARKER] === true) {
    return "already-installed";
  }
  const statusDescriptor = Object.getOwnPropertyDescriptor(prototype, "setExtensionStatus");
  const widgetDescriptor = Object.getOwnPropertyDescriptor(prototype, "setExtensionWidget");
  if (
    statusDescriptor === undefined ||
    typeof statusDescriptor.value !== "function" ||
    widgetDescriptor === undefined ||
    typeof widgetDescriptor.value !== "function"
  ) {
    return "not-needed";
  }
  const originalSetExtensionStatus = statusDescriptor.value;
  const originalSetExtensionWidget = widgetDescriptor.value;

  Object.defineProperty(prototype, "setExtensionStatus", {
    ...statusDescriptor,
    value(key, value) {
      const statuses = this.footerDataProvider?.getExtensionStatuses?.();
      if (statuses instanceof Map && statuses.get(key) === value) {
        return undefined;
      }
      return originalSetExtensionStatus.call(this, key, value);
    },
  });
  Object.defineProperty(prototype, "setExtensionWidget", {
    ...widgetDescriptor,
    value(key, content, options) {
      if (
        content === undefined &&
        this.extensionWidgetsAbove instanceof Map &&
        this.extensionWidgetsBelow instanceof Map &&
        !this.extensionWidgetsAbove.has(key) &&
        !this.extensionWidgetsBelow.has(key)
      ) {
        return undefined;
      }
      return originalSetExtensionWidget.call(this, key, content, options);
    },
  });
  Object.defineProperty(prototype, EXTENSION_UI_DEDUPE_PATCH_MARKER, { value: true });
  return "installed";
}

function resolveUserSteerGraceMs(overrideMs) {
  if (typeof overrideMs === "number" && Number.isFinite(overrideMs) && overrideMs >= 0) {
    return overrideMs;
  }
  const raw = process.env.PI_USER_STEER_GRACE_MS;
  if (raw !== undefined && raw.trim() !== "") {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return DEFAULT_USER_STEER_GRACE_MS;
}

function getUserPriorityState(session) {
  let state = USER_PRIORITY_STATE.get(session);
  if (state === undefined) {
    state = {
      activeCompactionReason: undefined,
      compactionGraceTimer: undefined,
      deferredExtensions: [],
      deferredUserPrompts: [],
      disposed: false,
      extensionFlushScheduled: false,
      graceTimer: undefined,
      pendingCompactionUserCount: 0,
      pendingGraceSteers: [],
      pendingUserFollowUpCount: 0,
      preempting: false,
      preemptionPromise: undefined,
      skipThresholdCompaction: false,
      userRunDepth: 0,
    };
    USER_PRIORITY_STATE.set(session, state);
  }
  return state;
}

function clearGraceTimer(state) {
  if (state.graceTimer !== undefined) {
    clearTimeout(state.graceTimer);
    state.graceTimer = undefined;
  }
}

function clearCompactionGraceTimer(state) {
  if (state.compactionGraceTimer !== undefined) {
    clearTimeout(state.compactionGraceTimer);
    state.compactionGraceTimer = undefined;
  }
}

function extractUserMessageText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("");
}

function isExtensionSlashCommand(session, text, options) {
  if ((options?.expandPromptTemplates ?? true) === false) return false;
  if (typeof text !== "string" || !text.startsWith("/")) return false;
  const spaceIndex = text.indexOf(" ");
  const commandName = spaceIndex === -1 ? text.slice(1) : text.slice(1, spaceIndex);
  return Boolean(session._extensionRunner?.getCommand?.(commandName));
}

function hasUserPriority(session, state) {
  return (
    state.preempting ||
    state.userRunDepth > 0 ||
    state.pendingGraceSteers.length > 0 ||
    state.deferredUserPrompts.length > 0 ||
    state.pendingCompactionUserCount > 0 ||
    state.pendingUserFollowUpCount > 0 ||
    (Array.isArray(session._steeringMessages) && session._steeringMessages.length > 0)
  );
}

function markDeliveredGraceSteer(state, deliveredText) {
  if (state.pendingGraceSteers.length === 0) return;
  const index = state.pendingGraceSteers.findIndex(
    (entry) => entry.queuedText === deliveredText || entry.text === deliveredText,
  );
  if (index !== -1) {
    state.pendingGraceSteers.splice(index, 1);
  }
  if (state.pendingGraceSteers.length === 0) {
    clearGraceTimer(state);
  }
}

function reconcileGraceSteersWithQueue(state, activeSteeringTexts) {
  if (state.pendingGraceSteers.length === 0) return;
  const remaining = [...activeSteeringTexts];
  const stillPending = [];
  for (const entry of state.pendingGraceSteers) {
    const matchIndex = remaining.indexOf(entry.queuedText);
    if (matchIndex !== -1) {
      remaining.splice(matchIndex, 1);
      stillPending.push(entry);
    }
  }
  state.pendingGraceSteers = stillPending;
  if (state.pendingGraceSteers.length === 0) {
    clearGraceTimer(state);
  }
}

function addTemporarySteeringText(session, text) {
  if (!Array.isArray(session._steeringMessages)) return;
  session._steeringMessages.push(text);
  session._emitQueueUpdate?.();
}

function removeTemporarySteeringTexts(session, batch) {
  if (!Array.isArray(session._steeringMessages) || batch.length === 0) return;
  let removed = false;
  for (const item of batch) {
    const target = item.queuedText ?? item.text;
    const index = session._steeringMessages.indexOf(target);
    if (index !== -1) {
      session._steeringMessages.splice(index, 1);
      removed = true;
    }
  }
  if (removed) {
    session._emitQueueUpdate?.();
  }
}

function combineUserPromptBatch(batch) {
  const combinedText = batch.map((entry) => entry.queuedText ?? entry.text).join("\n\n");
  const combinedImages = [];
  for (const entry of batch) {
    if (Array.isArray(entry.options?.images)) {
      combinedImages.push(...entry.options.images);
    }
  }
  const lastOptions = batch[batch.length - 1]?.options;
  const alreadyExpanded = batch.some((entry) => entry.alreadyExpanded === true);
  const mergedOptions = {
    ...(lastOptions ?? {}),
    streamingBehavior: undefined,
    ...(alreadyExpanded ? { expandPromptTemplates: false } : {}),
    ...(combinedImages.length > 0 ? { images: combinedImages } : {}),
  };
  return { text: combinedText, options: mergedOptions };
}

function abortActiveWorkForUser(session, state) {
  if (session._isAgentRunActive) {
    session._agentRunAbortRequested = true;
  }
  if (session._isBeforeSettle) {
    session._abortDuringBeforeSettle = true;
  }
  session.abortRetry?.();
  if (session.isCompacting === true && state.activeCompactionReason !== "overflow") {
    state.skipThresholdCompaction = true;
    session.abortCompaction?.();
  }
  session.abortBranchSummary?.();
  session.agent?.abort?.();
}

async function waitForUnderlyingIdle(session) {
  const deadline = Date.now() + PREEMPTION_IDLE_TIMEOUT_MS;
  if (typeof session.waitForIdle === "function") {
    let timer;
    try {
      await Promise.race([
        session.waitForIdle(),
        new Promise((resolve) => {
          timer = setTimeout(resolve, PREEMPTION_IDLE_TIMEOUT_MS);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
  while (
    Date.now() < deadline &&
    (session.isStreaming === true || session.isCompacting === true || session.isRetrying === true)
  ) {
    await new Promise((resolve) => setTimeout(resolve, PREEMPTION_POLL_INTERVAL_MS));
  }
}

function reportUserPriorityError(label, error) {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  console.error(`Pi user prompt priority (${label}) failed: ${message}`);
}

function scheduleDeferredExtensionFlush(session, state, originalPrompt) {
  if (
    state.disposed ||
    state.extensionFlushScheduled ||
    state.deferredExtensions.length === 0 ||
    hasUserPriority(session, state)
  ) {
    return;
  }
  state.extensionFlushScheduled = true;
  setImmediate(async () => {
    state.extensionFlushScheduled = false;
    while (
      !state.disposed &&
      state.deferredExtensions.length > 0 &&
      !hasUserPriority(session, state)
    ) {
      const next = state.deferredExtensions.shift();
      try {
        await originalPrompt.call(session, next.text, next.options);
      } catch (error) {
        reportUserPriorityError("deferred extension prompt", error);
      }
    }
  });
}

function startPreemptedUserDrain(session, state, originalPrompt) {
  const run = (async () => {
    try {
      await waitForUnderlyingIdle(session);
      while (!state.disposed && state.deferredUserPrompts.length > 0) {
        const batch = state.deferredUserPrompts.splice(0);
        removeTemporarySteeringTexts(session, batch);
        const combined = combineUserPromptBatch(batch);
        state.userRunDepth += 1;
        state.preempting = false;
        try {
          await originalPrompt.call(session, combined.text, combined.options);
        } catch (error) {
          reportUserPriorityError("preempted user prompt", error);
        } finally {
          state.skipThresholdCompaction = false;
          state.userRunDepth -= 1;
        }
        if (state.preempting) {
          return;
        }
      }
    } finally {
      if (state.deferredUserPrompts.length === 0) {
        state.preempting = false;
      }
      if (state.preemptionPromise === run) {
        state.preemptionPromise = undefined;
      }
      if (!state.preempting && !session.isStreaming && !session.isCompacting) {
        scheduleDeferredExtensionFlush(session, state, originalPrompt);
      }
    }
  })();
  state.preemptionPromise = run;
  return run;
}

function escalatePendingGraceSteers(session, state, originalPrompt, shouldAbort) {
  clearGraceTimer(state);
  if (state.disposed || state.preempting || state.pendingGraceSteers.length === 0) {
    return;
  }
  if (session.isCompacting === true && state.activeCompactionReason === "overflow") {
    return;
  }
  const pending = state.pendingGraceSteers.splice(0);
  state.deferredUserPrompts.push(...pending);
  // Clear Pi's steering queue before aborting so the interrupted run cannot also consume them.
  session.agent?.clearSteeringQueue?.();
  state.skipThresholdCompaction = true;
  state.preempting = true;
  if (shouldAbort) {
    abortActiveWorkForUser(session, state);
  }
  void startPreemptedUserDrain(session, state, originalPrompt);
}

function armUserSteerGraceTimer(session, state, originalPrompt, graceMs) {
  if (state.graceTimer !== undefined || state.disposed) {
    return;
  }
  state.graceTimer = setTimeout(() => {
    state.graceTimer = undefined;
    const stillBusy =
      session.isStreaming === true ||
      session.isCompacting === true ||
      session.isRetrying === true;
    escalatePendingGraceSteers(session, state, originalPrompt, stillBusy);
  }, graceMs);
  state.graceTimer.unref?.();
}

function armCompactionGraceTimer(mode, session, state, graceMs) {
  if (state.compactionGraceTimer !== undefined || state.disposed) {
    return;
  }
  state.compactionGraceTimer = setTimeout(() => {
    state.compactionGraceTimer = undefined;
    if (
      state.disposed ||
      state.preempting ||
      session.isCompacting !== true ||
      state.activeCompactionReason === "overflow"
    ) {
      return;
    }
    const queued = Array.isArray(mode.compactionQueuedMessages)
      ? mode.compactionQueuedMessages
      : [];
    const steerEntries = queued.filter((item) => item.mode === "steer");
    if (steerEntries.length === 0) {
      return;
    }
    mode.compactionQueuedMessages = queued.filter((item) => item.mode !== "steer");
    state.pendingCompactionUserCount = Math.max(
      0,
      state.pendingCompactionUserCount - steerEntries.length,
    );
    mode.updatePendingMessagesDisplay?.();
    const originalPrompt = session[ORIGINAL_SESSION_PROMPT_SYMBOL];
    if (typeof originalPrompt !== "function") {
      return;
    }
    for (const entry of steerEntries) {
      state.deferredUserPrompts.push({
        text: entry.text,
        options: { source: "interactive" },
      });
      addTemporarySteeringText(session, entry.text);
    }
    state.skipThresholdCompaction = true;
    state.preempting = true;
    abortActiveWorkForUser(session, state);
    void startPreemptedUserDrain(session, state, originalPrompt);
  }, graceMs);
  state.compactionGraceTimer.unref?.();
}

/** Keep user instructions strictly ahead of automated extension wakeups while letting fast active
 *  turns finish gracefully:
 *  - Interactive steer/submit first enters Pi's normal steering queue and starts a bounded grace
 *    window (`PI_USER_STEER_GRACE_MS`, default 5s). If the active turn or compaction finishes in
 *    time, the user's instruction is read cleanly with zero `Operation aborted`.
 *  - Only when the active work still has not consumed the user's steering message after the grace
 *    window does Pi abort the slow/stuck work (`Operation aborted`) and run the user's prompt.
 *  - Automated extension prompts (`source: "extension"`, such as tmux/loop/goal follow-ups) never
 *    cut in front of pending user instructions and replay once the user's turn settles. */
export function installUserPromptPriority(AgentSession, InteractiveMode, options) {
  const sessionPrototype = AgentSession?.prototype;
  if (sessionPrototype === undefined) {
    return "not-needed";
  }
  const graceMs = resolveUserSteerGraceMs(options?.graceMs);
  const modePrototype = InteractiveMode?.prototype;
  if (
    sessionPrototype[USER_PROMPT_PRIORITY_PATCH_MARKER] === true &&
    (modePrototype === undefined || modePrototype[USER_COMPACTION_QUEUE_PATCH_MARKER] === true)
  ) {
    return "already-installed";
  }
  if (sessionPrototype[USER_PROMPT_PRIORITY_PATCH_MARKER] !== true) {
    const promptDescriptor = Object.getOwnPropertyDescriptor(sessionPrototype, "prompt");
    if (promptDescriptor === undefined || typeof promptDescriptor.value !== "function") {
      return "not-needed";
    }
    const originalPrompt = promptDescriptor.value;
    Object.defineProperty(sessionPrototype, ORIGINAL_SESSION_PROMPT_SYMBOL, {
      value: originalPrompt,
    });

    const emitDescriptor = Object.getOwnPropertyDescriptor(sessionPrototype, "_emit");
    if (emitDescriptor && typeof emitDescriptor.value === "function") {
      const originalEmit = emitDescriptor.value;
      Object.defineProperty(sessionPrototype, "_emit", {
        ...emitDescriptor,
        value(event) {
          const state = USER_PRIORITY_STATE.get(this);
          if (state !== undefined && state.pendingGraceSteers.length > 0) {
            if (event?.type === "message_start" && event.message?.role === "user") {
              markDeliveredGraceSteer(state, extractUserMessageText(event.message.content));
            } else if (event?.type === "queue_update" && Array.isArray(event.steering)) {
              reconcileGraceSteersWithQueue(state, event.steering);
            }
          }
          return originalEmit.call(this, event);
        },
      });
    }

    const autoCompactDescriptor = Object.getOwnPropertyDescriptor(
      sessionPrototype,
      "_runAutoCompaction",
    );
    if (autoCompactDescriptor && typeof autoCompactDescriptor.value === "function") {
      const originalAutoCompact = autoCompactDescriptor.value;
      Object.defineProperty(sessionPrototype, "_runAutoCompaction", {
        ...autoCompactDescriptor,
        async value(reason, ...rest) {
          const state = getUserPriorityState(this);
          if (reason === "threshold" && state.skipThresholdCompaction) {
            state.skipThresholdCompaction = false;
            return false;
          }
          state.activeCompactionReason = reason;
          try {
            return await originalAutoCompact.call(this, reason, ...rest);
          } finally {
            if (state.activeCompactionReason === reason) {
              state.activeCompactionReason = undefined;
            }
          }
        },
      });
    }

    const manualCompactDescriptor = Object.getOwnPropertyDescriptor(sessionPrototype, "compact");
    if (manualCompactDescriptor && typeof manualCompactDescriptor.value === "function") {
      const originalManualCompact = manualCompactDescriptor.value;
      Object.defineProperty(sessionPrototype, "compact", {
        ...manualCompactDescriptor,
        async value(...args) {
          const state = getUserPriorityState(this);
          state.activeCompactionReason = "manual";
          try {
            return await originalManualCompact.apply(this, args);
          } finally {
            if (state.activeCompactionReason === "manual") {
              state.activeCompactionReason = undefined;
            }
          }
        },
      });
    }

    const beforeSettleDescriptor = Object.getOwnPropertyDescriptor(
      sessionPrototype,
      "_runBeforeSettleBoundary",
    );
    if (beforeSettleDescriptor && typeof beforeSettleDescriptor.value === "function") {
      const originalBeforeSettle = beforeSettleDescriptor.value;
      Object.defineProperty(sessionPrototype, "_runBeforeSettleBoundary", {
        ...beforeSettleDescriptor,
        async value(...args) {
          const state = getUserPriorityState(this);
          if (hasUserPriority(this, state)) {
            return false;
          }
          return originalBeforeSettle.apply(this, args);
        },
      });
    }

    const emitSettledDescriptor = Object.getOwnPropertyDescriptor(
      sessionPrototype,
      "_emitAgentSettled",
    );
    if (emitSettledDescriptor && typeof emitSettledDescriptor.value === "function") {
      const originalEmitSettled = emitSettledDescriptor.value;
      Object.defineProperty(sessionPrototype, "_emitAgentSettled", {
        ...emitSettledDescriptor,
        async value(...args) {
          const state = getUserPriorityState(this);
          state.pendingUserFollowUpCount = 0;
          const result = await originalEmitSettled.apply(this, args);
          if (
            !state.disposed &&
            !state.preempting &&
            state.pendingGraceSteers.length > 0 &&
            !this.isStreaming &&
            !this.isCompacting
          ) {
            escalatePendingGraceSteers(this, state, originalPrompt, false);
            return result;
          }
          if (!hasUserPriority(this, state) && !this.isStreaming && !this.isCompacting) {
            scheduleDeferredExtensionFlush(this, state, originalPrompt);
          }
          return result;
        },
      });
    }

    const clearQueueDescriptor = Object.getOwnPropertyDescriptor(sessionPrototype, "clearQueue");
    if (clearQueueDescriptor && typeof clearQueueDescriptor.value === "function") {
      const originalClearQueue = clearQueueDescriptor.value;
      Object.defineProperty(sessionPrototype, "clearQueue", {
        ...clearQueueDescriptor,
        value(...args) {
          const state = getUserPriorityState(this);
          clearGraceTimer(state);
          clearCompactionGraceTimer(state);
          const result = originalClearQueue.apply(this, args);
          state.pendingGraceSteers = [];
          state.deferredUserPrompts = [];
          state.pendingUserFollowUpCount = 0;
          state.pendingCompactionUserCount = 0;
          return result;
        },
      });
    }

    const disposeDescriptor = Object.getOwnPropertyDescriptor(sessionPrototype, "dispose");
    if (disposeDescriptor && typeof disposeDescriptor.value === "function") {
      const originalDispose = disposeDescriptor.value;
      Object.defineProperty(sessionPrototype, "dispose", {
        ...disposeDescriptor,
        value(...args) {
          const state = getUserPriorityState(this);
          state.disposed = true;
          clearGraceTimer(state);
          clearCompactionGraceTimer(state);
          state.preempting = false;
          state.pendingGraceSteers = [];
          state.deferredUserPrompts = [];
          state.deferredExtensions = [];
          state.pendingUserFollowUpCount = 0;
          state.pendingCompactionUserCount = 0;
          return originalDispose.apply(this, args);
        },
      });
    }

    const steerDescriptor = Object.getOwnPropertyDescriptor(sessionPrototype, "steer");
    if (steerDescriptor && typeof steerDescriptor.value === "function") {
      const originalSteer = steerDescriptor.value;
      Object.defineProperty(sessionPrototype, "steer", {
        ...steerDescriptor,
        async value(text, images, options) {
          if (
            options?.source !== "extension" &&
            !isExtensionSlashCommand(this, text, { expandPromptTemplates: true }) &&
            (this.isStreaming === true ||
              this.isRetrying === true ||
              this.isCompacting === true ||
              getUserPriorityState(this).preempting)
          ) {
            await this.prompt(text, {
              images,
              source: options?.source ?? "interactive",
              streamingBehavior: "steer",
            });
            return "queued";
          }
          return originalSteer.call(this, text, images, options);
        },
      });
    }

    Object.defineProperty(sessionPrototype, "prompt", {
      ...promptDescriptor,
      async value(text, options) {
        if (isExtensionSlashCommand(this, text, options)) {
          return originalPrompt.call(this, text, options);
        }
        const state = getUserPriorityState(this);
        if (options?.source === "extension") {
          if (hasUserPriority(this, state)) {
            state.deferredExtensions.push({ text, options });
            return undefined;
          }
          return originalPrompt.call(this, text, options);
        }
        const isFollowUp = options?.streamingBehavior === "followUp";
        const isBusy =
          this.isStreaming === true ||
          this.isRetrying === true ||
          this.isCompacting === true ||
          state.preempting;
        if (isFollowUp && isBusy) {
          state.pendingUserFollowUpCount += 1;
          return originalPrompt.call(this, text, options);
        }
        if (isBusy) {
          if (state.preempting) {
            state.deferredUserPrompts.push({ text, options });
            addTemporarySteeringText(this, text);
            return undefined;
          }
          if (this.isCompacting === true) {
            state.deferredUserPrompts.push({ text, options });
            addTemporarySteeringText(this, text);
            if (state.activeCompactionReason === "overflow") {
              state.preempting = true;
              void startPreemptedUserDrain(this, state, originalPrompt);
              return undefined;
            }
            if (state.graceTimer === undefined) {
              state.graceTimer = setTimeout(() => {
                state.graceTimer = undefined;
                if (state.disposed || state.preempting || state.deferredUserPrompts.length === 0) {
                  return;
                }
                state.skipThresholdCompaction = true;
                state.preempting = true;
                if (this.isCompacting === true) {
                  abortActiveWorkForUser(this, state);
                }
                void startPreemptedUserDrain(this, state, originalPrompt);
              }, graceMs);
              state.graceTimer.unref?.();
            }
            return undefined;
          }
          // Cancel a pure retry sleep immediately (no active work to preserve), then enqueue
          // through Pi's native steering queue with a bounded grace timer before escalating.
          if (this.isRetrying === true) {
            this.abortRetry?.();
          }
          const beforeSteeringLength = Array.isArray(this._steeringMessages)
            ? this._steeringMessages.length
            : 0;
          const steerOptions = { ...(options ?? {}), streamingBehavior: "steer" };
          const result = await originalPrompt.call(this, text, steerOptions);
          const queuedText =
            Array.isArray(this._steeringMessages) &&
            this._steeringMessages.length > beforeSteeringLength
              ? this._steeringMessages[beforeSteeringLength]
              : text;
          const stillQueued =
            !Array.isArray(this._steeringMessages) || this._steeringMessages.includes(queuedText);
          if (
            stillQueued &&
            (this.isStreaming === true || this.isCompacting === true || this.isRetrying === true)
          ) {
            state.pendingGraceSteers.push({
              alreadyExpanded: true,
              options,
              queuedText,
              text,
            });
            armUserSteerGraceTimer(this, state, originalPrompt, graceMs);
          }
          return result;
        }
        state.userRunDepth += 1;
        try {
          return await originalPrompt.call(this, text, options);
        } finally {
          state.userRunDepth -= 1;
          if (!hasUserPriority(this, state) && !this.isStreaming && !this.isCompacting) {
            scheduleDeferredExtensionFlush(this, state, originalPrompt);
          }
        }
      },
    });
    Object.defineProperty(sessionPrototype, USER_PROMPT_PRIORITY_PATCH_MARKER, { value: true });
  }

  if (modePrototype !== undefined && modePrototype[USER_COMPACTION_QUEUE_PATCH_MARKER] !== true) {
    const queueDescriptor = Object.getOwnPropertyDescriptor(
      modePrototype,
      "queueCompactionMessage",
    );
    const flushDescriptor = Object.getOwnPropertyDescriptor(modePrototype, "flushCompactionQueue");
    if (queueDescriptor && typeof queueDescriptor.value === "function") {
      const originalQueueCompactionMessage = queueDescriptor.value;
      Object.defineProperty(modePrototype, "queueCompactionMessage", {
        ...queueDescriptor,
        value(text, mode) {
          const session = this.session;
          const state = session ? getUserPriorityState(session) : undefined;
          if (state !== undefined) {
            state.pendingCompactionUserCount += 1;
          }
          const result = originalQueueCompactionMessage.call(this, text, mode);
          if (
            mode === "steer" &&
            session !== undefined &&
            state !== undefined &&
            state.activeCompactionReason !== "overflow"
          ) {
            armCompactionGraceTimer(this, session, state, graceMs);
          }
          return result;
        },
      });
    }
    if (flushDescriptor && typeof flushDescriptor.value === "function") {
      const originalFlushCompactionQueue = flushDescriptor.value;
      Object.defineProperty(modePrototype, "flushCompactionQueue", {
        ...flushDescriptor,
        async value(...args) {
          const session = this.session;
          const state = session ? getUserPriorityState(session) : undefined;
          if (state !== undefined) {
            clearCompactionGraceTimer(state);
          }
          try {
            return await originalFlushCompactionQueue.apply(this, args);
          } finally {
            if (state !== undefined) {
              state.pendingCompactionUserCount = 0;
              const originalPrompt = session?.[ORIGINAL_SESSION_PROMPT_SYMBOL];
              if (
                typeof originalPrompt === "function" &&
                !hasUserPriority(session, state) &&
                !session.isStreaming &&
                !session.isCompacting
              ) {
                scheduleDeferredExtensionFlush(session, state, originalPrompt);
              }
            }
          }
        },
      });
    }
    Object.defineProperty(modePrototype, USER_COMPACTION_QUEUE_PATCH_MARKER, { value: true });
  }
  return "installed";
}

const packageRoot = process.env.PI_CODING_AGENT_PACKAGE_ROOT;
delete process.env.PI_CODING_AGENT_PACKAGE_ROOT;
if (packageRoot !== undefined) {
  const entryUrl = pathToFileURL(`${packageRoot}/dist/index.js`).href;
  const codingAgent = await import(entryUrl);
  installCompactionSingleFlight(codingAgent.AgentSession);
  installCompactionPreparationReliability(codingAgent.AgentSession);
  installCompactionEventReliability(codingAgent.AgentSession);
  installLatestCompactionEventEntry(codingAgent.ExtensionRunner);
  installLargeSessionStatusRenderThrottle(codingAgent.InteractiveMode);
  installCompactCommandVisibility(codingAgent.InteractiveMode);
  installGracefulReload(codingAgent.InteractiveMode);
  installFooterRenderCache(codingAgent.FooterComponent);
  installExtensionUiRenderDedupe(codingAgent.InteractiveMode);
  installUserPromptPriority(codingAgent.AgentSession, codingAgent.InteractiveMode);
}
