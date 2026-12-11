// This TypeScript file is executed with Bun.
import type {
  ExtensionAPI,
  ExtensionToolContext,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";
import extensionDefault, { registerSubagentExtension } from "./index.ts";
import type { SubagentRunner, SubagentRunResult } from "./src/runner.ts";

interface CapturedApi {
  readonly api: ExtensionAPI;
  readonly tools: Map<string, ToolDefinition>;
}

function createHarness(): CapturedApi {
  const tools = new Map<string, ToolDefinition>();
  const api = {
    registerTool(def: ToolDefinition) {
      tools.set(def.name, def);
    },
  } as unknown as ExtensionAPI;
  return { api, tools };
}

function getTool(harness: CapturedApi, name: string): ToolDefinition {
  const tool = harness.tools.get(name);
  if (tool === undefined) {
    throw new Error(`Missing tool ${name}`);
  }
  return tool;
}

function textOf(result: { content: { type: string; text?: string }[] }): string {
  return result.content[0]?.text ?? "";
}

it("registers deferred subagent (parallel) and ralph tools and formats subagent results", async () => {
  const harness = createHarness();
  const responses: SubagentRunResult[] = [
    {
      output: "analysis ok",
      stderr: "minor warn",
      exitCode: 0,
      timedOut: false,
      aborted: false,
      truncated: false,
      cwd: "/repo",
    },
    {
      output: "",
      stderr: "",
      exitCode: null,
      timedOut: true,
      aborted: true,
      truncated: true,
      cwd: "/repo",
    },
  ];
  let idx = 0;
  const runner: SubagentRunner = {
    run() {
      const next = responses[idx];
      idx += 1;
      if (next === undefined) {
        throw new Error("No mock response remaining");
      }
      return Promise.resolve(next);
    },
  };
  registerSubagentExtension(harness.api, runner);

  const sub = getTool(harness, "subagent");
  const ralph = getTool(harness, "ralph");
  expect(sub.exposure).toBe("deferred");
  expect(sub.executionMode).toBe("parallel");
  expect(ralph.exposure).toBe("deferred");

  const ctx = { cwd: "/repo" } as unknown as ExtensionToolContext;
  const first = await sub.execute("c1", { prompt: "check" }, undefined, undefined, ctx);
  expect(textOf(first)).toContain("analysis ok");
  expect(textOf(first)).toContain("minor warn");

  const second = await sub.execute("c2", { prompt: "check" }, undefined, undefined, ctx);
  expect(textOf(second)).toContain("aborted, timed_out, truncated");
});

it("runs ralph tool with live updates and formats blocked and round-failed outcomes", async () => {
  const harness = createHarness();
  const outputs = [
    JSON.stringify({
      status: "continue",
      summary: "round 1 done",
      evidence: ["e1"],
      nextSteps: ["n1"],
      blocker: "",
    }),
    "invalid",
    JSON.stringify({
      status: "blocked",
      summary: "stuck",
      evidence: [],
      nextSteps: [],
      blocker: "need approval",
    }),
    "invalid-first",
  ];
  let idx = 0;
  const runner: SubagentRunner = {
    run() {
      const output = outputs[idx] ?? "";
      idx += 1;
      return Promise.resolve({
        output,
        stderr: "",
        exitCode: 0,
        timedOut: false,
        aborted: false,
        truncated: false,
        cwd: "/repo",
      });
    },
  };
  registerSubagentExtension(harness.api, runner);
  const ralph = getTool(harness, "ralph");
  const ctx = { cwd: "/repo" } as unknown as ExtensionToolContext;

  const updates: string[] = [];
  const failedWithLast = await ralph.execute(
    "r1",
    { objective: "do work", maxRounds: 3 },
    undefined,
    (update) => updates.push(textOf(update)),
    ctx,
  );
  expect(textOf(failedWithLast)).toContain("round-failed");
  expect(textOf(failedWithLast)).toContain("Last valid handoff");
  expect(updates.length).toBeGreaterThanOrEqual(2);

  const blocked = await ralph.execute("r2", { objective: "do work" }, undefined, undefined, ctx);
  expect(textOf(blocked)).toContain("status=blocked");
  expect(textOf(blocked)).toContain("Blocker: need approval");

  const failedFirst = await ralph.execute(
    "r3",
    { objective: "do work" },
    undefined,
    undefined,
    ctx,
  );
  expect(textOf(failedFirst)).toContain("round-failed");

  const defaultHarness = createHarness();
  extensionDefault(defaultHarness.api);
  expect(defaultHarness.tools.size).toBe(2);
});
