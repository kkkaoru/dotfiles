/** Runs with bun. CLI: repeatable on/off A/B runs of pi-dsh-lite with JSON and markdown output. */

import { mkdir, writeFile } from "node:fs/promises";
import nodePath from "node:path";
import process from "node:process";
import { BUILTIN_CASES, findCase, type EvalCase } from "./cases.ts";
import { buildPlan, envFor, piArgs, type PlannedRun } from "./plan.ts";
import { buildReport, formatMarkdown, type RunRecord } from "./report.ts";
import { scoreAnswer } from "./score.ts";

const DEFAULT_MODEL = "cloudflare-ai-gateway/workers-ai/@cf/deepseek-ai/deepseek-v4.1-flash-1017";
const DEFAULT_REPETITIONS = 3;
const DEFAULT_OUT = "eval/results/ab.json";
const DEFAULT_EXTENSION = "./index.ts";
const LOG_PREVIEW = 400;
const WARMUP_PROMPT = "Reply with exactly: ok";

const USAGE = `Usage: bun eval/ab.ts [options]

  --model <id>         Model to hold fixed (default: ${DEFAULT_MODEL})
  --repetitions <n>    Runs per case per mode (default: ${DEFAULT_REPETITIONS})
  --case <id>          Restrict to a case id, repeatable (default: all built-in cases)
  --extension <path>   Extension entry to load (default: ${DEFAULT_EXTENSION})
  --out <path>         JSON output path (default: ${DEFAULT_OUT})
  --help               Show this message`;

export interface Options {
  model: string;
  repetitions: number;
  caseIds: string[];
  out: string;
  extension: string;
}

function optionValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`${flag} needs a value`);
  }
  return value;
}

const APPLIERS: Record<string, (options: Options, value: string) => void> = {
  "--model": (options, value) => {
    options.model = value;
  },
  "--repetitions": (options, value) => {
    options.repetitions = Number(value);
  },
  "--case": (options, value) => {
    options.caseIds.push(value);
  },
  "--out": (options, value) => {
    options.out = value;
  },
  "--extension": (options, value) => {
    options.extension = value;
  },
};

export function parseArgs(argv: readonly string[]): Options | undefined {
  const options: Options = {
    model: DEFAULT_MODEL,
    repetitions: DEFAULT_REPETITIONS,
    caseIds: [],
    out: DEFAULT_OUT,
    extension: DEFAULT_EXTENSION,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index] ?? "";
    if (flag === "--help" || flag === "-h") {
      return undefined;
    }
    const applier = APPLIERS[flag];
    if (!applier) {
      throw new Error(`unknown flag: ${flag}`);
    }
    applier(options, optionValue(argv, index, flag));
    index += 1;
  }
  if (!Number.isInteger(options.repetitions) || options.repetitions < 1) {
    throw new Error("--repetitions must be a positive integer");
  }
  return options;
}

async function runOne(run: PlannedRun, entry: EvalCase, options: Options): Promise<RunRecord> {
  const started = performance.now();
  const child = Bun.spawn(["pi", ...piArgs(run.prompt, options.model, options.extension)], {
    env: envFor(run.mode),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  const code = await child.exited;
  const latencyMs = Math.round(performance.now() - started);
  const answer = stdout.trim();
  const base = { caseId: run.caseId, mode: run.mode, repetition: run.repetition, latencyMs };
  if (code !== 0) {
    process.stderr.write(`[${run.caseId}/${run.mode}#${run.repetition}] exit ${code}\n`);
    process.stderr.write(`${stderr.slice(0, LOG_PREVIEW)}\n`);
    return { ...base, quality: 0, allPassed: false, answerChars: answer.length, failed: ["exit"] };
  }
  const scored = scoreAnswer(answer, entry.checks);
  return {
    ...base,
    quality: scored.score,
    allPassed: scored.passed === scored.total,
    answerChars: answer.length,
    failed: scored.outcomes.filter((outcome) => !outcome.passed).map((outcome) => outcome.id),
  };
}

/** Discarded call so a cold provider path cannot land on whichever mode runs first. */
async function warmup(options: Options): Promise<void> {
  const child = Bun.spawn(["pi", ...piArgs(WARMUP_PROMPT, options.model, options.extension)], {
    env: envFor("off"),
    stdout: "pipe",
    stderr: "pipe",
  });
  await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  await child.exited;
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const options = parseArgs(argv);
  if (!options) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const cases =
    options.caseIds.length === 0
      ? BUILTIN_CASES
      : options.caseIds.map((id) => findCase(id, BUILTIN_CASES));
  const plan = buildPlan(cases, options.repetitions);
  process.stderr.write(`warming up, then running ${plan.length} pi invocations\n`);
  await warmup(options);
  const runs: RunRecord[] = [];
  for (const run of plan) {
    // Sequential by design: parallel invocations would corrupt the latency comparison.
    // oxlint-disable-next-line no-await-in-loop
    runs.push(await runOne(run, findCase(run.caseId, cases), options));
  }
  const report = buildReport(runs, {
    model: options.model,
    repetitions: options.repetitions,
    generatedAt: new Date().toISOString(),
  });
  const markdown = formatMarkdown(report);
  await mkdir(nodePath.dirname(options.out), { recursive: true });
  await writeFile(options.out, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  await writeFile(options.out.replace(/\.json$/u, ".md"), markdown, "utf8");
  process.stdout.write(markdown);
  return 0;
}

if (import.meta.main) {
  process.exitCode = await main();
}
