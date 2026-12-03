/** Runs with bun. Parse the small DSML subset emitted by DeepSeek tool calls. */

import { validateToolArguments, type Tool, type ToolCall } from "@earendil-works/pi-ai";

const DSML = "｜DSML｜";
const OPEN_TAG = /<(?:｜DSML｜)?(tool_calls|invoke|parameter)\b/gu;
const CLOSE_TAG = /<\/(?:｜DSML｜)?(tool_calls|invoke|parameter)\s*>/gu;

type ToolArguments = ToolCall["arguments"];
type JsonValue = ToolArguments[string];
type TagKind = "tool_calls" | "invoke" | "parameter";

export interface DsmlTool {
  name: string;
  description?: string;
  parameters: Tool["parameters"];
}

export interface ParsedCall {
  name: string;
  arguments: ToolArguments;
  start: number;
  end: number;
}

interface Tag {
  start: number;
  bodyStart: number;
  end: number;
}

interface Attributes {
  name?: string;
  stringMode?: "true" | "false";
}

interface Block {
  regionStart: number;
  regionEnd: number;
  removals: { start: number; end: number }[];
}

function isJsonValue(value: unknown): value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return true;
  }
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  // JSON.parse never yields anything else, and validated tool args are plain data.
  return typeof value === "object";
}

function findTagEnd(text: string, start: number): number {
  let quote = "";
  for (let index = start; index < text.length; index += 1) {
    const character = text[index] ?? "";
    if (quote) {
      if (character === quote) {
        quote = "";
      }
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === ">") {
      return index;
    }
  }
  return -1;
}

function nextOpening(text: string, from: number, kind: TagKind): Tag | undefined {
  OPEN_TAG.lastIndex = from;
  for (let match = OPEN_TAG.exec(text); match; match = OPEN_TAG.exec(text)) {
    if (match[1] === kind) {
      const end = findTagEnd(text, OPEN_TAG.lastIndex);
      if (end >= 0) {
        return { start: match.index, bodyStart: OPEN_TAG.lastIndex, end: end + 1 };
      }
    }
  }
  return undefined;
}

function nextClosing(
  text: string,
  from: number,
  kind: TagKind,
): { start: number; end: number } | undefined {
  CLOSE_TAG.lastIndex = from;
  for (let match = CLOSE_TAG.exec(text); match; match = CLOSE_TAG.exec(text)) {
    if (match[1] === kind) {
      return { start: match.index, end: CLOSE_TAG.lastIndex };
    }
  }
  return undefined;
}

function assignAttribute(attributes: Attributes, key: string, value: string): boolean {
  if (key === "name" && attributes.name === undefined) {
    attributes.name = value;
    return true;
  }
  if (key === "string" && attributes.stringMode === undefined) {
    if (value !== "true" && value !== "false") {
      return false;
    }
    attributes.stringMode = value;
    return true;
  }
  return false;
}

function parseAttributes(source: string): Attributes | undefined {
  const pattern = /([A-Za-z_][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gu;
  const attributes: Attributes = {};
  let cursor = 0;
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    const key = match[1] ?? "";
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    if (source.slice(cursor, match.index).trim() || !assignAttribute(attributes, key, value)) {
      return undefined;
    }
    cursor = pattern.lastIndex;
  }
  return source.slice(cursor).trim() ? undefined : attributes;
}

function decodeValue(
  raw: string,
  mode: "true" | "false" | undefined,
): { ok: boolean; value: JsonValue } {
  if (mode === "true") {
    return { ok: true, value: raw };
  }
  const trimmed = raw.trim();
  if (mode === undefined && trimmed.length === 0) {
    return { ok: true, value: "" };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isJsonValue(parsed) ? { ok: true, value: parsed } : { ok: false, value: "" };
  } catch {
    return mode === undefined ? { ok: true, value: raw } : { ok: false, value: "" };
  }
}

function parseParameter(
  body: string,
  open: Tag,
): { name: string; value: JsonValue; end: number } | undefined {
  const attributes = parseAttributes(body.slice(open.bodyStart, open.end - 1));
  const close = nextClosing(body, open.end, "parameter");
  if (!attributes?.name || !close) {
    return undefined;
  }
  const decoded = decodeValue(body.slice(open.end, close.start), attributes.stringMode);
  if (!decoded.ok) {
    return undefined;
  }
  return { name: attributes.name, value: decoded.value, end: close.end };
}

function parseParameters(body: string): ToolArguments | undefined {
  const args: ToolArguments = {};
  let cursor = 0;
  let count = 0;
  while (cursor < body.length) {
    const open = nextOpening(body, cursor, "parameter");
    if (!open) {
      return body.slice(cursor).trim() ? undefined : args;
    }
    if (body.slice(cursor, open.start).trim()) {
      return undefined;
    }
    const parameter = parseParameter(body, open);
    if (!parameter || Object.hasOwn(args, parameter.name)) {
      return undefined;
    }
    args[parameter.name] = parameter.value;
    cursor = parameter.end;
    count += 1;
  }
  return count > 0 ? args : undefined;
}

function isJsonObject(value: unknown): value is ToolArguments {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  return Object.values(value).every((entry) => isJsonValue(entry));
}

function makeCall(name: string, body: string, start: number, end: number): ParsedCall | undefined {
  const args = parseParameters(body);
  if (args) {
    return { name, arguments: args, start, end };
  }
  const trimmed = body.trim();
  if (!trimmed) {
    return { name, arguments: {}, start, end };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isJsonObject(parsed) ? { name, arguments: parsed, start, end } : undefined;
  } catch {
    return undefined;
  }
}

function parseInvocation(text: string, open: Tag, regionEnd: number): ParsedCall | undefined {
  const attributes = parseAttributes(text.slice(open.bodyStart, open.end - 1));
  const close = nextClosing(text, open.end, "invoke");
  if (!attributes?.name || !close || close.end > regionEnd) {
    return undefined;
  }
  return makeCall(attributes.name, text.slice(open.end, close.start), open.start, close.end);
}

function findBlock(text: string): Block | undefined {
  const open = nextOpening(text, 0, "tool_calls");
  if (open) {
    const close = nextClosing(text, open.end, "tool_calls");
    if (!close) {
      return undefined;
    }
    return {
      regionStart: open.end,
      regionEnd: close.start,
      removals: [
        { start: open.start, end: open.end },
        { start: close.start, end: close.end },
      ],
    };
  }
  const start = text.search(/\S/u);
  if (start < 0) {
    return undefined;
  }
  const bare = text.startsWith("<invoke", start) || text.startsWith(`<${DSML}invoke`, start);
  return bare ? { regionStart: start, regionEnd: text.length, removals: [] } : undefined;
}

export function parseCalls(text: string): { calls: ParsedCall[]; removals: Block["removals"] } {
  const block = findBlock(text);
  if (!block) {
    return { calls: [], removals: [] };
  }
  const calls: ParsedCall[] = [];
  let cursor = block.regionStart;
  while (cursor < block.regionEnd) {
    const open = nextOpening(text, cursor, "invoke");
    if (!open || open.start >= block.regionEnd) {
      break;
    }
    const call = parseInvocation(text, open, block.regionEnd);
    if (!call) {
      break;
    }
    calls.push(call);
    cursor = call.end;
  }
  return { calls, removals: block.removals };
}

export function acceptedCalls(
  calls: readonly ParsedCall[],
  tools: ReadonlyMap<string, DsmlTool>,
): ParsedCall[] {
  return calls.flatMap((call) => {
    const tool = tools.get(call.name);
    if (!tool) {
      return [];
    }
    try {
      // The validator returns schema-parsed arguments, and object schemas always yield an object.
      return [
        {
          ...call,
          arguments: validateToolArguments(
            { name: tool.name, description: tool.description ?? "", parameters: tool.parameters },
            { type: "toolCall", id: "dsml-validation", name: call.name, arguments: call.arguments },
          ),
        },
      ];
    } catch {
      return [];
    }
  });
}
