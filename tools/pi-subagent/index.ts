// This TypeScript file is executed with Bun.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { runRalphLoop, type RalphRoundReport, type RalphRunResult } from "./src/ralph.ts";
import { createPiCliRunner, type SubagentRunner, type SubagentRunResult } from "./src/runner.ts";

const SUBAGENT_PARAMS = Type.Object({
  prompt: Type.String({
    description: "Self-contained task prompt for the isolated child Pi agent.",
  }),
  readOnly: Type.Optional(
    Type.Boolean({
      description: "Restrict the child to read-only tools (read, grep, find, ls). Default false.",
    }),
  ),
  cwd: Type.Optional(
    Type.String({
      description: "Working directory (relative to workspace or absolute, e.g. a worktree path).",
    }),
  ),
  model: Type.Optional(
    Type.String({ description: "Optional model pattern or provider/id override for the child." }),
  ),
  thinking: Type.Optional(
    Type.String({
      description: "Optional thinking level (off, minimal, low, medium, high, xhigh, max).",
    }),
  ),
  systemPrompt: Type.Optional(
    Type.String({
      description: "Optional extra system prompt instructions appended to the child.",
    }),
  ),
  timeoutMs: Type.Optional(
    Type.Number({ description: "Timeout in ms (default 300000, max 1800000)." }),
  ),
});

const RALPH_PARAMS = Type.Object({
  objective: Type.String({
    description: "Immutable end-to-end objective carried across fresh-agent rounds.",
  }),
  maxRounds: Type.Optional(
    Type.Number({ description: "Maximum fresh-agent rounds (default 20, max 256)." }),
  ),
  cwd: Type.Optional(
    Type.String({ description: "Working directory (relative to workspace or absolute)." }),
  ),
  model: Type.Optional(
    Type.String({ description: "Optional model override for each Ralph worker." }),
  ),
  thinking: Type.Optional(
    Type.String({ description: "Optional thinking level for each Ralph worker." }),
  ),
  timeoutMs: Type.Optional(
    Type.Number({ description: "Per-round timeout in ms (default 300000, max 1800000)." }),
  ),
});

function formatSubagentResult(result: SubagentRunResult): string {
  const flags: string[] = [];
  if (result.aborted) {
    flags.push("aborted");
  }
  if (result.timedOut) {
    flags.push("timed_out");
  }
  if (result.truncated) {
    flags.push("truncated");
  }
  const flagSuffix = flags.length === 0 ? "" : ` [${flags.join(", ")}]`;
  const header = `Subagent finished (exit=${result.exitCode ?? "unknown"}${flagSuffix}) in ${result.cwd}`;
  const sections = [header];
  if (result.output.length > 0) {
    sections.push(result.output);
  }
  if (result.stderr.length > 0) {
    sections.push(`stderr:\n${result.stderr}`);
  }
  return sections.join("\n\n");
}

function formatReportLines(report: RalphRoundReport): string {
  const lines = [`Summary: ${report.summary}`];
  if (report.evidence.length > 0) {
    lines.push(`Evidence:\n${report.evidence.map((item) => `- ${item}`).join("\n")}`);
  }
  if (report.nextSteps.length > 0) {
    lines.push(`Next steps:\n${report.nextSteps.map((item) => `- ${item}`).join("\n")}`);
  }
  if (report.blocker.length > 0) {
    lines.push(`Blocker: ${report.blocker}`);
  }
  return lines.join("\n");
}

function formatRalphResult(result: RalphRunResult): string {
  if (result.status === "round-failed") {
    const header = `Ralph stopped with round-failed after ${result.roundsStarted} round(s): ${result.error}`;
    return result.lastReport === undefined
      ? header
      : `${header}\n\nLast valid handoff:\n${formatReportLines(result.lastReport)}`;
  }
  return `Ralph finished with status=${result.status} after ${result.roundsStarted} round(s).\n\n${formatReportLines(result.report)}`;
}

function registerSubagentTool(pi: ExtensionAPI, runner: SubagentRunner): void {
  pi.registerTool({
    name: "subagent",
    label: "Subagent",
    description:
      "Delegate a bounded task to a fresh ephemeral child Pi agent (no shared conversation history). Supports parallel execution and optional readOnly mode.",
    exposure: "deferred",
    executionMode: "parallel",
    parameters: SUBAGENT_PARAMS,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const result = await runner.run({
        prompt: params.prompt,
        baseCwd: ctx.cwd,
        cwd: params.cwd,
        readOnly: params.readOnly,
        model: params.model,
        thinking: params.thinking,
        systemPrompt: params.systemPrompt,
        timeoutMs: params.timeoutMs,
        signal,
      });
      return { content: [{ type: "text", text: formatSubagentResult(result) }], details: result };
    },
  });
}

function registerRalphTool(pi: ExtensionAPI, runner: SubagentRunner): void {
  pi.registerTool({
    name: "ralph",
    label: "Ralph Loop",
    description:
      "Run a foreground fresh-agent Ralph loop toward one immutable objective. Each round runs a brand-new child Pi agent receiving only the objective and the prior bounded JSON handoff.",
    exposure: "deferred",
    parameters: RALPH_PARAMS,
    async execute(_toolCallId, params, signal, onUpdate, ctx) {
      const result = await runRalphLoop({
        objective: params.objective,
        baseCwd: ctx.cwd,
        cwd: params.cwd,
        maxRounds: params.maxRounds,
        model: params.model,
        thinking: params.thinking,
        timeoutMs: params.timeoutMs,
        signal,
        runner,
        onRound(round, maxRounds, report) {
          const text =
            report === undefined
              ? `Ralph round ${round}/${maxRounds} starting...`
              : `Ralph round ${round}/${maxRounds}: ${report.status} — ${report.summary}`;
          onUpdate?.({ content: [{ type: "text", text }], details: { round, maxRounds, report } });
        },
      });
      return { content: [{ type: "text", text: formatRalphResult(result) }], details: result };
    },
  });
}

export function registerSubagentExtension(
  pi: ExtensionAPI,
  runner: SubagentRunner = createPiCliRunner(),
): void {
  registerSubagentTool(pi, runner);
  registerRalphTool(pi, runner);
}

export default function (pi: ExtensionAPI): void {
  registerSubagentExtension(pi);
}
