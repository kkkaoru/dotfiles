/** Runs with bun. Convert DeepSeek DSML text calls into Pi-native tool calls. */

import type { AssistantMessage, ToolCall } from "@earendil-works/pi-ai";
import { acceptedCalls, parseCalls, type DsmlTool, type ParsedCall } from "./dsml-parser.ts";

type Content = AssistantMessage["content"][number];

interface TextConversion {
  parts: Content[];
  count: number;
}

function callId(message: AssistantMessage, index: number): string {
  const source = message.responseId?.trim() || String(message.timestamp);
  const safe = source.replaceAll(/[^A-Za-z0-9_.-]/gu, "_").slice(0, 80);
  return `dsml-${safe}-${index}`;
}

function appendText(
  parts: Content[],
  text: string,
  start: number,
  end: number,
  removals: readonly { start: number; end: number }[],
): void {
  let cursor = start;
  for (const removal of removals) {
    if (removal.end > start && removal.start < end) {
      if (removal.start > cursor) {
        parts.push({ type: "text", text: text.slice(cursor, removal.start) });
      }
      cursor = Math.max(cursor, removal.end);
    }
  }
  if (cursor < end) {
    parts.push({ type: "text", text: text.slice(cursor, end) });
  }
}

function toolCall(call: ParsedCall, message: AssistantMessage, index: number): ToolCall {
  return {
    type: "toolCall",
    id: callId(message, index),
    name: call.name,
    arguments: call.arguments,
  };
}

function convertText(
  text: string,
  message: AssistantMessage,
  idOffset: number,
  tools: ReadonlyMap<string, DsmlTool>,
): TextConversion {
  const parsed = parseCalls(text);
  const calls = acceptedCalls(parsed.calls, tools);
  if (calls.length === 0) {
    return { parts: [{ type: "text", text }], count: 0 };
  }

  const parts: Content[] = [];
  let cursor = 0;
  for (const [index, call] of calls.entries()) {
    appendText(parts, text, cursor, call.start, parsed.removals);
    parts.push(toolCall(call, message, idOffset + index));
    cursor = call.end;
  }
  appendText(parts, text, cursor, text.length, parsed.removals);
  return { parts, count: calls.length };
}

/** Return a replacement assistant message, or undefined when no call was converted. */
export function convertDsmlAssistantMessage(
  message: AssistantMessage,
  activeTools: readonly DsmlTool[],
): AssistantMessage | undefined {
  const tools = new Map(activeTools.map((tool) => [tool.name, tool]));
  const content: Content[] = [];
  let count = 0;
  for (const part of message.content) {
    if (part.type === "text") {
      const converted = convertText(part.text, message, count, tools);
      content.push(...converted.parts);
      count += converted.count;
    } else {
      content.push(part);
    }
  }
  return count > 0 ? { ...message, content } : undefined;
}
