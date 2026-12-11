// This TypeScript file is executed with Bun.
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type {
  BeforeProviderRequestEvent,
  BoundaryResult,
  ExtensionAPI,
  ExtensionContext,
  MessageStartEvent,
  MessageUpdateEvent,
  ToolResultEvent,
  ToolResultEventResult,
  TurnEndEvent,
} from "@earendil-works/pi-coding-agent";
import { AnthropicPrefixBinder } from "./anthropic-prefix-binding.ts";
import { sanitizeReasoningPayload } from "./reasoning-hygiene.ts";
import { RepeatToolReminder } from "./repeat-tool-reminder.ts";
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
    (
      event: "tool_result",
      handler: (event: ToolResultEvent) => ToolResultEventResult | undefined,
    ): void;
    (
      event: "turn_end",
      handler: (event: TurnEndEvent, context?: StreamLoopContext) => BoundaryResult | undefined,
    ): void;
  };
}

export const STREAM_LOOP_RECOVERY_CHANNEL = "pi:effort:stream-loop-recovery:v1";
export const RECOVERY_MESSAGE_TYPE = "pi-effort-loop-recovery";

const WINDOW_CHARS = 4096;
const CHECK_STRIDE = 128;
const MAX_CONSECUTIVE_RECOVERIES = 2;

type RecoveryReason =
  | { readonly type: "repetition"; readonly match: RepetitionMatch }
  | { readonly type: "empty-stop" };

function recoveryPrompt(reason: RecoveryReason): string {
  if (reason.type === "empty-stop") {
    return "Your previous response ended with an empty output and was omitted from context. Continue directly with the next concrete tool call or state a concise answer or blocker.";
  }
  const { match } = reason;
  return `Your previous response was stopped because it entered a repetitive ${match.kind} loop (${describeRepetitionMatch(match)}) and was omitted from context. Do not deliberate in circles; immediately issue the next concrete tool call or state a concise answer or blocker.`;
}

function isEmptyAssistantMessage(message: AssistantMessage): boolean {
  if (message.stopReason !== "stop") {
    return false;
  }
  return !message.content.some((block) => {
    if (block.type === "toolCall") {
      return true;
    }
    if (block.type === "text") {
      return block.text.trim().length > 0;
    }
    return block.thinking.trim().length > 0;
  });
}

function omitTurnEntry(targetId: string): BoundaryResult {
  return {
    entries: [
      {
        type: "context_edit",
        targetId,
        replacement: null,
      },
    ],
  };
}

export class StreamLoopGuard {
  readonly #pi: StreamLoopHost;
  #block: StreamBlockKind | undefined = undefined;
  #tail = "";
  #sinceCheck = 0;
  #abortedCurrentMessage = false;
  #pendingOmit = false;
  #pendingRecovery: RecoveryReason | undefined = undefined;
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

  turnEnd(event: TurnEndEvent, context?: StreamLoopContext): BoundaryResult | undefined {
    if (event.message.role !== "assistant") {
      return undefined;
    }
    const wasGuardAbort = this.#pendingOmit && event.message.stopReason === "aborted";
    this.#pendingOmit = false;
    if (wasGuardAbort) {
      return omitTurnEntry(event.messageEntryId);
    }
    if (context !== undefined && isEmptyAssistantMessage(event.message)) {
      return this.#recoverEmptyStop(event.messageEntryId, context);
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

  #recoverEmptyStop(
    messageEntryId: string,
    context: StreamLoopContext,
  ): BoundaryResult | undefined {
    if (this.#consecutiveRecoveries >= MAX_CONSECUTIVE_RECOVERIES) {
      this.#pendingRecovery = undefined;
      context.ui.notify(
        "Model returned an empty response; auto-retry limit reached. Retry or switch models to continue.",
        "warning",
      );
      return undefined;
    }
    this.#pendingRecovery = { type: "empty-stop" };
    this.#pi.events.emit(STREAM_LOOP_RECOVERY_CHANNEL, {
      sessionId: context.sessionManager.getSessionId(),
    });
    context.ui.notify(
      `Model returned an empty response; omitting the empty turn and retrying cleanly (${String(this.#consecutiveRecoveries + 1)}/${String(MAX_CONSECUTIVE_RECOVERIES)}).`,
      "warning",
    );
    return omitTurnEntry(messageEntryId);
  }

  #triggerLoopAbort(match: RepetitionMatch, context: StreamLoopContext): void {
    this.#abortedCurrentMessage = true;
    this.#pendingOmit = true;
    const detail = describeRepetitionMatch(match);
    if (this.#consecutiveRecoveries < MAX_CONSECUTIVE_RECOVERIES) {
      this.#pendingRecovery = { type: "repetition", match };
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
  const prefixBinder = new AnthropicPrefixBinder();
  const repeatReminder = new RepeatToolReminder();
  const resetAll = (): void => {
    guard.resetSession();
    prefixBinder.reset();
    repeatReminder.reset();
  };
  pi.on("before_provider_request", (event) => {
    const afterReasoning = sanitizeReasoningPayload(event.payload);
    const afterAnthropic = prefixBinder.sanitizePayload(afterReasoning ?? event.payload);
    return afterAnthropic ?? afterReasoning;
  });
  pi.on("session_start", resetAll);
  pi.on("session_tree", resetAll);
  pi.on("session_shutdown", resetAll);
  pi.on("message_start", (event) => {
    if (event.message.role === "user") {
      repeatReminder.reset();
    }
    guard.messageStart(event.message.role);
  });
  pi.on("message_update", (event, context) => guard.messageUpdate(event, context));
  pi.on("tool_result", (event) => {
    const reminder = repeatReminder.observe(event.toolName, event.input, event.isError);
    return reminder === undefined
      ? undefined
      : { content: [...event.content, { type: "text", text: reminder }] };
  });
  pi.on("turn_end", (event, context) => guard.turnEnd(event, context));
  pi.on("agent_settled", () => guard.agentSettled());
}
