// This TypeScript file is executed with Bun.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { capImagesWithPolicy, imageCapsOf } from "./src/budget.ts";

interface SessionBudgetState {
  warned: boolean;
  offloadedCount: number;
  lastObservedImages: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function countMessageImages(message: unknown): number {
  const content = isRecord(message) ? message["content"] : undefined;
  if (!Array.isArray(content)) {
    return 0;
  }
  return content.filter((block) => isRecord(block) && block["type"] === "image").length;
}

function countImages(messages: readonly unknown[]): number {
  let count = 0;
  for (const message of messages) {
    count += countMessageImages(message);
  }
  return count;
}

// Pi describes a model's image caps but does not enforce them, so this trims each request.
// It offloads older images in cache-stable batches and enforces the request byte budget.
export default function imageBudget(pi: ExtensionAPI): void {
  const state: SessionBudgetState = {
    warned: false,
    offloadedCount: 0,
    lastObservedImages: 0,
  };
  const reset = (): void => {
    state.offloadedCount = 0;
    state.lastObservedImages = 0;
  };
  pi.on("session_start", reset);
  pi.on("session_tree", reset);
  pi.on("session_compact", reset);
  pi.on("session_shutdown", reset);
  pi.on("context", (event, ctx) => {
    const caps = imageCapsOf(ctx.model?.inputLimits);
    if (caps === undefined) {
      return;
    }
    const observed = countImages(event.messages);
    if (observed < state.lastObservedImages) {
      state.offloadedCount = 0;
    }
    state.lastObservedImages = observed;
    const outcome = capImagesWithPolicy(event.messages, caps.keep, caps.perMessage, {
      maxTotalBytes: caps.maxTotalBytes,
      quantum: caps.quantum,
      stickyOffloadCount: state.offloadedCount,
    });
    state.offloadedCount = outcome.offloadedCount;
    if (outcome.dropped > 0 && !state.warned) {
      state.warned = true;
      ctx.ui.notify(
        `image-budget: ${String(outcome.dropped)} older images are left out of this request; the newest ones are sent.`,
        "info",
      );
    }
    return { messages: event.messages };
  });
}
