// This TypeScript file is executed with Bun.
import path from "node:path";
import { fileURLToPath } from "node:url";

const MAX_LOCATIONS = 50;
const MAX_OUTPUT_CHARS = 12_000;

export interface LspLocationSummary {
  readonly filePath: string;
  readonly line: number;
  readonly character: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function uriToDisplayPath(uri: string, cwd: string): string {
  const absolute = uri.startsWith("file://") ? fileURLToPath(uri) : uri;
  const rel = path.relative(path.resolve(cwd), absolute);
  return rel.length > 0 && !rel.startsWith("..") ? rel : absolute;
}

function extractLocation(entry: unknown, cwd: string): LspLocationSummary | undefined {
  if (!isRecord(entry)) {
    return undefined;
  }
  const uri = entry["uri"] ?? entry["targetUri"];
  const range = entry["range"] ?? entry["targetSelectionRange"] ?? entry["targetRange"];
  if (typeof uri !== "string" || !isRecord(range) || !isRecord(range["start"])) {
    return undefined;
  }
  const { line, character } = range["start"];
  if (typeof line !== "number" || typeof character !== "number") {
    return undefined;
  }
  return {
    filePath: uriToDisplayPath(uri, cwd),
    line: line + 1,
    character: character + 1,
  };
}

function clampOutput(text: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) {
    return text;
  }
  return `${text.slice(0, MAX_OUTPUT_CHARS)}\n\n[LSP output truncated to ${String(MAX_OUTPUT_CHARS)} chars.]`;
}

/** Formats `definition`, `references`, or `implementation` LSP results into 1-based locations. */
export function formatLocationsResult(result: unknown, cwd: string): string {
  if (result === null || result === undefined) {
    return "No locations found.";
  }
  const rawList = Array.isArray(result) ? result : [result];
  const locations: LspLocationSummary[] = [];
  for (const item of rawList) {
    const parsed = extractLocation(item, cwd);
    if (parsed !== undefined) {
      locations.push(parsed);
    }
  }
  if (locations.length === 0) {
    return "No locations found.";
  }
  const shown = locations.slice(0, MAX_LOCATIONS);
  const lines = shown.map((loc) => `${loc.filePath}:${String(loc.line)}:${String(loc.character)}`);
  if (locations.length > MAX_LOCATIONS) {
    lines.push(`... (${String(locations.length - MAX_LOCATIONS)} more locations omitted)`);
  }
  return clampOutput(lines.join("\n"));
}

function formatHoverContentItem(item: unknown): string {
  if (typeof item === "string") {
    return item;
  }
  if (isRecord(item) && typeof item["value"] === "string") {
    const { language, value } = item;
    return typeof language === "string" ? `\`\`\`${language}\n${value}\n\`\`\`` : value;
  }
  return "";
}

/** Formats an LSP `Hover` response cleanly with bounded output. */
export function formatHoverResult(result: unknown): string {
  if (!isRecord(result) || result["contents"] === undefined) {
    return "No hover information available.";
  }
  const { contents } = result;
  const parts = Array.isArray(contents)
    ? contents.map((item) => formatHoverContentItem(item)).filter((text) => text.length > 0)
    : [formatHoverContentItem(contents)].filter((text) => text.length > 0);
  return parts.length === 0 ? "No hover information available." : clampOutput(parts.join("\n\n"));
}
