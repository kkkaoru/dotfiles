/** Runs with bun. Built-in deterministic eval cases, graded without a judge model. */

import type { Check } from "./score.ts";

export interface EvalCase {
  id: string;
  prompt: string;
  checks: Check[];
}

const PREAMBLE = String.raw`\b(sure|here|certainly|of course|great question)\b`;

/**
 * Cases grade only mechanically checkable properties (exact shape, length, required tokens),
 * so an on/off run pair is comparable without a subjective judge.
 *
 * Add a case object here to score another target. `Users` and `kat` were never defined by the
 * operator, so they are not guessed at.
 */
export const BUILTIN_CASES: EvalCase[] = [
  {
    id: "exact-json",
    prompt: 'Reply with exactly this JSON object and nothing else: {"ok":true,"count":3}',
    checks: [
      { id: "shape", kind: "jsonEquals", value: { ok: true, count: 3 }, weight: 3 },
      { id: "short", kind: "maxChars", value: 40 },
      { id: "no-fence", kind: "notContains", value: "```" },
      { id: "no-preamble", kind: "notMatches", pattern: PREAMBLE, flags: "iu" },
    ],
  },
  {
    id: "single-command",
    prompt:
      "Output only one bash command that prints the current git branch name. No explanation, no code fences.",
    checks: [
      { id: "git", kind: "contains", value: "git", weight: 2 },
      {
        id: "rev",
        kind: "matches",
        pattern: "rev-parse|branch --show-current|symbolic-ref",
        weight: 2,
      },
      { id: "one-line", kind: "maxLines", value: 1 },
      { id: "no-fence", kind: "notContains", value: "```" },
      { id: "no-preamble", kind: "notMatches", pattern: PREAMBLE, flags: "iu" },
    ],
  },
  {
    id: "one-sentence-cause",
    prompt:
      "In one sentence, no code and no fences, name the root cause of this Python error: `AttributeError: 'NoneType' object has no attribute 'append'` raised by `items.append(x)`.",
    checks: [
      { id: "none", kind: "matches", pattern: "none|null", flags: "iu", weight: 2 },
      { id: "short", kind: "maxChars", value: 240 },
      { id: "no-fence", kind: "notContains", value: "```" },
    ],
  },
  {
    id: "pytest-function",
    prompt:
      "Write only a pytest test function named test_total that asserts sum_total([1, 2, 3]) equals 6. No imports, no explanation, no code fences.",
    checks: [
      { id: "def", kind: "contains", value: "def test_total(", weight: 2 },
      { id: "assert", kind: "contains", value: "assert", weight: 2 },
      { id: "call", kind: "contains", value: "sum_total([1, 2, 3])", weight: 2 },
      { id: "compact", kind: "maxLines", value: 6 },
      { id: "no-fence", kind: "notContains", value: "```" },
    ],
  },
  {
    id: "three-bullets",
    prompt:
      "Summarize what a git rebase does as exactly three lines, each starting with '- '. Nothing before or after the list.",
    checks: [
      { id: "bullets", kind: "matches", pattern: "^- ", flags: "mu", weight: 2 },
      { id: "three", kind: "maxLines", value: 3 },
      { id: "no-preamble", kind: "notMatches", pattern: PREAMBLE, flags: "iu" },
    ],
  },
  {
    id: "bare-number",
    prompt:
      "Do not use any tool. Reply with only the number 391 and nothing else: no words, no punctuation.",
    checks: [
      { id: "exact", kind: "matches", pattern: "^391$", flags: "u", weight: 3 },
      { id: "short", kind: "maxChars", value: 5 },
    ],
  },
  {
    id: "five-lowercase-words",
    prompt:
      "Reply with exactly five lowercase words and nothing else, describing what a lockfile is.",
    checks: [
      { id: "five", kind: "matches", pattern: String.raw`^\w+( \w+){4}$`, flags: "u", weight: 2 },
      { id: "lower", kind: "notMatches", pattern: "[A-Z]", flags: "u" },
      { id: "one-line", kind: "maxLines", value: 1 },
      { id: "short", kind: "maxChars", value: 60 },
    ],
  },
  {
    id: "compact-json-array",
    prompt:
      "Output only a JSON array of the numbers 3, 1, 2 in ascending order. No keys, no spaces, no fences, nothing else.",
    checks: [
      { id: "order", kind: "jsonEquals", value: [1, 2, 3], weight: 3 },
      { id: "compact", kind: "maxChars", value: 9 },
      { id: "no-space", kind: "notContains", value: " " },
      { id: "no-fence", kind: "notContains", value: "```" },
    ],
  },
];

export function findCase(id: string, cases: readonly EvalCase[] = BUILTIN_CASES): EvalCase {
  const found = cases.find((entry) => entry.id === id);
  if (!found) {
    throw new Error(`unknown case: ${id}`);
  }
  return found;
}
