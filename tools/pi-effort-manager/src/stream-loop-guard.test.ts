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
  describeRepetitionMatch,
  detectRepetitionLoop,
  RECOVERY_MESSAGE_TYPE,
  STREAM_LOOP_RECOVERY_CHANNEL,
  StreamLoopGuard,
  type StreamLoopContext,
  type StreamLoopHost,
} from "./stream-loop-guard.ts";

const LOOP_CHUNK = "Emit.\n\nLet me do it.\n\nLet me emit.\n\nLet me do it.\n\n".repeat(12);

function assistantMessage(stopReason: AssistantMessage["stopReason"]): AssistantMessage {
  return {
    role: "assistant",
    content: [],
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

interface MockHostBundle {
  readonly host: StreamLoopHost;
  readonly emit: ReturnType<typeof vi.fn>;
  readonly sendMessage: ReturnType<typeof vi.fn>;
  readonly events: string[];
  readonly fireVoid: (
    name: "session_start" | "session_tree" | "session_shutdown" | "agent_settled",
  ) => void;
  readonly fireMessageStart: (event: MessageStartEvent) => void;
  readonly fireMessageUpdate: (event: MessageUpdateEvent, context: StreamLoopContext) => void;
  readonly fireBeforeRequest: (event: BeforeProviderRequestEvent) => unknown;
  readonly fireToolResult: (event: ToolResultEvent) => ToolResultEventResult | undefined;
  readonly fireTurnEnd: (
    event: TurnEndEvent,
    context?: StreamLoopContext,
  ) => BoundaryResult | undefined;
}

function createHostBundle(): MockHostBundle {
  const emit = vi.fn();
  const sendMessage = vi.fn();
  const events: string[] = [];
  const voidHandlers = new Map<string, () => void>();
  let onMessageStart: ((event: MessageStartEvent) => void) | undefined;
  let onMessageUpdate:
    | ((event: MessageUpdateEvent, context: StreamLoopContext) => void)
    | undefined;
  let onBeforeRequest: ((event: BeforeProviderRequestEvent) => unknown) | undefined;
  let onToolResult: ((event: ToolResultEvent) => ToolResultEventResult | undefined) | undefined;
  let onTurnEnd:
    | ((event: TurnEndEvent, context?: StreamLoopContext) => BoundaryResult | undefined)
    | undefined;

  const on: StreamLoopHost["on"] = (
    event: string,
    handler:
      | (() => void)
      | ((event: MessageStartEvent) => void)
      | ((event: MessageUpdateEvent, context: StreamLoopContext) => void)
      | ((event: BeforeProviderRequestEvent) => unknown)
      | ((event: ToolResultEvent) => ToolResultEventResult | undefined)
      | ((event: TurnEndEvent, context?: StreamLoopContext) => BoundaryResult | undefined),
  ): void => {
    events.push(event);
    if (
      event === "session_start" ||
      event === "session_tree" ||
      event === "session_shutdown" ||
      event === "agent_settled"
    ) {
      voidHandlers.set(event, handler as () => void);
    } else if (event === "message_start") {
      onMessageStart = handler as (event: MessageStartEvent) => void;
    } else if (event === "message_update") {
      onMessageUpdate = handler as (event: MessageUpdateEvent, context: StreamLoopContext) => void;
    } else if (event === "before_provider_request") {
      onBeforeRequest = handler as (event: BeforeProviderRequestEvent) => unknown;
    } else if (event === "tool_result") {
      onToolResult = handler as (event: ToolResultEvent) => ToolResultEventResult | undefined;
    } else if (event === "turn_end") {
      onTurnEnd = handler as (
        event: TurnEndEvent,
        context?: StreamLoopContext,
      ) => BoundaryResult | undefined;
    }
  };

  return {
    host: { events: { emit }, on, sendMessage },
    emit,
    sendMessage,
    events,
    fireVoid: (name): void => voidHandlers.get(name)?.(),
    fireMessageStart: (event): void => onMessageStart?.(event),
    fireMessageUpdate: (event, context): void => onMessageUpdate?.(event, context),
    fireBeforeRequest: (event): unknown => onBeforeRequest?.(event),
    fireToolResult: (event): ToolResultEventResult | undefined => onToolResult?.(event),
    fireTurnEnd: (event, context): BoundaryResult | undefined => onTurnEnd?.(event, context),
  };
}

function createHarness(): {
  readonly guard: StreamLoopGuard;
  readonly emit: ReturnType<typeof vi.fn>;
  readonly sendMessage: ReturnType<typeof vi.fn>;
  readonly abort: ReturnType<typeof vi.fn>;
  readonly notify: ReturnType<typeof vi.fn>;
  readonly context: StreamLoopContext;
} {
  const bundle = createHostBundle();
  const abort = vi.fn();
  const notify = vi.fn();
  const context: StreamLoopContext = {
    abort,
    sessionManager: {
      getSessionId: (): string => "session-1",
    },
    ui: { notify },
  };
  return {
    guard: new StreamLoopGuard(bundle.host),
    emit: bundle.emit,
    sendMessage: bundle.sendMessage,
    abort,
    notify,
    context,
  };
}

function deltaEvent(type: "thinking_delta" | "text_delta", delta: string): MessageUpdateEvent {
  return {
    type: "message_update",
    message: assistantMessage("stop"),
    assistantMessageEvent: {
      type,
      contentIndex: 0,
      delta,
      partial: assistantMessage("stop"),
    },
  };
}

function turnEndEvent(
  stopReason: AssistantMessage["stopReason"],
  messageEntryId: string,
): TurnEndEvent {
  return {
    type: "turn_end",
    turnIndex: 0,
    message: assistantMessage(stopReason),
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

function runLoopingTurn(
  harness: ReturnType<typeof createHarness>,
  entryId: string,
): BoundaryResult | undefined {
  harness.guard.messageStart("assistant");
  harness.guard.messageUpdate(deltaEvent("thinking_delta", LOOP_CHUNK), harness.context);
  const boundary = harness.guard.turnEnd(turnEndEvent("aborted", entryId));
  harness.guard.agentSettled();
  return boundary;
}

it("detects periodic cycles, symbol spam, and jittered self-talk attractors", () => {
  expect(detectRepetitionLoop(LOOP_CHUNK, "thinking")).toMatchObject({
    kind: "thinking",
    reason: "periodic",
  });

  const longParagraphCycle =
    "Reviewing the exact same unchanged hypothesis again without calling any tool or changing plan.\n".repeat(
      8,
    );
  expect(detectRepetitionLoop(longParagraphCycle, "thinking")).toMatchObject({
    kind: "thinking",
    reason: "periodic",
  });

  expect(detectRepetitionLoop("....".repeat(450), "thinking")).toMatchObject({
    kind: "thinking",
    reason: "symbol-spam",
  });

  const jitterPattern = [
    "Emit.",
    "Let me do it.",
    "Let me emit.",
    "OK.",
    "Let me do it.",
    "Emit.",
    "Let me do it.",
    "Let me emit.",
    "Let me do it.",
    "OK.",
    "Emit.",
    "Let me do it.",
    "Let me emit.",
    "Let me do it.",
    "Let me do it.",
    "Emit.",
    "Let me emit.",
    "OK.",
    "Let me do it.",
    "Emit.",
    "Let me do it.",
    "Let me emit.",
    "OK.",
    "Let me do it.",
    "Let me do it.",
    "Emit.",
    "Let me emit.",
    "Let me do it.",
  ];
  const jitteredLines = `Planning the next targeted bash check.\n\n${jitterPattern.join("\n\n")}\n\n${jitterPattern.slice(0, 12).join("\n\n")}`;
  const jitterMatch = detectRepetitionLoop(jitteredLines, "thinking");
  expect(jitterMatch).toMatchObject({
    kind: "thinking",
    reason: "low-diversity-lines",
    sample: "Let me do it.",
  });
  if (jitterMatch !== undefined) {
    expect(describeRepetitionMatch(jitterMatch)).toMatch(/4 repeating lines/u);
  }

  const textCycle = "Repeated assistant text line without progress.\n".repeat(30);
  expect(detectRepetitionLoop(textCycle, "text")).toMatchObject({
    kind: "text",
    reason: "periodic",
  });
});

it("detects rotating 6-phrase self-talk filler loops like session 01a2627f line 5286", () => {
  const rotatingSixPhrases = [
    "Let me do it.",
    "OK.",
    "Let me do it.",
    "I'll issue.",
    "Let me do it.",
    "Issuing.",
    "Let me do it.",
    "Let me issue.",
    "Let me do it.",
    "Let me run.",
    "Let me do it.",
    "OK.",
    "Let me do it.",
    "Running.",
    "Let me do it.",
    "Issuing.",
    "Let me do it.",
    "I'll issue.",
    "Let me do it.",
    "Let me run.",
    "Let me do it.",
    "OK.",
    "Let me do it.",
    "Let me issue.",
  ];
  expect(
    detectRepetitionLoop(
      `Deciding layout lever for caption plan.\n\n${rotatingSixPhrases.join("\n\n")}\n\n${rotatingSixPhrases.slice(0, 8).join("\n\n")}`,
      "thinking",
    ),
  ).toMatchObject({
    kind: "thinking",
    reason: "low-diversity-lines",
    sample: "Let me do it.",
  });
});

it("does not trigger false positives on normal reasoning, tables, or nested JSON", () => {
  expect(detectRepetitionLoop("short thinking", "thinking")).toBeUndefined();

  const distinctReasoning = Array.from(
    { length: 40 },
    (_unused, index) =>
      `Step ${String(index)}: inspect module_${String(index)}.ts for edge case ${String(index * 7)}.`,
  ).join("\n");
  expect(detectRepetitionLoop(distinctReasoning, "thinking")).toBeUndefined();

  const markdownTable = [
    "| col_a | col_b | col_c |",
    "| --- | --- | --- |",
    ...Array.from(
      { length: 30 },
      (_unused, index) => `| row_${String(index)} | value_${String(index)} | ok_${String(index)} |`,
    ),
  ].join("\n");
  expect(detectRepetitionLoop(markdownTable, "text")).toBeUndefined();

  const nestedBraces = `${"{\n".repeat(40)}${"}\n".repeat(40)}`;
  expect(detectRepetitionLoop(nestedBraces, "thinking")).toBeUndefined();

  const singleLongParagraph = `${"Analyzing the full pipeline architecture and verifying every step carefully without looping across distinct modules and test cases. ".repeat(4)}Final unique verification note for this single paragraph.`;
  expect(detectRepetitionLoop(singleLongParagraph, "thinking")).toBeUndefined();

  const symbolLines = `${"Inspecting punctuation:\n".repeat(2)}${Array.from(
    { length: 28 },
    (_unused, index) => (index % 2 === 0 ? "----" : "====="),
  ).join("\n")}\n${".".repeat(400)}`;
  expect(detectRepetitionLoop(symbolLines, "thinking")).toBeUndefined();

  const balancedFourLines = [
    "alpha option checked",
    "beta option checked",
    "gamma option checked",
    "delta option checked",
  ];
  const balancedOrder = [0, 1, 2, 3, 3, 2, 1, 0, 1, 0, 3, 2, 2, 3, 0, 1, 0, 2, 1, 3, 3, 1, 2, 0];
  const balancedBlock = balancedOrder.map((slot) => balancedFourLines[slot] ?? "").join("\n");
  expect(
    detectRepetitionLoop(`Preface ${"z".repeat(40)}\n${balancedBlock}`, "thinking"),
  ).toBeUndefined();
});

it("aborts a looping stream, omits the corrupted entry, and triggers clean recovery", () => {
  const harness = createHarness();
  harness.guard.messageStart("assistant");
  harness.guard.messageUpdate(deltaEvent("thinking_delta", LOOP_CHUNK), harness.context);
  harness.guard.messageUpdate(deltaEvent("thinking_delta", LOOP_CHUNK), harness.context);
  expect(harness.abort).toHaveBeenCalledTimes(1);
  expect(harness.emit).toHaveBeenCalledWith(STREAM_LOOP_RECOVERY_CHANNEL, {
    sessionId: "session-1",
  });
  expect(harness.notify).toHaveBeenCalledWith(
    expect.stringMatching(/retrying cleanly \(1\/2\)/u),
    "warning",
  );
  expect(harness.guard.turnEnd(turnEndEvent("aborted", "entry-1"))).toStrictEqual({
    entries: [{ type: "context_edit", targetId: "entry-1", replacement: null }],
  });
  harness.guard.agentSettled();
  expect(harness.sendMessage).toHaveBeenCalledWith(
    expect.objectContaining({ customType: RECOVERY_MESSAGE_TYPE, display: true }),
    { triggerTurn: true },
  );
});

it("stops auto-retrying after the consecutive limit and resets after a clean turn", () => {
  const harness = createHarness();
  expect(runLoopingTurn(harness, "entry-1")).toStrictEqual({
    entries: [{ type: "context_edit", targetId: "entry-1", replacement: null }],
  });
  expect(runLoopingTurn(harness, "entry-2")).toStrictEqual({
    entries: [{ type: "context_edit", targetId: "entry-2", replacement: null }],
  });
  expect(runLoopingTurn(harness, "entry-3")).toStrictEqual({
    entries: [{ type: "context_edit", targetId: "entry-3", replacement: null }],
  });
  expect(harness.abort).toHaveBeenCalledTimes(3);
  expect(harness.emit).toHaveBeenCalledTimes(2);
  expect(harness.sendMessage).toHaveBeenCalledTimes(2);
  expect(harness.notify).toHaveBeenLastCalledWith(
    expect.stringMatching(/auto-retry limit reached/u),
    "warning",
  );

  harness.guard.messageStart("assistant");
  expect(harness.guard.turnEnd(turnEndEvent("stop", "entry-4"))).toBeUndefined();
  runLoopingTurn(harness, "entry-5");
  expect(harness.emit).toHaveBeenCalledTimes(3);
  expect(harness.sendMessage).toHaveBeenCalledTimes(3);
});

it("ignores manual user aborts and non-assistant messages", () => {
  const harness = createHarness();
  harness.guard.messageStart("user");
  expect(
    harness.guard.turnEnd({
      ...turnEndEvent("aborted", "user-entry"),
      message: { role: "user", content: "hi", timestamp: 0 },
    }),
  ).toBeUndefined();
  expect(harness.guard.turnEnd(turnEndEvent("aborted", "manual-abort"))).toBeUndefined();
  harness.guard.agentSettled();
  expect(harness.sendMessage).not.toHaveBeenCalled();
});

it("wires every Pi lifecycle event through streamLoopGuard", () => {
  const harness = createHarness();
  const bundle = createHostBundle();
  const partial = assistantMessage("stop");
  streamLoopGuard(bundle.host);
  expect(bundle.events).toStrictEqual([
    "before_provider_request",
    "session_start",
    "session_tree",
    "session_shutdown",
    "message_start",
    "message_update",
    "tool_result",
    "turn_end",
    "agent_settled",
  ]);
  expect(
    bundle.fireBeforeRequest({
      type: "before_provider_request",
      payload: {
        messages: [
          { role: "assistant", content: "old", reasoning_content: "Let me do it." },
          { role: "user", content: "recovery prompt" },
        ],
      },
    }),
  ).toStrictEqual({
    messages: [
      { role: "assistant", content: "old", reasoning_content: "" },
      { role: "user", content: "recovery prompt" },
    ],
  });
  bundle.fireVoid("session_start");
  bundle.fireVoid("session_tree");
  bundle.fireVoid("session_shutdown");
  bundle.fireMessageStart({ type: "message_start", message: partial });
  bundle.fireMessageUpdate(
    {
      type: "message_update",
      message: partial,
      assistantMessageEvent: { type: "thinking_start", contentIndex: 0, partial },
    },
    harness.context,
  );
  bundle.fireMessageUpdate(
    {
      type: "message_update",
      message: partial,
      assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "", partial },
    },
    harness.context,
  );
  bundle.fireMessageUpdate(
    {
      type: "message_update",
      message: partial,
      assistantMessageEvent: { type: "text_start", contentIndex: 0, partial },
    },
    harness.context,
  );
  bundle.fireMessageUpdate(deltaEvent("text_delta", "hello"), harness.context);
  bundle.fireMessageUpdate(
    {
      type: "message_update",
      message: partial,
      assistantMessageEvent: { type: "text_end", contentIndex: 0, content: "hello", partial },
    },
    harness.context,
  );
  bundle.fireMessageUpdate(
    {
      type: "message_update",
      message: partial,
      assistantMessageEvent: { type: "start", partial },
    },
    harness.context,
  );
  expect(bundle.fireTurnEnd(turnEndEvent("stop", "ok-entry"))).toBeUndefined();
  bundle.fireVoid("agent_settled");
});
