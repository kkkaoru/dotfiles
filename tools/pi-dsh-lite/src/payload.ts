/** Runs with bun. Rewrite only the first provider request to the DSH minimal surface. */

import { DSH_TOOLS, MINIMAL_SYSTEM_PROMPT } from "./constants.ts";

export type JsonObject = Record<string, unknown>;

export interface ToolEnvelope {
  kind: "chat" | "anthropic" | "responses";
  tools: unknown[];
}

export function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cloneJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => cloneJson(item));
  }
  if (!isObject(value)) {
    return value;
  }
  const result: JsonObject = {};
  for (const [key, child] of Object.entries(value)) {
    result[key] = cloneJson(child);
  }
  return result;
}

function systemMessageIndex(messages: unknown[]): number {
  return messages.findIndex(
    (message) => isObject(message) && (message.role === "system" || message.role === "developer"),
  );
}

function replaceSystemInMessages(messages: unknown[]): unknown[] {
  const index = systemMessageIndex(messages);
  if (index < 0) {
    return messages;
  }
  return messages.map((message, position) =>
    position === index && isObject(message)
      ? { ...message, content: MINIMAL_SYSTEM_PROMPT }
      : message,
  );
}

function replaceSystem(payload: JsonObject): JsonObject {
  let next = payload;
  if (Array.isArray(payload.messages)) {
    next = { ...next, messages: replaceSystemInMessages(payload.messages) };
  }
  if (Array.isArray(payload.input)) {
    next = { ...next, input: replaceSystemInMessages(payload.input) };
  }
  if (typeof payload.system === "string") {
    return { ...next, system: MINIMAL_SYSTEM_PROMPT };
  }
  if (Array.isArray(payload.system)) {
    return { ...next, system: [{ type: "text", text: MINIMAL_SYSTEM_PROMPT }] };
  }
  if (typeof payload.instructions === "string") {
    return { ...next, instructions: MINIMAL_SYSTEM_PROMPT };
  }
  return next;
}

function chatTool(tool: (typeof DSH_TOOLS)[number]): JsonObject {
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  };
}

function anthropicTool(tool: (typeof DSH_TOOLS)[number]): JsonObject {
  return {
    name: tool.name,
    description: tool.description,
    input_schema: tool.parameters,
  };
}

function responsesTool(tool: (typeof DSH_TOOLS)[number]): JsonObject {
  return {
    type: "function",
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  };
}

function envelopeKind(tool: unknown): ToolEnvelope["kind"] | undefined {
  if (!isObject(tool)) {
    return undefined;
  }
  if (isObject(tool.function)) {
    return "chat";
  }
  if (isObject(tool.input_schema)) {
    return "anthropic";
  }
  if (tool.type === "function" && typeof tool.name === "string") {
    return "responses";
  }
  return undefined;
}

function buildTools(kind: ToolEnvelope["kind"]): JsonObject[] {
  if (kind === "chat") {
    return DSH_TOOLS.map((tool) => chatTool(tool));
  }
  if (kind === "anthropic") {
    return DSH_TOOLS.map((tool) => anthropicTool(tool));
  }
  return DSH_TOOLS.map((tool) => responsesTool(tool));
}

function replaceTools(payload: JsonObject): JsonObject {
  const existing = Array.isArray(payload.tools) ? payload.tools : [];
  const kind =
    existing.map((tool) => envelopeKind(tool)).find((value) => value !== undefined) ?? "chat";
  return { ...payload, tools: buildTools(kind) };
}

/** Return a rewritten copy, or undefined when the payload is not an object. */
export function rewriteFirstRequest(payload: unknown): unknown {
  if (!isObject(payload)) {
    return undefined;
  }
  const cloned = cloneJson(payload);
  if (!isObject(cloned)) {
    return undefined;
  }
  return replaceTools(replaceSystem(cloned));
}
