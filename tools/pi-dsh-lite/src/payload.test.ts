/** Runs with bun. Tests for first-request payload rewriting. */

import { describe, expect, it } from "vitest";
import { DSH_TOOLS, MINIMAL_SYSTEM_PROMPT } from "./constants.ts";
import { isObject, rewriteFirstRequest } from "./payload.ts";

describe("isObject", () => {
  it("accepts plain objects only", () => {
    expect(isObject({})).toBe(true);
    expect(isObject([])).toBe(false);
    expect(isObject(null)).toBe(false);
    expect(isObject("text")).toBe(false);
  });
});

describe("rewriteFirstRequest", () => {
  it("returns undefined for non-object payloads", () => {
    expect(rewriteFirstRequest(null)).toBeUndefined();
    expect(rewriteFirstRequest([])).toBeUndefined();
  });

  it("replaces the chat system prompt and tool surface", () => {
    const payload = {
      model: "deepseek-v4",
      messages: [
        { role: "system", content: "long prompt" },
        { role: "user", content: "hello" },
      ],
      tools: [
        { type: "function", function: { name: "read", description: "read", parameters: {} } },
      ],
    };
    const result = rewriteFirstRequest(payload);
    expect(result).toStrictEqual({
      model: "deepseek-v4",
      messages: [
        { role: "system", content: MINIMAL_SYSTEM_PROMPT },
        { role: "user", content: "hello" },
      ],
      tools: DSH_TOOLS.map((tool) => ({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        },
      })),
    });
    expect(payload.messages[0]?.content).toBe("long prompt");
  });

  it("replaces a developer message", () => {
    const result = rewriteFirstRequest({
      messages: [{ role: "developer", content: "long prompt" }],
    });
    expect(result).toStrictEqual({
      messages: [{ role: "developer", content: MINIMAL_SYSTEM_PROMPT }],
      tools: DSH_TOOLS.map((tool) => ({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        },
      })),
    });
  });

  it("leaves messages unchanged when no system message exists", () => {
    const result = rewriteFirstRequest({ messages: [{ role: "user", content: "hello" }] });
    expect(result).toStrictEqual({
      messages: [{ role: "user", content: "hello" }],
      tools: DSH_TOOLS.map((tool) => ({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        },
      })),
    });
  });
});

describe("rewriteFirstRequest provider envelopes", () => {
  it("handles Anthropic string and block system prompts", () => {
    expect(
      rewriteFirstRequest({
        system: "long",
        messages: [],
        tools: [{ name: "read", description: "read", input_schema: { type: "object" } }],
      }),
    ).toStrictEqual({
      system: MINIMAL_SYSTEM_PROMPT,
      messages: [],
      tools: DSH_TOOLS.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.parameters,
      })),
    });
    expect(
      rewriteFirstRequest({
        system: [{ type: "text", text: "long" }],
        tools: [{ name: "read", description: "read", input_schema: { type: "object" } }],
      }),
    ).toStrictEqual({
      system: [{ type: "text", text: MINIMAL_SYSTEM_PROMPT }],
      tools: DSH_TOOLS.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.parameters,
      })),
    });
  });
});

describe("rewriteFirstRequest responses envelope", () => {
  it("handles Responses instructions and input messages", () => {
    expect(
      rewriteFirstRequest({
        instructions: "long",
        input: [{ role: "system", content: "also long" }],
        tools: [
          {
            type: "function",
            name: "read",
            description: "read",
            parameters: { type: "object" },
          },
        ],
      }),
    ).toStrictEqual({
      instructions: MINIMAL_SYSTEM_PROMPT,
      input: [{ role: "system", content: MINIMAL_SYSTEM_PROMPT }],
      tools: DSH_TOOLS.map((tool) => ({
        type: "function",
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      })),
    });
  });

  it("defaults to chat tools when no envelope is recognizable", () => {
    expect(rewriteFirstRequest({ tools: [null, { type: "other" }] })).toStrictEqual({
      tools: DSH_TOOLS.map((tool) => ({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        },
      })),
    });
  });

  it("clones nested arrays and objects", () => {
    const payload = {
      messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
      metadata: { nested: [1, true, null] },
    };
    const result = rewriteFirstRequest(payload);
    expect(result).toStrictEqual({
      messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
      metadata: { nested: [1, true, null] },
      tools: DSH_TOOLS.map((tool) => ({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        },
      })),
    });
  });
});
