// This TypeScript file is executed with Bun.
import { expect, it } from "vitest";
import {
  blockReasonInPlanMode,
  EXIT_PLAN_TOOL_NAME,
  INITIAL_PLAN_STATE,
  parsePlanCommand,
  PLAN_ENTRY_TYPE,
  restorePlanState,
  transitionNotice,
  validatePlanDocument,
} from "./state.ts";

it("parses /plan commands across empty, on, off, exit, status, and prompt variants", () => {
  expect(parsePlanCommand("")).toStrictEqual({ kind: "enter" });
  expect(parsePlanCommand("on")).toStrictEqual({ kind: "enter" });
  expect(parsePlanCommand("OFF")).toStrictEqual({ kind: "exit" });
  expect(parsePlanCommand("exit")).toStrictEqual({ kind: "exit" });
  expect(parsePlanCommand("status")).toStrictEqual({ kind: "status" });
  expect(parsePlanCommand("Design the caching layer")).toStrictEqual({
    kind: "enter",
    prompt: "Design the caching layer",
  });
});

it("restores latest plan state from session branch entries and ignores unrelated entries", () => {
  expect(restorePlanState([])).toStrictEqual(INITIAL_PLAN_STATE);
  expect(
    restorePlanState([
      null,
      { type: "message", role: "user" },
      { type: "custom", customType: "other", data: { active: true } },
      { type: "custom", customType: PLAN_ENTRY_TYPE, data: { active: true, entered: true } },
      { type: "custom", customType: PLAN_ENTRY_TYPE, data: { active: false, entered: true } },
    ]),
  ).toStrictEqual({ active: false, entered: true });
});

it("validates plan documents and blocks mutating tools only while active", () => {
  expect(validatePlanDocument("   ")).toContain("must not be empty");
  expect(validatePlanDocument("No heading here")).toContain('"# <Title>"');
  expect(validatePlanDocument("# Architecture Plan\n\nDetails.")).toBeUndefined();

  expect(blockReasonInPlanMode(false, "edit", { path: "a.ts" })).toBeUndefined();
  expect(blockReasonInPlanMode(true, "read", { path: "a.ts" })).toBeUndefined();
  expect(blockReasonInPlanMode(true, "edit", { path: "a.ts" })).toContain(EXIT_PLAN_TOOL_NAME);
  expect(blockReasonInPlanMode(true, "bash", { command: "rm -rf" })).toContain(
    "Plan mode is active",
  );
  expect(
    blockReasonInPlanMode(true, "str_replace_editor", { command: "view", path: "a.ts" }),
  ).toBeUndefined();
  expect(
    blockReasonInPlanMode(true, "str_replace_editor", { command: "str_replace", path: "a.ts" }),
  ).toContain("Plan mode is active");

  expect(transitionNotice(true)).toContain("Plan mode is ACTIVE");
  expect(transitionNotice(false)).toContain("Plan mode is now INACTIVE");
});
