/** Runs with bun. Tests for the interleaved run matrix and Pi invocation inputs. */

import { describe, expect, it } from "vitest";
import { BUILTIN_CASES } from "./cases.ts";
import { buildPlan, envFor, piArgs } from "./plan.ts";

const CASES = BUILTIN_CASES.slice(0, 2);

describe("buildPlan", () => {
  it("runs every case in both modes once per repetition", () => {
    const plan = buildPlan(CASES, 3);
    expect(plan).toHaveLength(CASES.length * 2 * 3);
    const keys = plan.map((run) => `${run.caseId}/${run.mode}/${run.repetition}`);
    expect(new Set(keys).size).toBe(plan.length);
  });

  it("flips the mode order on odd repetitions", () => {
    const plan = buildPlan(CASES.slice(0, 1), 2);
    expect(plan.map((run) => `${run.mode}${run.repetition}`)).toStrictEqual([
      "off0",
      "on0",
      "on1",
      "off1",
    ]);
  });

  it("carries the case prompt", () => {
    const plan = buildPlan(CASES, 1);
    expect(plan[0]?.prompt).toBe(CASES[0]?.prompt);
  });

  it("rejects a non-positive repetition count", () => {
    expect(() => buildPlan(CASES, 0)).toThrow(/at least 1/u);
  });
});

describe("envFor", () => {
  it("sets only the toggle on top of the base environment", () => {
    const env = envFor("on", { PATH: "/bin", EMPTY: undefined });
    expect(env.PATH).toBe("/bin");
    expect(env.PI_DSH_LITE).toBe("1");
    expect(Object.hasOwn(env, "EMPTY")).toBe(false);
  });

  it("disables the extension for the off mode", () => {
    expect(envFor("off", {}).PI_DSH_LITE).toBe("0");
  });

  it("keeps the provider and model environment untouched", () => {
    const env = envFor("on", { PI_MODEL: "fixed" });
    expect(env.PI_MODEL).toBe("fixed");
  });
});

describe("piArgs", () => {
  it("runs non-interactively without a session and loads the extension", () => {
    expect(piArgs("hi", "m", "./index.ts")).toStrictEqual([
      "-p",
      "--no-session",
      "--model",
      "m",
      "-e",
      "./index.ts",
      "hi",
    ]);
  });
});
