// This TypeScript file is executed with Bun.
import type { ImageContent, Message, TextContent, ToolResultMessage } from "@earendil-works/pi-ai";

export const PRUNE_MARKER = "\n\n[... tool result middle pruned ...]\n\n";
export const DEFAULT_PRUNE_THRESHOLD_CHARS = 8192;
export const DEFAULT_PRUNE_HEAD_CHARS = 4096;
export const DEFAULT_PRUNE_TAIL_CHARS = 1024;

export interface ToolResultPruneOptions {
  readonly thresholdChars?: number;
  readonly headChars?: number;
  readonly tailChars?: number;
}

type ToolResultBlock = TextContent | ImageContent;

interface PruneCursor {
  consumed: number;
  markerInserted: boolean;
  readonly removedStart: number;
  readonly removedEnd: number;
}

function codePoints(text: string): readonly string[] {
  // Split at Unicode code points so surrogate pairs are never severed.
  // oxlint-disable-next-line typescript/no-misused-spread
  return [...text];
}

function measureTextCodePoints(blocks: readonly ToolResultBlock[]): number {
  let count = 0;
  for (const block of blocks) {
    if (block.type === "text") {
      count += codePoints(block.text).length;
    }
  }
  return count;
}

function pruneTextBlock(block: TextContent, cursor: PruneCursor): TextContent | undefined {
  const points = codePoints(block.text);
  const blockStart = cursor.consumed;
  const blockEnd = blockStart + points.length;
  cursor.consumed = blockEnd;
  const headEnd = Math.min(points.length, Math.max(0, cursor.removedStart - blockStart));
  const tailStart = Math.min(points.length, Math.max(0, cursor.removedEnd - blockStart));
  const intersects = blockStart < cursor.removedEnd && blockEnd > cursor.removedStart;
  const marker = intersects && !cursor.markerInserted ? PRUNE_MARKER : "";
  if (marker.length > 0) {
    cursor.markerInserted = true;
  }
  const text = points.slice(0, headEnd).join("") + marker + points.slice(tailStart).join("");
  return text.length > 0 ? { ...block, text } : undefined;
}

/**
 * Deterministically middle-prunes oversized tool-result text blocks on Unicode code-point
 * boundaries while preserving non-text blocks and head/tail context (command header + final
 * failure output). Returns undefined when already within budget.
 */
export function pruneToolResultBlocks(
  blocks: readonly ToolResultBlock[],
  options: ToolResultPruneOptions = {},
): ToolResultBlock[] | undefined {
  const thresholdChars = options.thresholdChars ?? DEFAULT_PRUNE_THRESHOLD_CHARS;
  const totalChars = measureTextCodePoints(blocks);
  if (totalChars <= thresholdChars) {
    return undefined;
  }
  const removedStart = options.headChars ?? DEFAULT_PRUNE_HEAD_CHARS;
  const tailChars = options.tailChars ?? DEFAULT_PRUNE_TAIL_CHARS;
  const cursor: PruneCursor = {
    consumed: 0,
    markerInserted: false,
    removedStart,
    removedEnd: Math.max(removedStart, totalChars - tailChars),
  };
  const pruned: ToolResultBlock[] = [];
  for (const block of blocks) {
    if (block.type === "text") {
      const next = pruneTextBlock(block, cursor);
      if (next !== undefined) {
        pruned.push(next);
      }
    } else {
      pruned.push(block);
    }
  }
  return pruned;
}

function pruneToolResultMessage(
  message: ToolResultMessage,
  options: ToolResultPruneOptions,
): ToolResultMessage {
  const content = pruneToolResultBlocks(message.content, options);
  return content === undefined ? message : { ...message, content };
}

/**
 * Model-free pre-compaction pruning pass over LLM messages: middle-prunes oversized `toolResult`
 * entries so large build/test outputs do not push compaction into lossy emergency recovery.
 */
export function pruneOversizedToolResults(
  messages: readonly Message[],
  options: ToolResultPruneOptions = {},
): Message[] {
  return messages.map((message) =>
    message.role === "toolResult" ? pruneToolResultMessage(message, options) : message,
  );
}
