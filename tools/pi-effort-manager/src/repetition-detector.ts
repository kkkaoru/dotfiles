// This TypeScript file is executed with Bun.

export type StreamBlockKind = "thinking" | "text";

export type RepetitionMatch =
  | {
      readonly kind: StreamBlockKind;
      readonly reason: "periodic" | "symbol-spam";
      readonly period: number;
      readonly repeats: number;
      readonly covered: number;
    }
  | {
      readonly kind: StreamBlockKind;
      readonly reason: "low-diversity-lines";
      readonly uniqueLines: number;
      readonly topCount: number;
      readonly sample: string;
    };

const MIN_PERIOD = 4;
const MAX_PERIOD = 400;
const SYMBOL_SPAM_CHARS = 1500;
const LINE_WINDOW_CHARS = 2400;
const MAX_LOW_DIVERSITY_UNIQUE = 4;
const MIN_SUBSTANTIVE_LINE_LENGTH = 4;
const MAX_FILLER_LINE_LENGTH = 64;
const DOMINANT_FILLER_RATIO = 0.42;
const ALPHA_NUM = /[\p{L}\p{N}]/u;
const HAS_LETTER = /\p{L}/u;

interface Thresholds {
  readonly minChars: number;
  readonly minRepeats: number;
  readonly minLineCount: number;
}

function thresholdsFor(kind: StreamBlockKind): Thresholds {
  return kind === "thinking"
    ? { minChars: 480, minRepeats: 6, minLineCount: 24 }
    : { minChars: 1200, minRepeats: 12, minLineCount: 40 };
}

function suffixMatchLength(tail: string, period: number): number {
  let matched = 0;
  const maxCheck = tail.length - period;
  while (
    matched < maxCheck &&
    tail.codePointAt(tail.length - 1 - matched) ===
      tail.codePointAt(tail.length - 1 - matched - period)
  ) {
    matched += 1;
  }
  return matched;
}

function classifyPeriod(
  tail: string,
  period: number,
  kind: StreamBlockKind,
  thresholds: Thresholds,
): RepetitionMatch | undefined {
  const covered = suffixMatchLength(tail, period) + period;
  const repeats = Math.floor(covered / period);
  if (repeats < thresholds.minRepeats) {
    return undefined;
  }
  const unit = tail.slice(tail.length - period);
  if (ALPHA_NUM.test(unit)) {
    return covered >= thresholds.minChars
      ? { kind, reason: "periodic", period, repeats, covered }
      : undefined;
  }
  return covered >= SYMBOL_SPAM_CHARS
    ? { kind, reason: "symbol-spam", period, repeats, covered }
    : undefined;
}

function detectPeriodicSuffix(
  tail: string,
  kind: StreamBlockKind,
  thresholds: Thresholds,
): RepetitionMatch | undefined {
  if (tail.length < thresholds.minChars) {
    return undefined;
  }
  const maxPeriod = Math.min(MAX_PERIOD, Math.floor(tail.length / 2));
  for (let period = MIN_PERIOD; period <= maxPeriod; period += 1) {
    const match = classifyPeriod(tail, period, kind, thresholds);
    if (match !== undefined) {
      return match;
    }
  }
  return undefined;
}

function countLineFrequencies(lines: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const line of lines) {
    counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  return counts;
}

function isSubstantiveLine(line: string): boolean {
  return line.length >= MIN_SUBSTANTIVE_LINE_LENGTH && HAS_LETTER.test(line);
}

interface TopLinesSummary {
  readonly topLine: string;
  readonly topCount: number;
  readonly secondLine: string;
  readonly secondCount: number;
}

function topTwoLines(counts: ReadonlyMap<string, number>): TopLinesSummary {
  const ranked = [...counts.entries()].toSorted((left, right) => right[1] - left[1]);
  const [top = ["", 0], second = ["", 0]] = ranked;
  return {
    topLine: top[0],
    topCount: top[1],
    secondLine: second[0],
    secondCount: second[1],
  };
}

function isLowDiversityAttractor(
  uniqueCount: number,
  minLineCount: number,
  summary: TopLinesSummary,
): boolean {
  const narrowSet =
    uniqueCount <= MAX_LOW_DIVERSITY_UNIQUE &&
    (isSubstantiveLine(summary.topLine) || isSubstantiveLine(summary.secondLine)) &&
    (summary.topCount >= Math.ceil(minLineCount / 3) ||
      summary.topCount + summary.secondCount >= Math.ceil(minLineCount * 0.75));
  const dominantFiller =
    isSubstantiveLine(summary.topLine) &&
    summary.topLine.length <= MAX_FILLER_LINE_LENGTH &&
    summary.topCount >= Math.ceil(minLineCount * DOMINANT_FILLER_RATIO) &&
    uniqueCount <= Math.floor(minLineCount / 3);
  return narrowSet || dominantFiller;
}

function detectLowDiversityLines(
  tail: string,
  kind: StreamBlockKind,
  minLineCount: number,
): RepetitionMatch | undefined {
  const lines = tail
    .slice(-LINE_WINDOW_CHARS)
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length < minLineCount) {
    return undefined;
  }
  const counts = countLineFrequencies(lines.slice(-minLineCount));
  const summary = topTwoLines(counts);
  return isLowDiversityAttractor(counts.size, minLineCount, summary)
    ? {
        kind,
        reason: "low-diversity-lines",
        uniqueLines: counts.size,
        topCount: summary.topCount,
        sample: summary.topLine.slice(0, 48),
      }
    : undefined;
}

/**
 * Detects degenerate repetition loops in a streaming thinking or text tail.
 * Requires sustained exact periodicity or a low-diversity line attractor so normal
 * analytical reasoning, code, logs, and markdown tables do not trigger false positives.
 */
export function detectRepetitionLoop(
  tail: string,
  kind: StreamBlockKind,
): RepetitionMatch | undefined {
  const thresholds = thresholdsFor(kind);
  return (
    detectPeriodicSuffix(tail, kind, thresholds) ??
    detectLowDiversityLines(tail, kind, thresholds.minLineCount)
  );
}

export function describeRepetitionMatch(match: RepetitionMatch): string {
  if (match.reason === "low-diversity-lines") {
    return `${String(match.uniqueLines)} repeating lines, e.g. ${JSON.stringify(match.sample)}`;
  }
  return `${String(match.repeats)}x ${String(match.period)}-char cycle`;
}
