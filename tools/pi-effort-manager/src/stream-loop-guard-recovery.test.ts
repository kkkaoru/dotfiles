// This TypeScript file is executed with Bun.
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type {
  BeforeProviderRequestEvent,
  BoundaryResult,
  MessageStartEvent,
  MessageUpdateEvent,
  ToolResultEvent,
  ToolResultEventResult,
  TurnEndEvent,
} from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import streamLoopGuard, {
  RECOVERY_MESSAGE_TYPE,
  STREAM_LOOP_RECOVERY_CHANNEL,
  StreamLoopGuard,
  type StreamLoopContext,
  type StreamLoopHost,
} from "./stream-loop-guard.ts";

function assistantMessage(
  stopReason: AssistantMessage["stopReason"],
  content: AssistantMessage["content"] = [],
): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: "openai-completions",
    provider: "cloudflare-ai-gateway",
    model: "workers-ai/@cf/deepseek-ai/deepseek-v4.1-flash-1017",
    timestamp: 0,
    stopReason,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
}

function turnEndEvent(
  stopReason: AssistantMessage["stopReason"],
  messageEntryId: string,
  content: AssistantMessage["content"] = [],
): TurnEndEvent {
  return {
    type: "turn_end",
    turnIndex: 0,
    message: assistantMessage(stopReason, content),
    toolResults: [],
    messageEntryId,
    toolResultEntryIds: [],
    entries: [],
    continue: false,
    outcome: stopReason === "aborted" ? "aborted" : "completed",
    context: {
      contextEntries: [],
      contextMessages: [],
      llmMessages: [],
      pendingMessages: [],
      canContinue: true,
    },
  };
}

it("recovers cleanly from degenerate empty stop completions up to the retry limit", () => {
  const emit = vi.fn();
  const sendMessage = vi.fn();
  const notify = vi.fn();
  const host: StreamLoopHost = {
    events: { emit },
    sendMessage,
    on: vi.fn(),
  };
  const context: StreamLoopContext = {
    abort: vi.fn(),
    sessionManager: { getSessionId: (): string => "session-empty" },
    ui: { notify },
  };
  const guard = new StreamLoopGuard(host);

  expect(guard.turnEnd(turnEndEvent("stop", "empty-1"), context)).toStrictEqual({
    entries: [{ type: "context_edit", targetId: "empty-1", replacement: null }],
  });
  expect(emit).toHaveBeenCalledWith(STREAM_LOOP_RECOVERY_CHANNEL, { sessionId: "session-empty" });
  guard.agentSettled();
  expect(sendMessage).toHaveBeenCalledWith(
    {
      customType: RECOVERY_MESSAGE_TYPE,
      content: expect.stringContaining("empty output"),
      display: true,
    },
    { triggerTurn: true },
  );

  expect(guard.turnEnd(turnEndEvent("stop", "empty-2"), context)).toBeDefined();
  guard.agentSettled();
  expect(guard.turnEnd(turnEndEvent("stop", "empty-3"), context)).toBeUndefined();
  expect(notify).toHaveBeenLastCalledWith(
    expect.stringContaining("auto-retry limit reached"),
    "warning",
  );

  // Non-empty stop responses (text, toolCall, thinking) and length stops do not trigger empty-stop recovery.
  expect(guard.turnEnd(turnEndEvent("length", "len-1"), context)).toBeUndefined();
  expect(
    guard.turnEnd(turnEndEvent("stop", "ok-1", [{ type: "text", text: "Done." }]), context),
  ).toBeUndefined();
  expect(
    guard.turnEnd(
      turnEndEvent("stop", "ok-2", [{ type: "toolCall", id: "t1", name: "read", arguments: {} }]),
      context,
    ),
  ).toBeUndefined();
  expect(
    guard.turnEnd(turnEndEvent("stop", "ok-3", [{ type: "thinking", thinking: "OK." }]), context),
  ).toBeUndefined();
});

it("wires repeat-tool reminders through tool_result and resets on user message_start", () => {
  let onMessageStart: ((event: MessageStartEvent) => void) | undefined;
  let onToolResult: ((event: ToolResultEvent) => ToolResultEventResult | undefined) | undefined;
  const host: StreamLoopHost = {
    events: { emit: vi.fn() },
    sendMessage: vi.fn(),
    on: (
      event: string,
      handler:
        | (() => void)
        | ((event: MessageStartEvent) => void)
        | ((event: MessageUpdateEvent, context: StreamLoopContext) => void)
        | ((event: BeforeProviderRequestEvent) => unknown)
        | ((event: ToolResultEvent) => ToolResultEventResult | undefined)
        | ((event: TurnEndEvent, context?: StreamLoopContext) => BoundaryResult | undefined),
    ): void => {
      if (event === "message_start") {
        onMessageStart = handler as (event: MessageStartEvent) => void;
      } else if (event === "tool_result") {
        onToolResult = handler as (event: ToolResultEvent) => ToolResultEventResult | undefined;
      }
    },
  };
  streamLoopGuard(host);

  const readResult = {
    type: "tool_result",
    toolCallId: "c1",
    toolName: "read",
    input: { path: "README.md" },
    content: [{ type: "text", text: "ok" }],
    isError: false,
    details: undefined,
  } as ToolResultEvent;

  expect(onToolResult?.(readResult)).toBeUndefined();
  expect(onToolResult?.(readResult)).toBeUndefined();
  const reminded = onToolResult?.(readResult);
  expect(reminded?.content).toHaveLength(2);

  // User interjection resets consecutive repeat count.
  onMessageStart?.({
    type: "message_start",
    message: { role: "user", content: "new prompt", timestamp: 0 },
  });
  expect(onToolResult?.(readResult)).toBeUndefined();
});
