// This TypeScript file is executed with Bun.
import type { Message, ToolResultMessage } from "@earendil-works/pi-ai";
import { expect, it } from "vitest";
import {
  PRUNE_MARKER,
  pruneOversizedToolResults,
  pruneToolResultBlocks,
} from "./tool-result-pruner.ts";

function toolResult(content: ToolResultMessage["content"]): ToolResultMessage {
  return {
    role: "toolResult",
    toolCallId: "call-1",
    toolName: "bash",
    content,
    isError: false,
    timestamp: 0,
  };
}

it("leaves tool results within threshold untouched and middle-prunes oversized text on code-point boundaries", () => {
  expect(pruneToolResultBlocks([{ type: "text", text: "short log" }])).toBeUndefined();

  const emojis = "😀".repeat(120);
  const pruned = pruneToolResultBlocks(
    [
      { type: "text", text: `HEAD:${emojis}` },
      { type: "text", text: "middle-block-dropped-entirely" },
      { type: "image", data: "abc", mimeType: "image/png" },
      { type: "text", text: `${emojis}:TAIL` },
    ],
    { thresholdChars: 100, headChars: 20, tailChars: 20 },
  );
  expect(pruned).toBeDefined();
  expect(pruned).toHaveLength(3);
  expect(pruned?.[0]).toStrictEqual({
    type: "text",
    text: `HEAD:${"😀".repeat(15)}${PRUNE_MARKER}`,
  });
  expect(pruned?.[1]).toStrictEqual({ type: "image", data: "abc", mimeType: "image/png" });
  expect(pruned?.[2]).toStrictEqual({
    type: "text",
    text: `${"😀".repeat(15)}:TAIL`,
  });
});

it("prunes only oversized toolResult messages and preserves user/assistant messages", () => {
  const hugeLog = `START\n${"x".repeat(12_000)}\nEND_FAILURE`;
  const messages: Message[] = [
    { role: "user", content: "Run tests", timestamp: 0 },
    toolResult([{ type: "text", text: hugeLog }]),
    toolResult([{ type: "text", text: "small ok" }]),
  ];
  const next = pruneOversizedToolResults(messages);
  expect(next[0]).toBe(messages[0]);
  expect(next[2]).toBe(messages[2]);
  const [, prunedTool] = next;
  expect(prunedTool?.role).toBe("toolResult");
  if (prunedTool?.role === "toolResult" && prunedTool.content[0]?.type === "text") {
    expect(prunedTool.content[0].text.startsWith("START\n")).toBe(true);
    expect(prunedTool.content[0].text.endsWith("\nEND_FAILURE")).toBe(true);
    expect(prunedTool.content[0].text).toContain(PRUNE_MARKER);
    expect(prunedTool.content[0].text.length).toBeLessThan(6000);
  }
});
