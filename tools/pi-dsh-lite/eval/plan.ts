/** Runs with bun. Builds the interleaved on/off run matrix and the Pi invocation inputs. */

import process from "node:process";
import { ENABLED_ENV } from "../src/constants.ts";
import type { EvalCase } from "./cases.ts";

export type Mode = "on" | "off";

export interface PlannedRun {
  caseId: string;
  mode: Mode;
  repetition: number;
  prompt: string;
}

/**
 * Order flips with the repetition so drift (catalog warm-up, rate limiting) does not
 * favour whichever mode always runs first.
 */
export function buildPlan(cases: readonly EvalCase[], repetitions: number): PlannedRun[] {
  if (repetitions < 1) {
    throw new Error("repetitions must be at least 1");
  }
  const plan: PlannedRun[] = [];
  for (let repetition = 0; repetition < repetitions; repetition += 1) {
    const modes: Mode[] = repetition % 2 === 0 ? ["off", "on"] : ["on", "off"];
    for (const entry of cases) {
      for (const mode of modes) {
        plan.push({ caseId: entry.id, mode, repetition, prompt: entry.prompt });
      }
    }
  }
  return plan;
}

/** Only the toggle changes between modes, so provider and model stay fixed. */
export function envFor(
  mode: Mode,
  base: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined) {
      env[key] = value;
    }
  }
  env[ENABLED_ENV] = mode === "on" ? "1" : "0";
  return env;
}

export function piArgs(prompt: string, model: string, extension: string): string[] {
  return ["-p", "--no-session", "--model", model, "-e", extension, prompt];
}
