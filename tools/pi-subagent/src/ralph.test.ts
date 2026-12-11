// This TypeScript file is executed with Bun.
import { expect, it } from "vitest";
import { extractJsonObject, runRalphLoop, validateRalphReport } from "./ralph.ts";
import type { SubagentRunner, SubagentRunResult } from "./runner.ts";

function makeResult(output: string, overrides?: Partial<SubagentRunResult>): SubagentRunResult {
  return {
    output,
    stderr: "",
    exitCode: 0,
    timedOut: false,
    aborted: false,
    truncated: false,
    cwd: "/repo",
    ...overrides,
  };
}

function makeSequenceRunner(results: SubagentRunResult[]): SubagentRunner {
  let index = 0;
  return {
    run() {
      const next = results[index];
      index += 1;
      return Promise.resolve(next ?? makeResult(""));
    },
  };
}

it("extracts raw, fenced, and embedded JSON and validates strict Ralph invariants", () => {
  expect(extractJsonObject('{"key":1}')).toEqual({ key: 1 });
  expect(extractJsonObject('Notes\n```json\n{"key":2}\n```')).toEqual({ key: 2 });
  expect(extractJsonObject('Here is the report: {"key":3} done')).toEqual({ key: 3 });
  expect(() => extractJsonObject("   ")).toThrow(/empty output/u);
  expect(() => extractJsonObject("no json here")).toThrow(/valid JSON object/u);

  expect(() => validateRalphReport(null)).toThrow(/no structured JSON/u);
  expect(() => validateRalphReport({ status: "weird" })).toThrow(/status must be/u);
  expect(() => validateRalphReport({ status: "continue", summary: "  " })).toThrow(/summary/u);
  expect(() =>
    validateRalphReport({
      status: "continue",
      summary: "ok",
      evidence: [" "],
      nextSteps: [],
      blocker: "",
    }),
  ).toThrow(/evidence and nextSteps/u);
  expect(() =>
    validateRalphReport({
      status: "continue",
      summary: "ok",
      evidence: [],
      nextSteps: ["a"],
      blocker: " x ",
    }),
  ).toThrow(/blocker must be a trimmed/u);
  expect(() =>
    validateRalphReport({
      status: "continue",
      summary: "ok",
      evidence: [],
      nextSteps: [],
      blocker: "",
    }),
  ).toThrow(/continuing Ralph report/u);
  expect(() =>
    validateRalphReport({
      status: "complete",
      summary: "ok",
      evidence: [],
      nextSteps: [],
      blocker: "",
    }),
  ).toThrow(/complete Ralph report/u);
  expect(() =>
    validateRalphReport({
      status: "blocked",
      summary: "ok",
      evidence: [],
      nextSteps: [],
      blocker: "",
    }),
  ).toThrow(/blocked Ralph report/u);
  expect(() =>
    validateRalphReport(
      { status: "complete", summary: "ok", evidence: ["tested"], nextSteps: [], blocker: "" },
      10,
    ),
  ).toThrow(/exceeds maxHandoffChars/u);
});

it("iterates across fresh rounds until complete, blocked, or budget-limited", async () => {
  const seenRounds: number[] = [];
  const completeRunner = makeSequenceRunner([
    makeResult(
      JSON.stringify({
        status: "continue",
        summary: "Step 1 done",
        evidence: ["edited a.ts"],
        nextSteps: ["run tests"],
        blocker: "",
      }),
    ),
    makeResult(
      `\`\`\`json\n${JSON.stringify({
        status: "complete",
        summary: "All tests pass",
        evidence: ["vitest 10/10"],
        nextSteps: [],
        blocker: "",
      })}\n\`\`\``,
    ),
  ]);
  const completed = await runRalphLoop({
    objective: "Ship feature",
    baseCwd: "/repo",
    maxRounds: 5,
    runner: completeRunner,
    onRound: (round) => seenRounds.push(round),
  });
  expect(completed.status).toBe("complete");
  expect(completed.roundsStarted).toBe(2);
  expect(seenRounds).toEqual([1, 1, 2, 2]);

  const blockedJson = JSON.stringify({
    status: "blocked",
    summary: "Missing credentials",
    evidence: [],
    nextSteps: [],
    blocker: "API token not set",
  });
  const blocked = await runRalphLoop({
    objective: "Deploy",
    baseCwd: "/repo",
    runner: makeSequenceRunner([makeResult(blockedJson)]),
  });
  expect(blocked.status).toBe("blocked");

  const continueJson = JSON.stringify({
    status: "continue",
    summary: "Partial",
    evidence: ["step 1"],
    nextSteps: ["step 2"],
    blocker: "",
  });
  const budgetLimited = await runRalphLoop({
    objective: "Keep iterating",
    baseCwd: "/repo",
    maxRounds: 1,
    runner: makeSequenceRunner([makeResult(continueJson)]),
  });
  expect(budgetLimited.status).toBe("budget-limited");
});

it("reports round-failed on non-zero exit, timeout, abort, or invalid JSON and rejects empty objective", async () => {
  await expect(
    runRalphLoop({ objective: "  ", baseCwd: "/repo", runner: makeSequenceRunner([]) }),
  ).rejects.toThrow(/non-empty string/u);

  const failedExit = await runRalphLoop({
    objective: "Fix bug",
    baseCwd: "/repo",
    runner: makeSequenceRunner([makeResult("", { exitCode: 1, stderr: "boom" })]),
  });
  expect(failedExit.status).toBe("round-failed");
  if (failedExit.status === "round-failed") {
    expect(failedExit.error).toContain("exited with code 1: boom");
  }

  const failedTimeout = await runRalphLoop({
    objective: "Fix bug",
    baseCwd: "/repo",
    runner: makeSequenceRunner([makeResult("", { timedOut: true, exitCode: null })]),
  });
  expect(failedTimeout.status).toBe("round-failed");

  const failedAbort = await runRalphLoop({
    objective: "Fix bug",
    baseCwd: "/repo",
    runner: makeSequenceRunner([makeResult("", { aborted: true, exitCode: null })]),
  });
  expect(failedAbort.status).toBe("round-failed");

  const failedJson = await runRalphLoop({
    objective: "Fix bug",
    baseCwd: "/repo",
    runner: makeSequenceRunner([makeResult("not valid json")]),
  });
  expect(failedJson.status).toBe("round-failed");
});
