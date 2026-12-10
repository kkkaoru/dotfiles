// This TypeScript file is executed with Bun.
import { Buffer } from "node:buffer";
import type { SessionBeforeCompactEvent } from "@earendil-works/pi-coding-agent";

const REQUESTS_START = "<retained-user-requests>";
const REQUESTS_END = "</retained-user-requests>";
const REQUESTS_OPEN = `\n\n${REQUESTS_START}\n`;
const REQUESTS_CLOSE = `\n${REQUESTS_END}`;
const REQUEST_BUDGET = 8000;
const REQUEST_LIMIT = 4000;
const REQUEST_TRUNCATED = "\n[request middle truncated; see original session]\n";
const TMUX_COMPLETION_PREFIX =
  /^(?:\d{2}-\d{2} )?\d{2}:\d{2} → (?:\d{2}-\d{2} )?\d{2}:\d{2}(?: \| (?:orphaned|command_exit=-?\d+))? \| [^\n]+\nlog: [^\n]+\nstatus: /u;
const LOOP_WAKEUP_PREFIX = /^\d{2}-\d{2} \d{2}:\d{2} → \d{2}:\d{2} \| loop=/u;

/**
 * Effective context budget below `reserveTokens` when the configured reserve fits in the window.
 */
export function effectiveCompactionWindow(
  reserveTokens: number,
  contextWindow: number | undefined,
): number | undefined {
  if (contextWindow === undefined) {
    return undefined;
  }
  return reserveTokens > 0 && reserveTokens < contextWindow
    ? contextWindow - reserveTokens
    : contextWindow;
}

// Codex retains user messages alongside its summary; Pi's hook can only retain them in the summary.
function ledgerStart(summary: string): number {
  return summary.endsWith(REQUESTS_CLOSE) ? summary.lastIndexOf(REQUESTS_OPEN) : -1;
}

export function summaryWithoutRequests(summary: string | undefined): string {
  const text = (summary ?? "").trimEnd();
  const start = ledgerStart(text);
  return (start < 0 ? text : text.slice(0, start)).trimEnd();
}

function prefixWithinBytes(text: string, limit: number): string {
  // Iteration keeps surrogate pairs intact, even at a UTF-8 byte boundary.
  let bytes = 0;
  let end = 0;
  for (const character of text) {
    const next = Buffer.byteLength(character, "utf8");
    if (bytes + next > limit) {
      break;
    }
    bytes += next;
    end += character.length;
  }
  return text.slice(0, end);
}

function suffixWithinBytes(text: string, limit: number): string {
  let bytes = 0;
  let start = text.length;
  while (start > 0) {
    const next = start - ((text.codePointAt(start - 2) ?? 0) > 65_535 ? 2 : 1);
    const size = Buffer.byteLength(text.slice(next, start), "utf8");
    if (bytes + size > limit) {
      break;
    }
    bytes += size;
    start = next;
  }
  return text.slice(start);
}

function clipRequest(text: string, limit: number): string {
  if (Buffer.byteLength(text, "utf8") <= limit) {
    return text;
  }
  const available = Math.max(0, limit - Buffer.byteLength(REQUEST_TRUNCATED));
  return (
    prefixWithinBytes(text, Math.ceil(available / 2)) +
    REQUEST_TRUNCATED +
    suffixWithinBytes(text, Math.floor(available / 2))
  );
}

/**
 * Automated extension wakeups (tmux completion/overdue notices, goal continuations, loop ticks)
 * arrive as synthetic user messages. Exclude them from the retained-request ledger so they cannot
 * displace genuine user requests or bloat every compaction summary.
 */
export function isAutomatedUserMessage(text: string): boolean {
  const trimmed: string = text.trimStart();
  return (
    trimmed.startsWith("[pi-goal-continuation:") ||
    trimmed.startsWith("tmux completion batch: ") ||
    trimmed.startsWith("tmux overdue check-in: ") ||
    TMUX_COMPLETION_PREFIX.test(trimmed) ||
    LOOP_WAKEUP_PREFIX.test(trimmed)
  );
}

function archivedUserRequestText(entry: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(entry);
    return typeof parsed === "string" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function retainedArchivedEntries(archived: string): string[] {
  return archived
    .trim()
    .split("\n")
    .filter((entry) => {
      if (entry.length === 0) {
        return false;
      }
      const text: string | undefined = archivedUserRequestText(entry);
      return text === undefined || !isAutomatedUserMessage(text);
    });
}

export function retainedUserRequests(
  preparation: SessionBeforeCompactEvent["preparation"],
  contextWindow?: number,
): string {
  // UTF-8 bytes conservatively bound Japanese-heavy requests; size against usable window below reserve.
  const effectiveWindow: number =
    effectiveCompactionWindow(preparation.settings.reserveTokens, contextWindow) ??
    REQUEST_BUDGET * 8;
  const budget =
    Math.min(REQUEST_BUDGET, Math.floor(effectiveWindow / 8)) -
    Buffer.byteLength(REQUESTS_OPEN + REQUESTS_CLOSE);
  if (budget < 64) {
    return "";
  }
  const previous: string = (preparation.previousSummary ?? "").trimEnd();
  const start = ledgerStart(previous);
  const archived: string =
    start < 0 ? "" : previous.slice(start + REQUESTS_OPEN.length, -REQUESTS_CLOSE.length);
  const requests: string[] = [
    ...preparation.messagesToSummarize,
    ...preparation.turnPrefixMessages,
  ].flatMap((message) => {
    if (message.role !== "user") {
      return [];
    }
    const content: string =
      typeof message.content === "string"
        ? message.content
        : message.content
            .filter((part) => part.type === "text")
            .map((part) => part.text)
            .join("\n");
    if (isAutomatedUserMessage(content)) {
      return [];
    }
    const entry = JSON.stringify(clipRequest(content, Math.min(REQUEST_LIMIT, budget - 4)));
    // Escaped control characters can expand in JSON; shrink only if the entry itself exceeds budget.
    return [
      Buffer.byteLength(entry) <= budget
        ? entry
        : JSON.stringify(clipRequest(content, Math.floor(budget / 8))),
    ];
  });
  const selected: string[] = [];
  for (const entry of [...retainedArchivedEntries(archived), ...requests].toReversed()) {
    if (Buffer.byteLength([...selected, entry].join("\n")) > budget) {
      break;
    }
    selected.unshift(entry);
  }
  return selected.length === 0 ? "" : `${REQUESTS_OPEN}${selected.join("\n")}${REQUESTS_CLOSE}`;
}
