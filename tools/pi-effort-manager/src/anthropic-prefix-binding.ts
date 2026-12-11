// This TypeScript file is executed with Bun.
import { createHash } from "node:crypto";
import { isRecord } from "./settings.ts";

const DIGEST_SEED = "pi-effort-manager/anthropic-prefix-binding/v1";

function hashParts(parts: readonly string[]): string {
  const hash = createHash("sha256");
  for (const part of parts) {
    hash.update(part).update("\0");
  }
  return hash.digest("hex");
}

function chainDigest(previous: string, value: unknown): string {
  return hashParts([previous, JSON.stringify(value)]);
}

function isSignedThinkingBlock(block: unknown): boolean {
  if (!isRecord(block)) {
    return false;
  }
  const { type } = block;
  if (type === "redacted_thinking") {
    return true;
  }
  if (type === "thinking") {
    const { signature } = block;
    return typeof signature === "string" && signature.length > 0;
  }
  return false;
}

function hasSignedThinking(
  message: unknown,
): message is Record<string, unknown> & { readonly content: readonly unknown[] } {
  if (!isRecord(message) || message["role"] !== "assistant") {
    return false;
  }
  const { content } = message;
  return Array.isArray(content) && content.some((block) => isSignedThinkingBlock(block));
}

function messageSignatureKey(
  message: Record<string, unknown> & { readonly content: readonly unknown[] },
): string {
  return hashParts(["msg", JSON.stringify(message.content)]);
}

function isManualThinkingEnabled(payload: Record<string, unknown>): boolean {
  const { thinking } = payload;
  return isRecord(thinking) && thinking["type"] === "enabled";
}

function isToolResultUserMessage(message: unknown): boolean {
  if (!isRecord(message) || message["role"] !== "user") {
    return false;
  }
  const { content } = message;
  return (
    Array.isArray(content) &&
    content.length > 0 &&
    content.every((block) => isRecord(block) && block["type"] === "tool_result")
  );
}

/** Index of the assistant message whose tool round the request continues with tool_result blocks, or -1. */
function openToolRoundAssistant(messages: readonly unknown[]): number {
  let results = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (isRecord(message) && message["role"] === "assistant") {
      return results > 0 ? index : -1;
    }
    if (!isToolResultUserMessage(message)) {
      return -1;
    }
    results += 1;
  }
  return -1;
}

function stripSignedThinking(
  message: Record<string, unknown> & { readonly content: readonly unknown[] },
): Record<string, unknown> {
  return {
    ...message,
    content: message.content.filter((block) => !isSignedThinkingBlock(block)),
  };
}

function anthropicEnvelope(
  payload: unknown,
):
  | { readonly payload: Record<string, unknown>; readonly messages: readonly unknown[] }
  | undefined {
  if (!isRecord(payload) || !Array.isArray(payload["messages"])) {
    return undefined;
  }
  const { messages } = payload;
  const isAnthropic =
    typeof payload["max_tokens"] === "number" &&
    ("system" in payload ||
      "thinking" in payload ||
      messages.some((message) => hasSignedThinking(message)));
  return isAnthropic ? { payload, messages } : undefined;
}

/**
 * Tracks Anthropic Messages request prefixes across a session and strips signed or redacted
 * thinking blocks from any replayed assistant turn whose preceding prefix changed (e.g. due to
 * image offloading, first-turn prompt swaps, context edits, or compaction splits), preventing
 * Anthropic 400 signature-mismatch rejections.
 */
export class AnthropicPrefixBinder {
  readonly #boundDigests = new Map<string, string>();
  #lastRequestDigest: string | undefined = undefined;

  reset(): void {
    this.#boundDigests.clear();
    this.#lastRequestDigest = undefined;
  }

  sanitizePayload(payload: unknown): unknown {
    const envelope = anthropicEnvelope(payload);
    if (envelope === undefined) {
      return undefined;
    }
    const { payload: record, messages } = envelope;
    const keptIndex = isManualThinkingEnabled(record) ? openToolRoundAssistant(messages) : -1;
    let digest = chainDigest(DIGEST_SEED, {
      system: record["system"] ?? null,
      tools: record["tools"] ?? null,
    });
    let changed = false;
    const nextMessages = messages.map((original, index): unknown => {
      const resolved = this.#resolveMessage(original, index, keptIndex, digest);
      if (resolved.changed) {
        changed = true;
      }
      digest = chainDigest(digest, resolved.message);
      return resolved.message;
    });
    this.#lastRequestDigest = digest;
    return changed ? { ...record, messages: nextMessages } : undefined;
  }

  #resolveMessage(
    original: unknown,
    index: number,
    keptIndex: number,
    prefixDigest: string,
  ): { readonly message: unknown; readonly changed: boolean } {
    if (!hasSignedThinking(original) || index === keptIndex) {
      return { message: original, changed: false };
    }
    const key = messageSignatureKey(original);
    const recorded = this.#boundDigests.get(key);
    if (recorded === prefixDigest) {
      return { message: original, changed: false };
    }
    if (
      recorded === undefined &&
      (this.#lastRequestDigest === undefined || this.#lastRequestDigest === prefixDigest)
    ) {
      this.#boundDigests.set(key, prefixDigest);
      return { message: original, changed: false };
    }
    return { message: stripSignedThinking(original), changed: true };
  }
}
