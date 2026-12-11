// This TypeScript file is executed with Bun.
import { boundedEdges } from "./bounded-summary.ts";
import { isRecord } from "./settings.ts";

const REASONING_FIELDS: readonly string[] = ["reasoning_content", "reasoning", "reasoning_text"];
const MAX_REPLAYED_REASONING_BYTES = 4096;
const MAX_DEDUP_LINE_LENGTH = 64;
const HAS_LETTER = /\p{L}/u;
const TRIMMED_REASONING_MARKER = "\n\n[Earlier reasoning trimmed for context hygiene.]\n\n";

// Self-talk action-narration fillers that accumulate across tool calls and prime repetition loops.
const SELF_TALK_FILLER =
  /^(?:(?:ok|okay|alright|good|right|now|doing(?:\s+it)?|running|issuing|emitting|emit|proceeding)(?:\s+(?:it|now|the\s+(?:tool\s+)?call|issuing|emitting|running))?[.!—:\s-]*|(?:(?:ok|okay)[,\s]+)?(?:i'll|let me)\s+(?:just\s+)?(?:do (?:it|that)|be (?:concise|concrete|efficient|brief|direct)|run(?: it| now| the command)?|check(?: it| both)?|read(?: it)?|grep|write(?: it| the (?:command|script|summary))?|emit(?: it| the (?:tool )?call)?|issue(?: it| the (?:tool )?call)?|batch|proceed|go|try|test|verify|launch|end|poll(?: once)?)(?:\s+now)?[.!—:\s-]*)$/iu;

function isSelfTalkFiller(trimmedLine: string): boolean {
  return trimmedLine.length > 0 && SELF_TALK_FILLER.test(trimmedLine);
}

function shouldKeepLine(trimmedLine: string, seenShortLines: Set<string>): boolean {
  if (trimmedLine.length === 0) {
    return true;
  }
  if (isSelfTalkFiller(trimmedLine)) {
    return false;
  }
  if (trimmedLine.length <= MAX_DEDUP_LINE_LENGTH && HAS_LETTER.test(trimmedLine)) {
    const normalized = trimmedLine.toLowerCase();
    if (seenShortLines.has(normalized)) {
      return false;
    }
    seenShortLines.add(normalized);
  }
  return true;
}

/**
 * Deterministically strips self-talk action-narration fillers and duplicate short lines from a
 * replayed reasoning block, and bounds oversized sub-turn blocks so replayed reasoning stays
 * cache-stable while preventing in-context repetition snowballing.
 */
export function sanitizeReplayedReasoning(reasoning: string): string {
  if (reasoning.trim().length === 0) {
    return "";
  }
  const seenShortLines = new Set<string>();
  const kept: string[] = [];
  for (const rawLine of reasoning.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (shouldKeepLine(trimmed, seenShortLines)) {
      kept.push(rawLine);
    }
  }
  const cleaned = kept
    .join("\n")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trim();
  return boundedEdges(cleaned, MAX_REPLAYED_REASONING_BYTES, TRIMMED_REASONING_MARKER);
}

function findLastUserIndex(messages: readonly unknown[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (isRecord(message) && message["role"] === "user") {
      return index;
    }
  }
  return -1;
}

function sanitizeAssistantMessage(
  message: Record<string, unknown>,
  clearCompletely: boolean,
): { readonly message: Record<string, unknown>; readonly changed: boolean } {
  let updated: Record<string, unknown> | undefined = undefined;
  for (const field of REASONING_FIELDS) {
    const value = message[field];
    if (typeof value === "string" && value.length > 0) {
      // Keep the field key as "" when clearing so strict DeepSeek tool-calling validators never 400.
      const next = clearCompletely ? "" : sanitizeReplayedReasoning(value);
      if (next !== value) {
        updated ??= { ...message };
        updated[field] = next;
      }
    }
  }
  return updated === undefined ? { message, changed: false } : { message: updated, changed: true };
}

/**
 * Applies DeepSeek multi-turn reasoning hygiene to OpenAI-completions payloads:
 * 1. Clears `reasoning_content` on all assistant messages before the latest `user` turn
 *    (matching DeepSeek's official multi-turn spec while keeping the empty key for strict validators).
 * 2. Sanitizes within-turn tool-chain `reasoning_content` deterministically so self-talk fillers
 *    cannot snowball across tool rounds without invalidating the prompt cache.
 */
export function sanitizeReasoningPayload(payload: unknown): unknown {
  if (!isRecord(payload) || !Array.isArray(payload["messages"])) {
    return undefined;
  }
  const messages: readonly unknown[] = payload["messages"];
  const lastUserIndex = findLastUserIndex(messages);
  let changed = false;
  const nextMessages = messages.map((message, index): unknown => {
    if (!isRecord(message) || message["role"] !== "assistant") {
      return message;
    }
    const result = sanitizeAssistantMessage(message, index < lastUserIndex);
    if (result.changed) {
      changed = true;
    }
    return result.message;
  });
  return changed ? { ...payload, messages: nextMessages } : undefined;
}
