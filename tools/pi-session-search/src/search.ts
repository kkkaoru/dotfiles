// This TypeScript file is executed with Bun.
import {
  findSessionFile,
  listSessionFiles,
  parseSessionFile,
  type ParsedSessionEvent,
} from "./corpus.ts";

const MAX_SNIPPET_CHARS = 240;
const MAX_READ_CHARS = 16_000;
const DEFAULT_SESSION_LIMIT = 15;
const MAX_SESSION_LIMIT = 25;
const DEFAULT_EVENT_LIMIT = 20;
const MAX_EVENT_LIMIT = 30;
const MAX_WINDOW_NEIGHBORS = 10;

export interface EventSearchHit {
  readonly sessionId: string;
  readonly line: number;
  readonly kind: string;
  readonly timestamp: string;
  readonly score: number;
  readonly snippet: string;
}

function tokenizeQuery(query: string): readonly string[] {
  const tokens = query
    .toLowerCase()
    .split(/\s+/u)
    .filter((token) => token.length > 0);
  return [...new Set(tokens)];
}

function scoreEvent(text: string, tokens: readonly string[]): number {
  const lower = text.toLowerCase();
  let matchedTokens = 0;
  let totalHits = 0;
  for (const token of tokens) {
    let offset = 0;
    let count = 0;
    let index = lower.indexOf(token, offset);
    while (index !== -1 && count < 10) {
      count += 1;
      offset = index + token.length;
      index = lower.indexOf(token, offset);
    }
    if (count > 0) {
      matchedTokens += 1;
      totalHits += count;
    }
  }
  return matchedTokens === tokens.length ? matchedTokens * 10 + totalHits : 0;
}

function extractSnippet(text: string, tokens: readonly string[]): string {
  const compact = text.replaceAll(/\s+/gu, " ").trim();
  if (compact.length <= MAX_SNIPPET_CHARS) {
    return compact;
  }
  const lower = compact.toLowerCase();
  const firstToken = tokens[0] ?? "";
  const hitIndex = Math.max(0, lower.indexOf(firstToken));
  const start = Math.max(0, hitIndex - Math.floor(MAX_SNIPPET_CHARS / 3));
  const end = Math.min(compact.length, start + MAX_SNIPPET_CHARS);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < compact.length ? "…" : "";
  return `${prefix}${compact.slice(start, end)}${suffix}`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function bestMatchInEvents(
  sessionId: string,
  events: readonly ParsedSessionEvent[],
  tokens: readonly string[],
): EventSearchHit | undefined {
  let best: EventSearchHit | undefined = undefined;
  for (const event of events) {
    const score = scoreEvent(event.text, tokens);
    if (score > 0 && (best === undefined || score > best.score)) {
      best = {
        sessionId,
        line: event.line,
        kind: event.kind,
        timestamp: event.timestamp,
        score,
        snippet: extractSnippet(event.text, tokens),
      };
    }
  }
  return best;
}

/** Searches all workspace sessions and returns the strongest matching event per session. */
export function searchWorkspaceSessions(
  sessionDir: string,
  query: string,
  options: { readonly limit?: number; readonly excludeSessionId?: string } = {},
): string {
  const tokens = tokenizeQuery(query);
  if (tokens.length === 0) {
    return "Query must contain at least one search term.";
  }
  const limit = clamp(options.limit ?? DEFAULT_SESSION_LIMIT, 1, MAX_SESSION_LIMIT);
  const hits: EventSearchHit[] = [];
  for (const file of listSessionFiles(sessionDir)) {
    if (file.sessionId !== options.excludeSessionId) {
      const best = bestMatchInEvents(file.sessionId, parseSessionFile(file.filePath), tokens);
      if (best !== undefined) {
        hits.push(best);
      }
    }
  }
  const ranked = hits.toSorted((left, right) => right.score - left.score).slice(0, limit);
  if (ranked.length === 0) {
    return `No matching sessions found for "${query}".`;
  }
  return ranked
    .map(
      (hit) =>
        `[${hit.sessionId}] line=${String(hit.line)} (${hit.kind}, ${hit.timestamp || "no-ts"}): ${hit.snippet}`,
    )
    .join("\n");
}

/** Searches matching events inside one specific session file. */
export function searchSessionEvents(
  sessionDir: string,
  sessionId: string,
  query: string,
  limitInput?: number,
): string {
  const tokens = tokenizeQuery(query);
  if (tokens.length === 0) {
    return "Query must contain at least one search term.";
  }
  const file = findSessionFile(sessionDir, sessionId);
  if (file === undefined) {
    return `Session "${sessionId}" not found in workspace session directory.`;
  }
  const limit = clamp(limitInput ?? DEFAULT_EVENT_LIMIT, 1, MAX_EVENT_LIMIT);
  const hits: EventSearchHit[] = [];
  for (const event of parseSessionFile(file.filePath)) {
    const score = scoreEvent(event.text, tokens);
    if (score > 0) {
      hits.push({
        sessionId: file.sessionId,
        line: event.line,
        kind: event.kind,
        timestamp: event.timestamp,
        score,
        snippet: extractSnippet(event.text, tokens),
      });
    }
  }
  const ranked = hits.toSorted((left, right) => right.score - left.score).slice(0, limit);
  if (ranked.length === 0) {
    return `No matching events in session "${file.sessionId}" for "${query}".`;
  }
  return ranked
    .map(
      (hit) =>
        `line=${String(hit.line)} (${hit.kind}, ${hit.timestamp || "no-ts"}): ${hit.snippet}`,
    )
    .join("\n");
}

/** Reads an event at `targetLine` plus bounded neighboring events from a session file. */
export function readSessionEventWindow(
  sessionDir: string,
  sessionId: string,
  targetLine: number,
  options: { readonly before?: number; readonly after?: number } = {},
): string {
  const file = findSessionFile(sessionDir, sessionId);
  if (file === undefined) {
    return `Session "${sessionId}" not found in workspace session directory.`;
  }
  const events = parseSessionFile(file.filePath);
  const centerIndex = events.findIndex((event) => event.line === targetLine);
  if (centerIndex === -1) {
    return `Line ${String(targetLine)} was not found as a message/compaction event in session "${file.sessionId}".`;
  }
  const before = clamp(options.before ?? 1, 0, MAX_WINDOW_NEIGHBORS);
  const after = clamp(options.after ?? 1, 0, MAX_WINDOW_NEIGHBORS);
  const slice = events.slice(Math.max(0, centerIndex - before), centerIndex + after + 1);
  const rendered = slice
    .map(
      (event) =>
        `=== line ${String(event.line)} (${event.kind}, ${event.timestamp || "no-ts"}) ===\n${event.text}`,
    )
    .join("\n\n");
  if (rendered.length <= MAX_READ_CHARS) {
    return rendered;
  }
  return `${rendered.slice(0, MAX_READ_CHARS)}\n\n[Session event window truncated to ${String(MAX_READ_CHARS)} chars.]`;
}
