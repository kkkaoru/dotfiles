// This TypeScript file is executed with Bun.
import type { ImageContent } from "@earendil-works/pi-ai";
import type {
  InputEventResult,
  InputSource,
  MarkdownMessageType,
} from "@earendil-works/pi-coding-agent";
import { isInLanguage } from "./plamo.ts";

export const OFF = "off";
export const SECTION_NAME = "plamo-translate";
export const STATUS_KEY = "plamo-translate";
export const WIDGET_KEY = "plamo-translate";
export const EXCLUDE_EVENT = "plamo-translate:exclude";
export const CACHE_LIMIT = 200;
// A reload or a resume redraws about three screens of Japanese transcript.
// Only untranslated lines count, so what a reload kept costs nothing.
export const RESUME_LINE_BUDGET = 120;
// Two lines per request, so 128 requests is the most one text may ever cost.
// Anything longer is a transcript dump, not prose the user is waiting to read.
export const LINE_LIMIT = 256;
// Line count alone leaves a single long line unbounded: a rule of thousands of symbols would be
// Chunked into as many requests as it has tokens. Anything past this is a dump, not a message.
export const CHAR_LIMIT = 8192;
// Thinking is internal narration, not a reply the user reads; translating it saturates the server.
export const DISPLAY_TYPES = [
  "user",
  "assistant",
  "summary",
] satisfies readonly MarkdownMessageType[];

const ENGLISH_ONLY =
  "The user writes in Japanese. Their messages are machine-translated into English before you read them. Read and write English.";

export function statusText(done: number, total: number): string {
  return `PLaMo ${String(done)}/${String(total)}`;
}

// A slash command or a `!` shell line, not prose that merely starts with a path. So
// `/Users/... を直して` is translated and `/goal pause` is not.
const COMMAND = /^[/!][a-z][\w-]*(?:\s|$)/iu;

export function isCommand(text: string): boolean {
  return COMMAND.test(text.trimStart());
}

export function shouldTranslatePrompt(
  text: string,
  source: InputSource,
  promptLanguage: string,
): boolean {
  if (source === "extension" || promptLanguage === OFF || isCommand(text)) {
    return false;
  }
  return !isInLanguage(text, promptLanguage);
}

export function replyRule(replyLanguage: string, promptLanguage: string): string | undefined {
  if (replyLanguage === OFF && promptLanguage === OFF) {
    return undefined;
  }
  if (replyLanguage === OFF) {
    return ENGLISH_ONLY;
  }
  return `The user writes in Japanese. Their messages are machine-translated into English before you read them, and your replies are machine-translated into \`${replyLanguage}\` for display only. Read and write English. Only inline code, fenced code blocks and 「...」 are shown exactly as written. Put anything the user must read or copy verbatim in one of them: commands, file paths, identifiers, option and flag names, literal values, error messages and quoted UI text. Do not wrap ordinary prose.`;
}

export function tooLong(text: string): boolean {
  return text.split("\n").length > LINE_LIMIT || text.length > CHAR_LIMIT;
}

export function needsDisplayTranslation(
  text: string,
  replyLanguage: string,
  streaming: boolean,
): boolean {
  return !streaming && replyLanguage !== OFF && !isInLanguage(text, replyLanguage);
}

export function transformedInput(
  text: string,
  images: readonly ImageContent[] | undefined,
): InputEventResult {
  if (images === undefined) {
    return { action: "transform", text };
  }
  return { action: "transform", text, images: [...images] };
}

function isTextBlock(block: unknown): block is { readonly text: string; readonly type: "text" } {
  return (
    typeof block === "object" &&
    block !== null &&
    "type" in block &&
    block.type === "text" &&
    "text" in block &&
    typeof block.text === "string"
  );
}

export function textBlock(block: unknown): string | undefined {
  if (!isTextBlock(block)) {
    return undefined;
  }
  const trimmed = block.text.trim();
  return trimmed === "" ? undefined : trimmed;
}

function isToolCall(block: unknown): boolean {
  return (
    typeof block === "object" && block !== null && "type" in block && block.type === "toolCall"
  );
}

/** Only the assistant's final reply is worth translating: a message that calls a tool is narration
 *  the user is not waiting to read. */
export function assistantTexts(message: {
  readonly content?: unknown;
  readonly role: string;
}): readonly string[] {
  if (
    message.role !== "assistant" ||
    !Array.isArray(message.content) ||
    message.content.some(isToolCall)
  ) {
    return [];
  }
  return message.content.flatMap((block: unknown) => {
    const text = textBlock(block);
    return text === undefined ? [] : [text];
  });
}

export function remember<Value>(map: Map<string, Value>, key: string, value: Value): Value {
  map.delete(key);
  map.set(key, value);
  const oldest = map.size > CACHE_LIMIT ? map.keys().next().value : undefined;
  if (oldest !== undefined) {
    map.delete(oldest);
  }
  return value;
}
