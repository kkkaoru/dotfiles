/** Runs with bun. Deterministic answer checks and latency statistics for on/off A/B scoring. */

export interface CheckBase {
  id?: string;
  weight?: number;
}

export type Check =
  | (CheckBase & { kind: "contains"; value: string })
  | (CheckBase & { kind: "notContains"; value: string })
  | (CheckBase & { kind: "matches"; pattern: string; flags?: string })
  | (CheckBase & { kind: "notMatches"; pattern: string; flags?: string })
  | (CheckBase & { kind: "exact"; value: string })
  | (CheckBase & { kind: "maxChars"; value: number })
  | (CheckBase & { kind: "maxLines"; value: number })
  | (CheckBase & { kind: "jsonEquals"; value: unknown });

export interface CheckOutcome {
  id: string;
  kind: Check["kind"];
  passed: boolean;
  weight: number;
}

export interface AnswerScore {
  /** Passed weight divided by total weight, in 0..1. */
  score: number;
  passed: number;
  total: number;
  outcomes: CheckOutcome[];
}

export interface Stats {
  count: number;
  mean: number;
  median: number;
  p95: number;
  min: number;
  max: number;
}

export interface RunSample {
  quality: number;
  latencyMs: number;
  allPassed: boolean;
  answerChars: number;
}

export interface ModeSummary {
  runs: number;
  quality: Stats;
  latencyMs: Stats;
  answerChars: Stats;
  passRate: number;
}

export interface Delta {
  qualityMean: number;
  qualityMedian: number;
  latencyMedianMs: number;
  passRate: number;
}

const DEFAULT_WEIGHT = 1;
const PERCENTILE = 0.95;
const ROUNDING = 10_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function round(value: number): number {
  return Math.round(value * ROUNDING) / ROUNDING;
}

function lineCount(text: string): number {
  const trimmed = text.trim();
  return trimmed.length === 0 ? 0 : trimmed.split("\n").length;
}

function attemptParse(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    return undefined;
  }
}

/** Accepts bare JSON or JSON embedded in prose/fences, so format noise does not fail the check. */
function parsedJson(text: string): unknown {
  const trimmed = text.trim();
  const direct = attemptParse(trimmed);
  if (direct !== undefined) {
    return direct;
  }
  const start = trimmed.search(/[{[]/u);
  const end = Math.max(trimmed.lastIndexOf("}"), trimmed.lastIndexOf("]"));
  return start >= 0 && end > start ? attemptParse(trimmed.slice(start, end + 1)) : undefined;
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      return false;
    }
    return left.every((entry, index) => deepEqual(entry, right[index]));
  }
  if (!isRecord(left) || !isRecord(right)) {
    return false;
  }
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) {
    return false;
  }
  return leftKeys.every((key) => Object.hasOwn(right, key) && deepEqual(left[key], right[key]));
}

function evaluate(answer: string, check: Check): boolean {
  switch (check.kind) {
    case "contains": {
      return answer.includes(check.value);
    }
    case "notContains": {
      return !answer.includes(check.value);
    }
    case "matches": {
      return new RegExp(check.pattern, check.flags).test(answer);
    }
    case "notMatches": {
      return !new RegExp(check.pattern, check.flags).test(answer);
    }
    case "exact": {
      return answer.trim() === check.value.trim();
    }
    case "maxChars": {
      return answer.trim().length <= check.value;
    }
    case "maxLines": {
      return lineCount(answer) <= check.value;
    }
    case "jsonEquals": {
      return deepEqual(parsedJson(answer), check.value);
    }
  }
}

export function scoreAnswer(answer: string, checks: readonly Check[]): AnswerScore {
  const outcomes: CheckOutcome[] = [];
  let totalWeight = 0;
  let passedWeight = 0;
  let passed = 0;
  for (const [index, check] of checks.entries()) {
    const weight = check.weight ?? DEFAULT_WEIGHT;
    const ok = evaluate(answer, check);
    outcomes.push({
      id: check.id ?? `${check.kind}-${index}`,
      kind: check.kind,
      passed: ok,
      weight,
    });
    totalWeight += weight;
    if (ok) {
      passedWeight += weight;
      passed += 1;
    }
  }
  return {
    score: totalWeight === 0 ? 0 : round(passedWeight / totalWeight),
    passed,
    total: outcomes.length,
    outcomes,
  };
}

interface Scan {
  sum: number;
  min: number;
  max: number;
  p95: number;
  lower: number;
  upper: number;
}

/** One pass keeps every read defined: no index access can fall off the array. */
function scan(sorted: readonly number[]): Scan {
  const middle = Math.floor(sorted.length / 2);
  const rank = Math.max(Math.ceil(sorted.length * PERCENTILE) - 1, 0);
  let sum = 0;
  let min = 0;
  let max = 0;
  let p95 = 0;
  let lower = 0;
  let upper = 0;
  for (const [index, value] of sorted.entries()) {
    sum += value;
    if (index === 0) {
      min = value;
    }
    if (index === middle - 1) {
      lower = value;
    }
    if (index === middle) {
      upper = value;
    }
    if (index === rank) {
      p95 = value;
    }
    max = value;
  }
  return { sum, min, max, p95, lower, upper };
}

export function stats(values: readonly number[]): Stats {
  if (values.length === 0) {
    return { count: 0, mean: 0, median: 0, p95: 0, min: 0, max: 0 };
  }
  const sorted = values.toSorted((left, right) => left - right);
  const { sum, min, max, p95, lower, upper } = scan(sorted);
  return {
    count: sorted.length,
    mean: sum / sorted.length,
    median: sorted.length % 2 === 0 ? (lower + upper) / 2 : upper,
    p95,
    min,
    max,
  };
}

export function summarize(samples: readonly RunSample[]): ModeSummary {
  let passed = 0;
  for (const sample of samples) {
    if (sample.allPassed) {
      passed += 1;
    }
  }
  return {
    runs: samples.length,
    quality: stats(samples.map((sample) => sample.quality)),
    latencyMs: stats(samples.map((sample) => sample.latencyMs)),
    answerChars: stats(samples.map((sample) => sample.answerChars)),
    passRate: samples.length === 0 ? 0 : round(passed / samples.length),
  };
}

export function delta(on: ModeSummary, off: ModeSummary): Delta {
  return {
    qualityMean: round(on.quality.mean - off.quality.mean),
    qualityMedian: round(on.quality.median - off.quality.median),
    latencyMedianMs: Math.round(on.latencyMs.median - off.latencyMs.median),
    passRate: round(on.passRate - off.passRate),
  };
}
