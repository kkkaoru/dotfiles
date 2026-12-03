/** Runs with bun. Tests for DSML-to-native tool-call conversion. */

import type { AssistantMessage, ToolCall } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import { convertDsmlAssistantMessage } from "./dsml.ts";
import type { DsmlTool } from "./dsml-parser.ts";

const tools: DsmlTool[] = [
  {
    name: "bash",
    description: "Run a command",
    parameters: Type.Object({ command: Type.String() }),
  },
];

function assistant(
  content: AssistantMessage["content"],
  responseId = "response-1",
): AssistantMessage {
  return {
    role: "assistant",
    content,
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
    stopReason: "toolUse",
    timestamp: 1234,
    responseId,
  };
}

function firstToolCall(message: AssistantMessage | undefined): ToolCall {
  const call = message?.content.find((part) => part.type === "toolCall");
  if (call?.type !== "toolCall") {
    throw new Error("expected a tool call");
  }
  return call;
}

describe("convertDsmlAssistantMessage", () => {
  it("returns undefined when no text contains a tool call", () => {
    expect(
      convertDsmlAssistantMessage(assistant([{ type: "text", text: "hello" }]), tools),
    ).toBeUndefined();
    expect(convertDsmlAssistantMessage(assistant([]), tools)).toBeUndefined();
  });

  it("converts a wrapped call and removes the wrapper", () => {
    const text =
      'before<tool_calls><invoke name="bash"><parameter name="command" string="true">ls</parameter></invoke></tool_calls>after';
    const result = convertDsmlAssistantMessage(assistant([{ type: "text", text }]), tools);
    expect(result?.content).toStrictEqual([
      { type: "text", text: "before" },
      {
        type: "toolCall",
        id: "dsml-response-1-0",
        name: "bash",
        arguments: { command: "ls" },
      },
      { type: "text", text: "after" },
    ]);
  });

  it("drops calls for inactive tools", () => {
    const result = convertDsmlAssistantMessage(
      assistant(
        [
          {
            type: "text",
            text: '<invoke name="bash"><parameter name="command">a</parameter></invoke>',
          },
          { type: "thinking", thinking: "thinking" },
          {
            type: "text",
            text: '<invoke name="bash"><parameter name="command">b</parameter></invoke>',
          },
        ],
        "response/1",
      ),
      tools,
    );
    expect(result?.content).toStrictEqual([
      {
        type: "toolCall",
        id: "dsml-response_1-0",
        name: "bash",
        arguments: { command: "a" },
      },
      { type: "thinking", thinking: "thinking" },
      {
        type: "toolCall",
        id: "dsml-response_1-1",
        name: "bash",
        arguments: { command: "b" },
      },
    ]);
  });
});

describe("convertDsmlAssistantMessage filtering", () => {
  it("drops calls for inactive tools", () => {
    const text = '<invoke name="unknown"><parameter name="command">ls</parameter></invoke>';
    expect(convertDsmlAssistantMessage(assistant([{ type: "text", text }]), tools)).toBeUndefined();
  });

  it("drops calls with invalid arguments", () => {
    const text = '<invoke name="bash"><parameter name="other">ls</parameter></invoke>';
    expect(convertDsmlAssistantMessage(assistant([{ type: "text", text }]), tools)).toBeUndefined();
  });

  it("uses the timestamp when the response id is blank", () => {
    const text = '<invoke name="bash"><parameter name="command">ls</parameter></invoke>';
    const result = convertDsmlAssistantMessage(assistant([{ type: "text", text }], "  "), tools);
    expect(firstToolCall(result).id).toBe("dsml-1234-0");
  });

  it("keeps surrounding text for bare invocations", () => {
    const text = '<invoke name="bash"><parameter name="command">ls</parameter></invoke> after';
    const result = convertDsmlAssistantMessage(assistant([{ type: "text", text }]), tools);
    expect(result?.content).toStrictEqual([
      {
        type: "toolCall",
        id: "dsml-response-1-0",
        name: "bash",
        arguments: { command: "ls" },
      },
      { type: "text", text: " after" },
    ]);
  });

  it("sanitizes long response ids", () => {
    const text = '<invoke name="bash"><parameter name="command">ls</parameter></invoke>';
    const result = convertDsmlAssistantMessage(
      assistant([{ type: "text", text }], ` ${"x".repeat(100)} `),
      tools,
    );
    expect(firstToolCall(result).id).toBe(`dsml-${"x".repeat(80)}-0`);
  });
});
