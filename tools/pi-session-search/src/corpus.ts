// This TypeScript file is executed with Bun.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

export interface SessionFileInfo {
  readonly sessionId: string;
  readonly filePath: string;
  readonly mtimeMs: number;
}

export interface ParsedSessionEvent {
  readonly line: number;
  readonly kind: string;
  readonly timestamp: string;
  readonly text: string;
}

const SESSION_ID_SUFFIX = /_([^_]+)\.jsonl$/iu;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sessionIdFromFilename(filename: string): string {
  const match = SESSION_ID_SUFFIX.exec(filename);
  return match?.[1] ?? filename.replace(/\.jsonl$/iu, "");
}

function readDirectoryNames(sessionDir: string): readonly string[] {
  try {
    return readdirSync(sessionDir);
  } catch {
    return [];
  }
}

function statSessionFile(sessionDir: string, name: string): SessionFileInfo | undefined {
  if (!name.endsWith(".jsonl")) {
    return undefined;
  }
  const filePath = path.join(sessionDir, name);
  try {
    const stats = statSync(filePath);
    return stats.isFile()
      ? { sessionId: sessionIdFromFilename(name), filePath, mtimeMs: stats.mtimeMs }
      : undefined;
  } catch {
    return undefined;
  }
}

/** Lists `.jsonl` session files in `sessionDir`, newest first. */
export function listSessionFiles(sessionDir: string): SessionFileInfo[] {
  const files: SessionFileInfo[] = [];
  for (const name of readDirectoryNames(sessionDir)) {
    const info = statSessionFile(sessionDir, name);
    if (info !== undefined) {
      files.push(info);
    }
  }
  return files.toSorted((left, right) => right.mtimeMs - left.mtimeMs);
}

function extractBlockText(block: unknown): string {
  if (!isRecord(block)) {
    return "";
  }
  if (block["type"] === "text" && typeof block["text"] === "string") {
    return block["text"];
  }
  if (block["type"] === "toolCall" && typeof block["name"] === "string") {
    return `[tool:${block["name"]}] ${JSON.stringify(block["arguments"] ?? {})}`;
  }
  return "";
}

function extractMessageText(message: Record<string, unknown>): string {
  const { content } = message;
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .map((block) => extractBlockText(block))
    .filter((piece) => piece.length > 0)
    .join("\n");
}

function parseMessageEntry(
  lineNumber: number,
  timestamp: string,
  message: Record<string, unknown>,
): ParsedSessionEvent | undefined {
  const role = typeof message["role"] === "string" ? message["role"] : "message";
  const toolTag = typeof message["toolName"] === "string" ? `:${message["toolName"]}` : "";
  const text = extractMessageText(message).trim();
  return text.length > 0
    ? { line: lineNumber, kind: `${role}${toolTag}`, timestamp, text }
    : undefined;
}

function parseEntryObject(lineNumber: number, entry: unknown): ParsedSessionEvent | undefined {
  if (!isRecord(entry) || typeof entry["type"] !== "string") {
    return undefined;
  }
  const timestamp = typeof entry["timestamp"] === "string" ? entry["timestamp"] : "";
  if (entry["type"] === "compaction" && typeof entry["summary"] === "string") {
    return { line: lineNumber, kind: "compaction", timestamp, text: entry["summary"] };
  }
  const { message } = entry;
  if (entry["type"] === "message" && isRecord(message)) {
    return parseMessageEntry(lineNumber, timestamp, message);
  }
  return undefined;
}

function parseLine(lineNumber: number, rawLine: string): ParsedSessionEvent | undefined {
  const trimmed = rawLine.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  try {
    return parseEntryObject(lineNumber, JSON.parse(trimmed));
  } catch {
    return undefined;
  }
}

/** Parses model-relevant events (messages & compactions) from a Pi session `.jsonl` file. */
export function parseSessionFile(filePath: string): ParsedSessionEvent[] {
  const raw = readFileSync(filePath, "utf8");
  const lines = raw.split(/\r?\n/u);
  const events: ParsedSessionEvent[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const parsed = parseLine(index + 1, lines[index] ?? "");
    if (parsed !== undefined) {
      events.push(parsed);
    }
  }
  return events;
}

/** Finds a session file by exact ID or unique prefix match inside `sessionDir`. */
export function findSessionFile(
  sessionDir: string,
  sessionId: string,
): SessionFileInfo | undefined {
  const files = listSessionFiles(sessionDir);
  return (
    files.find((file) => file.sessionId === sessionId) ??
    files.find((file) => file.sessionId.startsWith(sessionId))
  );
}
