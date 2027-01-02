// This TypeScript file is executed with Bun.
import { expect, test } from "vitest";
import {
  assistantTexts,
  isCommand,
  needsDisplayTranslation,
  remember,
  replyRule,
  shouldTranslatePrompt,
  statusText,
  textBlock,
  tooLong,
  transformedInput,
} from "./policy.ts";

test("status counts the finished requests", () => {
  expect(statusText(1, 4)).toBe("PLaMo 1/4");
});

test("a single long line is too long, not only a long transcript", () => {
  expect(tooLong("a".repeat(8192))).toBe(false);
  expect(tooLong("a".repeat(8193))).toBe(true);
  expect(tooLong("─".repeat(8193))).toBe(true);
});

test("slash commands and bang commands are left alone", () => {
  expect(isCommand("  /goal 調べる")).toBe(true);
  expect(isCommand("!ls")).toBe(true);
  expect(isCommand("調べる")).toBe(false);
  // A prompt that starts with a path is prose, not a command.
  expect(isCommand("/Users/kkk4oru/ghq/x を直して")).toBe(false);
  expect(isCommand("!cd /tmp && ls を見て")).toBe(true);
});

test("continue is the only short prompt that is never translated", () => {
  expect(shouldTranslatePrompt("continue", "interactive", "en")).toBe(false);
  expect(shouldTranslatePrompt(" Continue ", "interactive", "en")).toBe(false);
  expect(shouldTranslatePrompt("continue", "interactive", "ja")).toBe(false);
});

test("a Japanese prompt is translated and an extension prompt is not", () => {
  expect(shouldTranslatePrompt("タブを追加して", "interactive", "en")).toBe(true);
  expect(shouldTranslatePrompt("add a tab", "interactive", "en")).toBe(false);
  expect(shouldTranslatePrompt("タブを追加して", "extension", "en")).toBe(false);
  expect(shouldTranslatePrompt("/goal 調べる", "interactive", "en")).toBe(false);
  expect(shouldTranslatePrompt("タブを追加して", "rpc", "off")).toBe(false);
});

test("both directions off installs no rule", () => {
  expect(replyRule("off", "off")).toBeUndefined();
});

test("prompt translation alone asks the model to stay in English", () => {
  expect(replyRule("off", "en")).toBe(
    "The user writes in Japanese. Their messages are machine-translated into English before you read them. Read and write English.",
  );
});

test("reply translation tells the model what the person sees", () => {
  expect(replyRule("ja", "en")).toBe(
    "The user writes in Japanese. Their messages are machine-translated into English before you read them, and your replies are machine-translated into `ja` for display only. Read and write English. Only inline code, fenced code blocks and 「...」 are shown exactly as written. Put anything the user must read or copy verbatim in one of them: commands, file paths, identifiers, option and flag names, literal values, error messages and quoted UI text. Do not wrap ordinary prose.",
  );
});

test("streaming and Japanese text are not sent for display translation", () => {
  expect(needsDisplayTranslation("Add a tab", "ja", false)).toBe(true);
  expect(needsDisplayTranslation("タブを追加する", "ja", false)).toBe(false);
  expect(needsDisplayTranslation("Add a tab", "ja", true)).toBe(false);
  expect(needsDisplayTranslation("Add a tab", "off", false)).toBe(false);
  expect(needsDisplayTranslation("continue", "ja", false)).toBe(false);
  expect(needsDisplayTranslation("  Continue ", "ja", false)).toBe(false);
});

test("a prompt without images transforms the text only", () => {
  expect(transformedInput("Add a tab", undefined)).toStrictEqual({
    action: "transform",
    text: "Add a tab",
  });
});

test("attached images are kept with the translated prompt", () => {
  expect(
    transformedInput("Add a tab", [{ type: "image", data: "abc", mimeType: "image/png" }]),
  ).toStrictEqual({
    action: "transform",
    text: "Add a tab",
    images: [{ type: "image", data: "abc", mimeType: "image/png" }],
  });
});

test("only non-empty assistant text blocks are collected", () => {
  expect(textBlock({ type: "thinking", thinking: "hmm" })).toBeUndefined();
  expect(textBlock({ type: "text", text: "  " })).toBeUndefined();
  expect(textBlock({ type: "text", text: " Add a tab " })).toBe("Add a tab");
  expect(textBlock("nope")).toBeUndefined();
  expect(assistantTexts({ role: "user", content: [{ type: "text", text: "hi" }] })).toStrictEqual(
    [],
  );
  expect(assistantTexts({ role: "assistant" })).toStrictEqual([]);
  expect(
    assistantTexts({
      role: "assistant",
      content: [{ type: "text", text: " Add a tab " }],
    }),
  ).toStrictEqual(["Add a tab"]);
  expect(
    assistantTexts({
      role: "assistant",
      content: [{ type: "text", text: " Working on it " }, { type: "toolCall" }],
    }),
  ).toStrictEqual([]);
});

test("the cache keeps the newest 200 entries", () => {
  const map = new Map<string, string>();
  remember(map, "first", "1");
  remember(map, "first", "1b");
  expect(map.get("first")).toBe("1b");
  Array.from({ length: 200 }, (_unused, index) => String(index)).forEach((key) => {
    remember(map, key, "x");
  });
  expect(map.has("first")).toBe(false);
  expect(map.size).toBe(200);
});
