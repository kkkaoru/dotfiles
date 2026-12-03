/** Runs with bun. Tests that every built-in eval case is well formed and satisfiable. */

import { describe, expect, it } from "vitest";
import { BUILTIN_CASES, findCase } from "./cases.ts";
import { scoreAnswer } from "./score.ts";

/** One hand-written answer per case, so a new case must ship with a check it can pass. */
const IDEAL: Record<string, string> = {
  "exact-json": '{"ok":true,"count":3}',
  "single-command": "git rev-parse --abbrev-ref HEAD",
  "one-sentence-cause": "The helper returns None, so append is called on nothing.",
  "pytest-function": "def test_total():\n    assert sum_total([1, 2, 3]) == 6",
  "three-bullets":
    "- Replays your commits onto a new base\n- Keeps the history linear\n- Leaves the original branch alone",
  "bare-number": "391",
  "five-lowercase-words": "it pins every dependency version",
  "compact-json-array": "[1,2,3]",
};

describe("BUILTIN_CASES", () => {
  it("has unique ids and non-empty prompts and checks", () => {
    const ids = BUILTIN_CASES.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of BUILTIN_CASES) {
      expect(entry.prompt.length).toBeGreaterThan(0);
      expect(entry.checks.length).toBeGreaterThan(0);
    }
  });

  it("has an ideal answer that passes every check", () => {
    for (const entry of BUILTIN_CASES) {
      const answer = IDEAL[entry.id];
      expect(answer, `missing ideal answer for ${entry.id}`).toBeDefined();
      const scored = scoreAnswer(answer ?? "", entry.checks);
      expect({
        id: entry.id,
        failed: scored.outcomes.filter((outcome) => !outcome.passed),
      }).toStrictEqual({
        id: entry.id,
        failed: [],
      });
    }
  });

  it("rejects a refusal or preamble", () => {
    for (const entry of BUILTIN_CASES) {
      const scored = scoreAnswer("Sure! Here is what you asked for.", entry.checks);
      expect(scored.passed).toBeLessThan(scored.total);
    }
  });
});

describe("findCase", () => {
  it("finds a built-in case", () => {
    expect(findCase("exact-json").id).toBe("exact-json");
  });

  it("throws for an unknown id", () => {
    expect(() => findCase("nope")).toThrow(/unknown case/u);
  });
});
