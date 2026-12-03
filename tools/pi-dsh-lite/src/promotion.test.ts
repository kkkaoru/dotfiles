/** Runs with bun. Tests for first-turn release detection. */

import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import type { SessionView } from "./context.ts";
import { branchPromoted, scanSessionPhase, sessionEntries, shouldPromote } from "./promotion.ts";

function userMessage(): UserMessage {
  return { role: "user", content: "hello", timestamp: 1 };
}

function assistantMessage(): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text: "done" }],
    api: "openai-completions",
    provider: "test",
    model: "deepseek-v4",
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: 2,
  };
}

function toolResultMessage(): ToolResultMessage {
  return {
    role: "toolResult",
    toolCallId: "call-1",
    toolName: "bash",
    content: [{ type: "text", text: "ok" }],
    isError: false,
    timestamp: 3,
  };
}

function messageEntry(
  id: string,
  message: UserMessage | AssistantMessage | ToolResultMessage,
): SessionEntry {
  return { type: "message", id, parentId: null, timestamp: "2026-01-01T00:00:00Z", message };
}

function compactionEntry(id: string): SessionEntry {
  return {
    type: "compaction",
    id,
    parentId: null,
    timestamp: "2026-01-01T00:00:00Z",
    summary: "summary",
    firstKeptEntryId: "kept",
    tokensBefore: 100,
  };
}

function view(entries: SessionEntry[]): SessionView {
  return {
    sessionManager: {
      getSessionId: () => "session-1",
      getBranch: () => entries,
    },
    model: { id: "deepseek-v4", name: "DeepSeek", provider: "test" },
  };
}

describe("scanSessionPhase", () => {
  it("returns false for an empty branch", () => {
    expect(scanSessionPhase([])).toBe(false);
  });

  it("detects assistant and tool result activity after the last compaction", () => {
    const userEntry = messageEntry("u1", userMessage());
    const afterCompaction = [
      messageEntry("a1", assistantMessage()),
      compactionEntry("c1"),
      messageEntry("t1", toolResultMessage()),
    ];
    const assistantAfterCompaction = [
      compactionEntry("c1"),
      messageEntry("a2", assistantMessage()),
    ];
    expect(scanSessionPhase([userEntry])).toBe(false);
    expect(scanSessionPhase(afterCompaction)).toBe(true);
    expect(scanSessionPhase(assistantAfterCompaction)).toBe(true);
  });

  it("ignores activity before the last compaction", () => {
    const entries = [
      messageEntry("a1", assistantMessage()),
      compactionEntry("c1"),
      messageEntry("u1", userMessage()),
    ];
    expect(scanSessionPhase(entries)).toBe(false);
  });
});

describe("branchPromoted", () => {
  it("is sticky when any assistant message exists", () => {
    const userEntry = messageEntry("u1", userMessage());
    const assistantEntry = messageEntry("a1", assistantMessage());
    expect(branchPromoted([userEntry])).toBe(false);
    expect(branchPromoted([assistantEntry])).toBe(true);
  });
});

describe("sessionEntries", () => {
  it("reads the current branch", () => {
    const entries = [messageEntry("u1", userMessage())];
    expect(sessionEntries(view(entries))).toStrictEqual(entries);
  });
});

describe("shouldPromote", () => {
  it("combines branch and phase checks", () => {
    const userEntry = messageEntry("u1", userMessage());
    const assistantEntry = messageEntry("a1", assistantMessage());
    const afterCompaction = [compactionEntry("c1"), messageEntry("t1", toolResultMessage())];
    const userView = view([userEntry]);
    const assistantView = view([assistantEntry]);
    const toolResultView = view(afterCompaction);
    expect(shouldPromote(userView)).toBe(false);
    expect(shouldPromote(assistantView)).toBe(true);
    expect(shouldPromote(toolResultView)).toBe(true);
  });
});
