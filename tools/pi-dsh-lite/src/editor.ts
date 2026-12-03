/** Runs with bun. Minimal DSH-compatible str_replace_editor tool for the anchor turn. */

import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import nodePath from "node:path";
import { type AgentToolResult, withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { EDITOR_TOOL } from "./constants.ts";

const MAX_OUTPUT_CHARS = 16_000;

const editorCommands = Type.Union([
  Type.Literal("view"),
  Type.Literal("create"),
  Type.Literal("str_replace"),
  Type.Literal("insert"),
]);
const viewRange = Type.Array(Type.Integer(), { minItems: 2, maxItems: 2 });
const editorParameters = Type.Object({
  command: editorCommands,
  path: Type.String(),
  file_text: Type.Optional(Type.String()),
  old_str: Type.Optional(Type.String()),
  new_str: Type.Optional(Type.String()),
  insert_line: Type.Optional(Type.Integer()),
  view_range: Type.Optional(viewRange),
});

export interface EditorDetails {
  command: string;
  path: string;
}

interface EditorParams {
  command: "view" | "create" | "str_replace" | "insert";
  path: string;
  file_text?: string;
  old_str?: string;
  new_str?: string;
  insert_line?: number;
  view_range?: number[];
}

export interface EditorTool {
  name: string;
  label: string;
  description: string;
  parameters: typeof editorParameters;
  defaultActive: boolean;
  execute: (
    toolCallId: string,
    params: EditorParams,
    signal: AbortSignal | undefined,
    onUpdate: unknown,
    ctx: { cwd: string },
  ) => Promise<AgentToolResult<EditorDetails>>;
}

export interface EditorRegistrar {
  registerTool: (tool: EditorTool) => void;
}

function textResult(text: string, details: EditorDetails): AgentToolResult<EditorDetails> {
  return { content: [{ type: "text", text }], details };
}

function truncate(text: string): string {
  return text.length <= MAX_OUTPUT_CHARS
    ? text
    : `${text.slice(0, MAX_OUTPUT_CHARS)}\n[truncated ${text.length - MAX_OUTPUT_CHARS} chars]`;
}

function resolvePath(cwd: string, rawPath: string): string {
  return nodePath.resolve(cwd, rawPath);
}

async function viewFile(filePath: string, range: number[] | undefined): Promise<string> {
  const source = await readFile(filePath, "utf8");
  if (range === undefined) {
    return source;
  }
  const lines = source.split("\n");
  const start = Math.max(1, range[0] ?? 1);
  const end = Math.min(lines.length, range[1] ?? lines.length);
  return lines
    .slice(start - 1, end)
    .map((line, index) => `${start + index}\t${line}`)
    .join("\n");
}

async function viewDirectory(filePath: string): Promise<string> {
  const entries = await readdir(filePath, { withFileTypes: true });
  return entries
    .map((entry) => `${entry.isDirectory() ? "dir" : "file"}\t${entry.name}`)
    .toSorted()
    .join("\n");
}

async function view(filePath: string, range: number[] | undefined): Promise<string> {
  const info = await stat(filePath);
  return info.isDirectory() ? viewDirectory(filePath) : viewFile(filePath, range);
}

async function create(filePath: string, fileText: string | undefined): Promise<string> {
  if (fileText === undefined) {
    throw new Error("create requires file_text");
  }
  await mkdir(nodePath.dirname(filePath), { recursive: true });
  await writeFile(filePath, fileText, "utf8");
  return `Created ${filePath}`;
}

async function replaceOnce(
  filePath: string,
  oldStr: string | undefined,
  newStr: string,
): Promise<string> {
  if (oldStr === undefined) {
    throw new Error("str_replace requires old_str");
  }
  const source = await readFile(filePath, "utf8");
  const first = source.indexOf(oldStr);
  if (first === -1) {
    throw new Error("old_str was not found");
  }
  if (source.includes(oldStr, first + oldStr.length)) {
    throw new Error("old_str is not unique");
  }
  const updated = `${source.slice(0, first)}${newStr}${source.slice(first + oldStr.length)}`;
  await writeFile(filePath, updated, "utf8");
  return `Edited ${filePath}`;
}

async function insert(
  filePath: string,
  line: number | undefined,
  newStr: string | undefined,
): Promise<string> {
  if (line === undefined) {
    throw new Error("insert requires insert_line");
  }
  if (newStr === undefined) {
    throw new Error("insert requires new_str");
  }
  const source = await readFile(filePath, "utf8");
  const lines = source.split("\n");
  if (line < 0 || line > lines.length) {
    throw new Error("insert_line is out of range");
  }
  lines.splice(line, 0, newStr);
  await writeFile(filePath, lines.join("\n"), "utf8");
  return `Inserted into ${filePath}`;
}

async function executeEditor(cwd: string, params: EditorParams): Promise<string> {
  const filePath = resolvePath(cwd, params.path);
  if (params.command === "view") {
    return truncate(await view(filePath, params.view_range));
  }
  return withFileMutationQueue(filePath, async () => {
    if (params.command === "create") {
      return create(filePath, params.file_text);
    }
    if (params.command === "str_replace") {
      return replaceOnce(filePath, params.old_str, params.new_str ?? "");
    }
    return insert(filePath, params.insert_line, params.new_str);
  });
}

export function registerEditor(pi: EditorRegistrar): void {
  pi.registerTool({
    name: EDITOR_TOOL.name,
    label: "Editor",
    description: EDITOR_TOOL.description,
    parameters: editorParameters,
    defaultActive: false,
    async execute(_toolCallId, params: EditorParams, _signal, _onUpdate, ctx) {
      const text = await executeEditor(ctx.cwd, params);
      return textResult(text, { command: params.command, path: params.path });
    },
  });
}
