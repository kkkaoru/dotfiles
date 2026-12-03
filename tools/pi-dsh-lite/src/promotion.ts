/** Runs with bun. Detect assistant activity that releases the first-turn anchor. */

import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { SessionView } from "./context.ts";

export function scanSessionPhase(entries: readonly SessionEntry[]): boolean {
  let lastCompaction = -1;
  for (let index = 0; index < entries.length; index += 1) {
    if (entries[index]?.type === "compaction") {
      lastCompaction = index;
    }
  }
  for (let index = lastCompaction + 1; index < entries.length; index += 1) {
    const entry = entries[index];
    if (
      entry?.type === "message" &&
      (entry.message.role === "assistant" || entry.message.role === "toolResult")
    ) {
      return true;
    }
  }
  return false;
}

/** Release is sticky for the whole branch, including across compaction. */
export function branchPromoted(entries: readonly SessionEntry[]): boolean {
  return entries.some((entry) => entry.type === "message" && entry.message.role === "assistant");
}

export function sessionEntries(ctx: SessionView): SessionEntry[] {
  return ctx.sessionManager.getBranch();
}

export function shouldPromote(ctx: SessionView): boolean {
  const entries = sessionEntries(ctx);
  return branchPromoted(entries) || scanSessionPhase(entries);
}
