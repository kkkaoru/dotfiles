// This TypeScript file is executed with Bun.
import type {
  BeforeAgentStartEventResult,
  ToolCallEvent,
  ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import planMode, { registerPlanMode, type PlanModeHost } from "./index.ts";
import { EXIT_PLAN_TOOL_NAME, PLAN_ENTRY_TYPE } from "./src/state.ts";

interface MockPlanHarness {
  readonly host: PlanModeHost;
  readonly activeTools: string[];
  readonly entries: unknown[];
  readonly statuses: Array<string | undefined>;
  readonly notices: string[];
  readonly sentPrompts: string[];
  readonly runCommand: (args: string) => Promise<void>;
  readonly runExitTool: (
    plan: string,
    options?: {
      readonly hasUI?: boolean;
      readonly selectChoice?: string | undefined;
      readonly feedback?: string | undefined;
    },
  ) => Promise<{ readonly content: readonly { readonly text: string }[] }>;
  readonly fireBeforeStart: () => BeforeAgentStartEventResult | undefined;
  readonly fireToolCall: (event: ToolCallEvent) => ToolCallEventResult | undefined;
  readonly fireBranchEvent: (name: "session_start" | "session_tree", branch: unknown[]) => void;
  readonly fireShutdown: () => void;
}

function createHarness(): MockPlanHarness {
  const activeTools = ["read", "edit", "write", "bash"];
  const entries: unknown[] = [];
  const statuses: Array<string | undefined> = [];
  const notices: string[] = [];
  const sentPrompts: string[] = [];
  const handlers = new Map<string, (...args: readonly unknown[]) => unknown>();
  let commandHandler: ((args: string, ctx: unknown) => Promise<void>) | undefined;
  let exitToolExecute:
    | ((
        id: string,
        params: { readonly plan: string },
        signal: undefined,
        onUpdate: undefined,
        ctx: unknown,
      ) => Promise<{ readonly content: readonly { readonly text: string }[] }>)
    | undefined;

  const ui = {
    notify: (message: string) => notices.push(message),
    setStatus: (_key: string, value: string | undefined) => statuses.push(value),
  };

  const host = {
    appendEntry: (customType: string, data: unknown) => {
      entries.push({ type: "custom", customType, data });
    },
    getActiveTools: () => [...activeTools],
    setActiveTools: (tools: string[]) => {
      activeTools.splice(0, activeTools.length, ...tools);
    },
    sendUserMessage: (prompt: string) => {
      sentPrompts.push(prompt);
    },
    registerCommand: (_name: string, options: { readonly handler: typeof commandHandler }) => {
      commandHandler = options.handler;
    },
    registerTool: (tool: { readonly execute: typeof exitToolExecute }) => {
      exitToolExecute = tool.execute;
    },
    on: (name: string, handler: (...args: readonly unknown[]) => unknown) => {
      handlers.set(name, handler);
      return () => {};
    },
  } as unknown as PlanModeHost;

  registerPlanMode(host);

  return {
    host,
    activeTools,
    entries,
    statuses,
    notices,
    sentPrompts,
    runCommand: async (args) => {
      await commandHandler?.(args, { ui });
    },
    runExitTool: async (plan, options = {}) => {
      const ctx = {
        hasUI: options.hasUI ?? true,
        ui: {
          ...ui,
          select: vi.fn(async () => options.selectChoice),
          input: vi.fn(async () => options.feedback),
        },
      };
      const result = await exitToolExecute?.("call-1", { plan }, undefined, undefined, ctx);
      if (result === undefined) {
        throw new Error("exit_plan_mode was not registered");
      }
      return result;
    },
    fireBeforeStart: () =>
      handlers.get("before_agent_start")?.({}) as BeforeAgentStartEventResult | undefined,
    fireToolCall: (event) => handlers.get("tool_call")?.(event) as ToolCallEventResult | undefined,
    fireBranchEvent: (name, branch) => {
      handlers.get(name)?.({}, { sessionManager: { getBranch: () => branch }, ui });
    },
    fireShutdown: () => {
      handlers.get("session_shutdown")?.();
    },
  };
}

it("discloses exit_plan_mode progressively, gates mutating tools, and exits on approval", async () => {
  const harness = createHarness();
  expect(harness.activeTools).not.toContain(EXIT_PLAN_TOOL_NAME);
  expect(harness.fireBeforeStart()).toBeUndefined();

  const inactiveResult = await harness.runExitTool("# Plan");
  expect(inactiveResult.content[0]?.text).toContain("not currently active");

  // Enter plan mode with an inline prompt.
  await harness.runCommand("Refactor auth module");
  expect(harness.activeTools).toContain(EXIT_PLAN_TOOL_NAME);
  expect(harness.activeTools).toContain("edit");
  expect(harness.sentPrompts).toStrictEqual(["Refactor auth module"]);
  expect(harness.statuses.at(-1)).toBe("plan");

  // Transition notice fires once, then stays silent for KV cache stability.
  expect(harness.fireBeforeStart()?.message?.content).toContain("Plan mode is ACTIVE");
  expect(harness.fireBeforeStart()).toBeUndefined();

  // Mutating tools are blocked; read tools pass.
  expect(
    harness.fireToolCall({
      type: "tool_call",
      toolCallId: "e1",
      toolName: "edit",
      input: { path: "a.ts" },
    } as unknown as ToolCallEvent)?.block,
  ).toBe(true);
  expect(
    harness.fireToolCall({
      type: "tool_call",
      toolCallId: "r1",
      toolName: "read",
      input: { path: "a.ts" },
    } as unknown as ToolCallEvent),
  ).toBeUndefined();

  // Invalid plan throws cleanly.
  await expect(harness.runExitTool("missing heading")).rejects.toThrow(/Markdown heading/u);

  // Approval exits plan mode and keeps exit_plan_mode disclosed for cache stability.
  const approved = await harness.runExitTool("# Auth Refactor Plan\n\n1. Step one.", {
    selectChoice: "Approve plan and start implementing",
  });
  expect(approved.content[0]?.text).toContain("Plan approved by user");
  expect(harness.statuses.at(-1)).toBeUndefined();
  expect(harness.activeTools).toContain(EXIT_PLAN_TOOL_NAME);
  expect(harness.fireBeforeStart()?.message?.content).toContain("Plan mode is now INACTIVE");
});

it("handles feedback, cancellation, non-interactive approval, /plan status/off, and branch restore", async () => {
  const harness = createHarness();
  await harness.runCommand("on");

  const revised = await harness.runExitTool("# Plan", {
    selectChoice: "Keep planning (give feedback)",
    feedback: "Add migration step",
  });
  expect(revised.content[0]?.text).toContain("Add migration step");

  const emptyFeedback = await harness.runExitTool("# Plan", {
    selectChoice: "Keep planning (give feedback)",
    feedback: undefined,
  });
  expect(emptyFeedback.content[0]?.text).toContain("keeping plan mode active");

  const cancelled = await harness.runExitTool("# Plan", {
    selectChoice: undefined,
  });
  expect(cancelled.content[0]?.text).toContain("dismissed plan review");

  const headless = await harness.runExitTool("# Plan", { hasUI: false });
  expect(headless.content[0]?.text).toContain("non-interactive mode");
});

it("handles /plan status/off, branch restoration, and default export wiring", async () => {
  const harness = createHarness();
  await harness.runCommand("status");
  expect(harness.notices.at(-1)).toContain("inactive");

  await harness.runCommand("on");
  await harness.runCommand("status");
  expect(harness.notices.at(-1)).toContain("active");
  await harness.runCommand("off");
  expect(harness.statuses.at(-1)).toBeUndefined();

  harness.fireBranchEvent("session_start", []);
  expect(harness.statuses.at(-1)).toBeUndefined();
  await harness.runCommand("off");
  harness.fireBranchEvent("session_tree", [
    { type: "custom", customType: PLAN_ENTRY_TYPE, data: { active: true, entered: true } },
  ]);
  expect(harness.statuses.at(-1)).toBe("plan");
  harness.fireShutdown();

  const regEvents: string[] = [];
  planMode({
    appendEntry: vi.fn(),
    getActiveTools: () => [],
    setActiveTools: vi.fn(),
    sendUserMessage: vi.fn(),
    registerCommand: vi.fn(),
    registerTool: vi.fn(),
    on: (name: string) => {
      regEvents.push(name);
      return () => {};
    },
  } as unknown as Parameters<typeof planMode>[0]);
  expect(regEvents).toStrictEqual([
    "session_start",
    "session_tree",
    "session_shutdown",
    "before_agent_start",
    "tool_call",
  ]);
});
