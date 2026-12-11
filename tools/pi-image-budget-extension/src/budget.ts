// This TypeScript file is executed with Bun.

export const OMITTED = "[image omitted: only the newest images of this conversation are sent]";

// Reserve 60% of maxRequestBytes for encoded image payloads, leaving headroom for text and tools.
const REQUEST_IMAGE_BYTE_SHARE = 0.6;

interface Slot {
  readonly content: unknown[];
  readonly index: number;
  readonly bytes: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isImage(block: unknown): block is Record<string, unknown> {
  return isRecord(block) && block["type"] === "image";
}

function encodedBytesOf(block: Record<string, unknown>): number {
  const { data } = block;
  return typeof data === "string" ? data.length : 0;
}

function contentOf(message: unknown): unknown[] {
  const content = isRecord(message) ? message["content"] : undefined;
  return Array.isArray(content) ? content : [];
}

// Oldest first, so everything before the newest kept slot is what gets dropped.
function slotsOf(message: unknown): Slot[] {
  const content = contentOf(message);
  const slots: Slot[] = [];
  content.forEach((block, index) => {
    if (isImage(block)) {
      slots.push({ content, index, bytes: encodedBytesOf(block) });
    }
  });
  return slots;
}

export interface ImageLimitShape {
  readonly maxPerMessage?: number | undefined;
  readonly maxPerRequest?: number | undefined;
}

export interface InputLimitsShape {
  readonly maxRequestBytes?: number | undefined;
  readonly images?: ImageLimitShape | undefined;
}

export interface ImageCaps {
  readonly keep: number;
  readonly perMessage: number;
  readonly maxTotalBytes: number;
  readonly quantum: number;
}

export interface CapImageOptions {
  readonly maxTotalBytes?: number | undefined;
  readonly quantum?: number | undefined;
  readonly stickyOffloadCount?: number | undefined;
}

export interface CapImageOutcome {
  readonly dropped: number;
  readonly offloadedCount: number;
}

function isInputLimits(limits: ImageLimitShape | InputLimitsShape): limits is InputLimitsShape {
  return "images" in limits || "maxRequestBytes" in limits;
}

function resolveMaxTotalBytes(maxRequestBytes: number | undefined): number {
  return typeof maxRequestBytes === "number" &&
    Number.isFinite(maxRequestBytes) &&
    maxRequestBytes > 0
    ? Math.floor(maxRequestBytes * REQUEST_IMAGE_BYTE_SHARE)
    : Number.POSITIVE_INFINITY;
}

function resolveQuantum(keep: number): number {
  return Number.isFinite(keep) && keep > 1 ? Math.max(1, Math.floor(keep / 2)) : 1;
}

function unwrapLimits(limits: ImageLimitShape | InputLimitsShape): InputLimitsShape {
  return isInputLimits(limits) ? limits : { images: limits };
}

/** Resolves image count, byte, and cache-stable offload quantum caps from model inputLimits. */
export function imageCapsOf(
  limits: ImageLimitShape | InputLimitsShape | undefined,
): ImageCaps | undefined {
  if (limits === undefined) {
    return undefined;
  }
  const { images, maxRequestBytes } = unwrapLimits(limits);
  const keep = images?.maxPerRequest ?? Number.POSITIVE_INFINITY;
  const perMessage = images?.maxPerMessage ?? keep;
  const maxTotalBytes = resolveMaxTotalBytes(maxRequestBytes);
  if (!Number.isFinite(keep) && !Number.isFinite(perMessage) && !Number.isFinite(maxTotalBytes)) {
    return undefined;
  }
  return { keep, perMessage, maxTotalBytes, quantum: resolveQuantum(keep) };
}

function roundUpToQuantum(value: number, quantum: number, maxValue: number): number {
  const step = Math.max(1, Math.floor(quantum));
  return Math.min(maxValue, Math.ceil(value / step) * step);
}

function collectPerMessageSlots(
  messages: readonly unknown[],
  perMessage: number,
): { readonly kept: Slot[]; readonly perMessageDropped: Slot[] } {
  const kept: Slot[] = [];
  const perMessageDropped: Slot[] = [];
  messages.forEach((message) => {
    const slots = slotsOf(message);
    const cut = Math.max(0, slots.length - perMessage);
    perMessageDropped.push(...slots.slice(0, cut));
    kept.push(...slots.slice(cut));
  });
  return { kept, perMessageDropped };
}

function computeByteCut(slots: readonly Slot[], startIndex: number, maxTotalBytes: number): number {
  if (!Number.isFinite(maxTotalBytes)) {
    return startIndex;
  }
  let total = 0;
  for (const slot of slots.slice(startIndex)) {
    total += slot.bytes;
  }
  let cut = startIndex;
  for (const slot of slots.slice(startIndex)) {
    if (total <= maxTotalBytes) {
      break;
    }
    total -= slot.bytes;
    cut += 1;
  }
  return cut;
}

/**
 * Replaces older images beyond request count, per-message count, or total base64 byte budgets
 * with a text note. When `quantum > 1`, count overflows advance the offload watermark in batches
 * and `stickyOffloadCount` preserves that watermark across turns so the prompt cache prefix stays
 * stable until the next batch fills.
 */
export function capImagesWithPolicy(
  messages: readonly unknown[],
  keep: number,
  perMessage: number,
  options: CapImageOptions = {},
): CapImageOutcome {
  const { kept, perMessageDropped } = collectPerMessageSlots(messages, perMessage);
  const quantum = options.quantum ?? 1;
  const maxTotalBytes = options.maxTotalBytes ?? Number.POSITIVE_INFINITY;
  const sticky = Math.max(0, Math.min(options.stickyOffloadCount ?? 0, kept.length));
  const minCountCut = Math.max(0, kept.length - keep);
  const countCut =
    minCountCut > sticky ? roundUpToQuantum(minCountCut, quantum, kept.length) : sticky;
  const finalCut = computeByteCut(kept, countCut, maxTotalBytes);
  const dropped = [...perMessageDropped, ...kept.slice(0, finalCut)];
  dropped.forEach(({ content, index }) => {
    content[index] = { type: "text", text: OMITTED };
  });
  return { dropped: dropped.length, offloadedCount: finalCut };
}

/** Backward-compatible convenience wrapper returning how many images were dropped. */
export function capImages(
  messages: readonly unknown[],
  keep: number,
  perMessage: number,
  options: CapImageOptions = {},
): number {
  return capImagesWithPolicy(messages, keep, perMessage, options).dropped;
}
