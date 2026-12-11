// This TypeScript file is executed with Bun.
import type {
  BeforeProviderRequestEvent,
  BoundaryResult,
  ExtensionAPI,
  ExtensionContext,
  MessageStartEvent,
  MessageUpdateEvent,
  TurnEndEvent,
} from "@earendil-works/pi-coding-agent";
import { sanitizeReasoningPayload } from "./reasoning-hygiene.ts";
import {
  describeRepetitionMatch,
  detectRepetitionLoop,
  type RepetitionMatch,
  type StreamBlockKind,
} from "./repetition-detector.ts";
export {
  describeRepetitionMatch,
  detectRepetitionLoop,
  type RepetitionMatch,
  type StreamBlockKind,
} from "./repetition-detector.ts";

export interface StreamLoopContext {
  readonly abort: ExtensionContext["abort"];
  readonly sessionManager: Pick<ExtensionContext["sessionManager"], "getSessionId">;
  readonly ui: Pick<ExtensionContext["ui"], "notify">;
}

export interface StreamLoopHost {
  readonly events: Pick<ExtensionAPI["events"], "emit">;
  readonly sendMessage: ExtensionAPI["sendMessage"];
  readonly on: {
    (
      event: "session_start" | "session_tree" | "session_shutdown" | "agent_settled",
      handler: () => void,
    ): void;
    (event: "message_start", handler: (event: MessageStartEvent) => void): void;
    (
      event: "message_update",
      handler: (event: MessageUpdateEvent, context: StreamLoopContext) => void,
    ): void;
    (
      event: "before_provider_request",
      handler: (event: BeforeProviderRequestEvent) => unknown,
    ): void;
    (event: "turn_end", handler: (event: TurnEndEvent) => BoundaryResult | undefined): void;
  };
}

export const STREAM_LOOP_RECOVERY_CHANNEL = "pi:effort:stream-loop-recovery:v1";
export const RECOVERY_MESSAGE_TYPE = "pi-effort-loop-recovery";

const WINDOW_CHARS = 4096;
const CHECK_STRIDE = 128;
const MAX_CONSECUTIVE_RECOVERIES = 2;

function recoveryPrompt(match: RepetitionMatch): string {
  return `Your previous response was stopped because it entered a repetitive ${match.kind} loop (${describeRepetitionMatch(match)}) and was omitted from context. Do not deliberate in circles; immediately issue the next concrete tool call or state a concise answer or blocker.`;
}

export class StreamLoopGuard {
  readonly #pi: StreamLoopHost;
  #block: StreamBlockKind | undefined = undefined;
  #tail = "";
  #sinceCheck = 0;
  #abortedCurrentMessage = false;
  #pendingOmit = false;
  #pendingRecovery: RepetitionMatch | undefined = undefined;
  #consecutiveRecoveries = 0;

  constructor(pi: StreamLoopHost) {
    this.#pi = pi;
  }

  resetSession(): void {
    this.#resetBuffer();
    this.#abortedCurrentMessage = false;
    this.#pendingOmit = false;
    this.#pendingRecovery = undefined;
    this.#consecutiveRecoveries = 0;
  }

  messageStart(role: string): void {
    if (role !== "assistant") {
      return;
    }
    this.#resetBuffer();
    this.#abortedCurrentMessage = false;
  }

  messageUpdate(event: MessageUpdateEvent, context: StreamLoopContext): void {
    const streamEvent = event.assistantMessageEvent;
    if (streamEvent.type === "thinking_start" || streamEvent.type === "text_start") {
      this.#startBlock(streamEvent.type === "thinking_start" ? "thinking" : "text");
    } else if (streamEvent.type === "thinking_end" || streamEvent.type === "text_end") {
      this.#resetBuffer();
    } else if (streamEvent.type === "thinking_delta") {
      this.#appendDelta("thinking", streamEvent.delta, context);
    } else if (streamEvent.type === "text_delta") {
      this.#appendDelta("text", streamEvent.delta, context);
    }
  }

  turnEnd(event: TurnEndEvent): BoundaryResult | undefined {
    if (event.message.role !== "assistant") {
      return undefined;
    }
    const wasGuardAbort = this.#pendingOmit && event.message.stopReason === "aborted";
    this.#pendingOmit = false;
    if (wasGuardAbort) {
      return {
        entries: [
          {
            type: "context_edit",
            targetId: event.messageEntryId,
            replacement: null,
          },
        ],
      };
    }
    if (event.message.stopReason !== "aborted") {
      this.#pendingRecovery = undefined;
      this.#consecutiveRecoveries = 0;
    }
    return undefined;
  }

  agentSettled(): void {
    const recovery = this.#pendingRecovery;
    if (recovery === undefined) {
      return;
    }
    this.#pendingRecovery = undefined;
    this.#consecutiveRecoveries += 1;
    this.#pi.sendMessage(
      {
        customType: RECOVERY_MESSAGE_TYPE,
        content: recoveryPrompt(recovery),
        display: true,
      },
      { triggerTurn: true },
    );
  }

  #startBlock(kind: StreamBlockKind): void {
    this.#block = kind;
    this.#tail = "";
    this.#sinceCheck = 0;
  }

  #resetBuffer(): void {
    this.#block = undefined;
    this.#tail = "";
    this.#sinceCheck = 0;
  }

  #triggerLoopAbort(match: RepetitionMatch, context: StreamLoopContext): void {
    this.#abortedCurrentMessage = true;
    this.#pendingOmit = true;
    const detail = describeRepetitionMatch(match);
    if (this.#consecutiveRecoveries < MAX_CONSECUTIVE_RECOVERIES) {
      this.#pendingRecovery = match;
      this.#pi.events.emit(STREAM_LOOP_RECOVERY_CHANNEL, {
        sessionId: context.sessionManager.getSessionId(),
      });
      context.ui.notify(
        `Stopped a repetitive ${match.kind} loop (${detail}); omitting the stalled turn and retrying cleanly (${String(this.#consecutiveRecoveries + 1)}/${String(MAX_CONSECUTIVE_RECOVERIES)}).`,
        "warning",
      );
    } else {
      this.#pendingRecovery = undefined;
      context.ui.notify(
        `Stopped a repetitive ${match.kind} loop (${detail}); auto-retry limit reached. Inspect or adjust effort/model before continuing.`,
        "warning",
      );
    }
    context.abort();
  }

  #appendDelta(kind: StreamBlockKind, delta: string, context: StreamLoopContext): void {
    if (this.#abortedCurrentMessage || delta.length === 0) {
      return;
    }
    if (this.#block !== kind) {
      this.#startBlock(kind);
    }
    const combined = this.#tail + delta;
    this.#tail = combined.length > WINDOW_CHARS ? combined.slice(-WINDOW_CHARS) : combined;
    this.#sinceCheck += delta.length;
    if (this.#sinceCheck < CHECK_STRIDE) {
      return;
    }
    this.#sinceCheck = 0;
    const match = detectRepetitionLoop(this.#tail, kind);
    if (match !== undefined) {
      this.#triggerLoopAbort(match, context);
    }
  }
}

export default function streamLoopGuard(pi: StreamLoopHost): void {
  const guard = new StreamLoopGuard(pi);
  pi.on("before_provider_request", (event) => sanitizeReasoningPayload(event.payload));
  pi.on("session_start", () => guard.resetSession());
  pi.on("session_tree", () => guard.resetSession());
  pi.on("session_shutdown", () => guard.resetSession());
  pi.on("message_start", (event) => guard.messageStart(event.message.role));
  pi.on("message_update", (event, context) => guard.messageUpdate(event, context));
  pi.on("turn_end", (event) => guard.turnEnd(event));
  pi.on("agent_settled", () => guard.agentSettled());
}
