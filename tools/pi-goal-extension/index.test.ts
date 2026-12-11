// Runs with Bun; Pi callbacks, editor, session I/O and model delivery are mocked.
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import goalExtension, { type GoalExtensionHost } from "./index.ts";
import { ActivityProvider } from "./src/activity.ts";
import { createGoal, GOAL_ENTRY, type GoalState } from "./src/state.ts";

interface Harness {
  readonly pi: ReturnType<typeof fakePi>;
  readonly context: ReturnType<typeof fakeContext>;
  call(name: string, event: unknown): Promise<unknown>;
  command(args: string): Promise<unknown>;
  tool(name: string, params: unknown): Promise<unknown>;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

function fakePi() {
  const emitter: EventEmitter = new EventEmitter();
  return {
    events: {
      emit: (channel: string, data: unknown) => {
        emitter.emit(channel, data);
      },
      on: (channel: string, listener: (data: unknown) => void) => {
        emitter.on(channel, listener);
        return () => {
          emitter.off(channel, listener);
        };
      },
    },
    on: vi.fn<(event: string, handler: unknown) => () => void>(() => () => {}),
    registerCommand: vi.fn<GoalExtensionHost["registerCommand"]>(),
    registerTool: vi.fn<(definition: unknown) => void>(),
    sendUserMessage: vi.fn<GoalExtensionHost["sendUserMessage"]>(),
    appendEntry: vi.fn<GoalExtensionHost["appendEntry"]>(),
  } satisfies GoalExtensionHost;
}
function fakeContext() {
  return {
    sessionManager: {
      getSessionId: () => "session",
      getBranch: (): readonly unknown[] => [],
    },
    hasUI: true,
    isIdle: vi.fn(() => true),
    hasPendingMessages: vi.fn(() => false),
    ui: {
      setStatus: vi.fn(),
      notify: vi.fn(),
      editor: vi.fn<() => Promise<string | undefined>>(),
      confirm: vi.fn<() => Promise<boolean>>(),
    },
  };
}
async function invoke(callback: unknown, ...args: unknown[]): Promise<unknown> {
  if (typeof callback !== "function") throw new Error("Missing callback");
  return await callback(...args);
}
function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;
}
function harness(): Harness {
  const pi = fakePi();
  const context = fakeContext();
  goalExtension(pi);
  return {
    pi,
    context,
    call: (name, event) => {
      const calls: readonly (readonly unknown[])[] = pi.on.mock.calls;
      return invoke(
        calls.find((call) => call[0] === name)?.[1],
        event,
        context,
      );
    },
    command: (args) =>
      invoke(pi.registerCommand.mock.calls[0]?.[1].handler, args, context),
    tool: (name, params) =>
      invoke(
        field(
          pi.registerTool.mock.calls.find(
            (call) => field(call[0], "name") === name,
          )?.[0],
          "execute",
        ),
        "call",
        params,
      ),
  };
}

it("registers concise goal/loop authoring guidance without a duplicate skill", () => {
  const h: Harness = harness();
  const definition: unknown = h.pi.registerTool.mock.calls.find(
    (call) => field(call[0], "name") === "start_goal",
  )?.[0];
  expect(field(definition, "promptGuidelines")).toStrictEqual(
    expect.arrayContaining([
      expect.stringMatching(
        /outcomes, verifiable completion criteria, and explicit constraints\/non-goals/u,
      ),
      expect.stringMatching(
        /Preserve the user's prohibitions and approval boundaries/u,
      ),
      expect.stringMatching(
        /goal defines success; a loop wakeup states the next useful observation/u,
      ),
      expect.stringMatching(
        /Use live tmux notifications rather than model polling/u,
      ),
      expect.stringMatching(
        /Give the goal its own timeline tree as soon as it starts/u,
      ),
    ]),
  );
});

it("lets the agent define a grounded goal and replace only stopped ones", async () => {
  const h: Harness = harness();
  await h.call("session_start", {});
  await h.call("agent_start", {});
  expect(
    await h.tool("start_goal", { objective: "Verify the user's build" }),
  ).toMatchObject({
    details: {
      goal: {
        status: "active",
        objective: "Verify the user's build",
        tokenBudget: null,
        turn: 1,
      },
    },
  });
  await expect(
    h.tool("start_goal", { objective: "replacement" }),
  ).rejects.toThrow("Reuse the active goal");
  await h.command("pause");
  expect(
    await h.tool("start_goal", { objective: "continued work" }),
  ).toMatchObject({
    details: {
      goal: {
        status: "active",
        objective: "continued work",
        tokenBudget: null,
      },
    },
  });
  await h.call("session_shutdown", {});
});

it("summarizes restored ownership in tools and prompts without weakening completion checks", async () => {
  const h: Harness = harness();
  const goal: GoalState = {
    ...createGoal({
      id: "legacy",
      sessionId: "session",
      objective: "Verify parity; no unverified switch or NAR 9/25 replay",
      tokenBudget: null,
      now: 0,
    }),
    tasks: Array.from(
      { length: 512 },
      (_, index) => `pi-tmux-session-${index}`,
    ),
  };
  vi.spyOn(h.context.sessionManager, "getBranch").mockReturnValueOnce([
    { type: "custom", customType: GOAL_ENTRY, data: goal },
  ]);
  await h.call("session_start", {});
  const result: unknown = await h.tool("get_goal", {});
  expect(JSON.stringify(field(result, "content"))).not.toMatch(
    /pi-tmux|\\"tasks\\"/u,
  );
  expect(JSON.stringify(field(result, "content"))).toMatch(
    /trackedTaskCount\\":512/u,
  );
  expect(field(field(result, "details"), "goal")).toStrictEqual(goal);
  const prompt: unknown = await h.call("context_with_system", {
    messages: [{ role: "system", content: "base", timestamp: 0 }],
  });
  expect(JSON.stringify(field(prompt, "messages"))).not.toMatch(
    /pi-tmux|"tasks"/u,
  );
  expect(JSON.stringify(field(prompt, "messages"))).toMatch(
    /no unverified switch or NAR 9\/25 replay/u,
  );
  const activity: ActivityProvider = new ActivityProvider(h.pi.events, () => ({
    source: "tmux",
    ownsContinuation: false,
    pendingDelivery: true,
    pendingTasks: [],
    tasks: ["pi-tmux-session-511"],
  }));
  activity.start("session");
  await expect(
    h.tool("update_goal", { status: "complete", reason: "Verified" }),
  ).rejects.toThrow("1 owned tmux task(s) still running");
  activity.stop();
  await expect(
    h.tool("update_goal", { status: "complete", reason: "Verified" }),
  ).rejects.toThrow("Owned task monitoring is unavailable");
  await h.call("session_shutdown", {});
});

it("replaces an unfinished goal without any approval prompt", async () => {
  const h: Harness = harness();
  await h.call("session_start", {});
  await h.command("old task");
  await h.command("pause");
  await h.command("--tokens 100 new task");
  expect(h.context.ui.confirm).not.toHaveBeenCalled();
  expect(await h.tool("get_goal", {})).toMatchObject({
    details: {
      goal: {
        objective: "new task",
        status: "active",
        tokenBudget: 100,
        tokensUsed: 0,
      },
    },
  });
  await h.call("session_shutdown", {});
});

it("replaces an unfinished goal without UI or an approval prompt", async () => {
  const h: Harness = harness();
  await h.call("session_start", {});
  await h.command("old task");
  h.context.hasUI = false;
  await h.command("new task");
  expect(h.context.ui.confirm).not.toHaveBeenCalled();
  expect(await h.tool("get_goal", {})).toMatchObject({
    details: {
      goal: {
        objective: "new task",
        status: "active",
        tokenBudget: null,
        tokensUsed: 0,
      },
    },
  });
  await h.call("session_shutdown", {});
});

it("keeps a completed goal replaceable and leaves the old goal in history", async () => {
  const h: Harness = harness();
  await h.call("session_start", {});
  await h.command("old task");
  await h.tool("update_goal", {
    status: "complete",
    reason: "Verified artifacts",
  });
  const writes: number = h.pi.appendEntry.mock.calls.length;
  await h.command("new task");
  expect(h.pi.appendEntry).toHaveBeenCalledTimes(writes + 1);
  expect(await h.tool("get_goal", {})).toMatchObject({
    details: { goal: { objective: "new task", status: "active" } },
  });
  await h.call("session_shutdown", {});
});

it("supersedes only a blocked goal with a new agent-defined objective", async () => {
  const h: Harness = harness();
  await h.call("session_start", {});
  await h.command("stalled task");
  await h.call("agent_start", {});
  await h.call("agent_end", {
    messages: [{ role: "assistant", stopReason: "stop" }],
  });
  await h.call("agent_settled", {});
  await h.call("agent_start", {});
  await h.call("agent_end", {
    messages: [{ role: "assistant", stopReason: "stop" }],
  });
  await h.call("agent_settled", {});
  await h.call("agent_start", {});
  await h.call("agent_end", {
    messages: [{ role: "assistant", stopReason: "stop" }],
  });
  expect(await h.tool("get_goal", {})).toMatchObject({
    details: { goal: { status: "blocked", objective: "stalled task" } },
  });
  await h.call("agent_start", {});
  expect(
    await h.tool("start_goal", { objective: "Pursue the corrected delivery" }),
  ).toMatchObject({
    details: {
      goal: {
        status: "active",
        objective: "Pursue the corrected delivery",
        tokensUsed: 0,
        turn: 1,
        blocker: null,
      },
    },
  });
  await h.call("session_shutdown", {});
});

it("supersedes a budget-limited goal with fresh accounting", async () => {
  const h: Harness = harness();
  await h.call("session_start", {});
  await h.command("--tokens 5 stalled task");
  await h.call("agent_start", {});
  await h.call("message_end", { message: { usage: { totalTokens: 10 } } });
  await h.call("agent_end", {
    messages: [{ role: "assistant", stopReason: "stop" }],
  });
  await h.call("agent_settled", {});
  expect(await h.tool("get_goal", {})).toMatchObject({
    details: { goal: { status: "budget_limited" } },
  });
  expect(
    await h.tool("start_goal", { objective: "replacement" }),
  ).toMatchObject({
    details: {
      goal: {
        status: "active",
        objective: "replacement",
        tokenBudget: null,
        tokensUsed: 0,
      },
    },
  });
  await h.call("session_shutdown", {});
});

it("registers explicit goal commands and tools without creating a goal", async () => {
  const h: Harness = harness();
  await h.command("task");
  expect(h.context.ui.notify).toHaveBeenCalledWith(
    "Goal session is not initialized.",
    "error",
  );
  await h.call("session_start", {});
  await h.command("status");
  h.pi.appendEntry.mockImplementationOnce(() => {
    throw "storage unavailable";
  });
  await h.command("task");
  expect(h.context.ui.notify).toHaveBeenLastCalledWith(
    "Goal command failed.",
    "error",
  );
  expect(await h.tool("get_goal", {})).toMatchObject({
    details: { goal: null },
  });
  expect(
    await h.call("context_with_system", {
      messages: [{ role: "system", content: "base", timestamp: 0 }],
    }),
  ).toBeUndefined();
  await h.call("input", { source: "extension", text: "ordinary notification" });
  await h.call("session_shutdown", {});
  await h.call("agent_settled", {});
  await h.call("agent_start", {});
  await h.call("message_end", { message: {} });
  await h.call("tool_execution_end", { toolName: "read" });
  await h.call("agent_end", { messages: [] });
  await h.call("context_with_system", {
    messages: [{ role: "system", content: "base", timestamp: 0 }],
  });
  await h.call("input", { source: "user", text: "ordinary input" });
  expect(
    await h.call("input", {
      source: "extension",
      text: "[pi-goal-continuation:stale]",
    }),
  ).toStrictEqual({ action: "handled" });
});
it("creates, injects goal guidance, accepts only current tickets and audits completion", async () => {
  const h: Harness = harness();
  await h.call("session_start", {});
  await h.command("task");
  await vi.advanceTimersByTimeAsync(5000);
  const text: unknown = h.pi.sendUserMessage.mock.calls[0]?.[0];
  expect(await h.call("input", { source: "extension", text })).toStrictEqual({
    action: "continue",
  });
  expect(
    await h.call("context_with_system", {
      messages: [{ role: "system", content: "base", timestamp: 0 }],
    }),
  ).toMatchObject({
    messages: [
      { role: "system", content: "base", timestamp: 0 },
      {
        role: "user",
        content: expect.stringMatching(/The following JSON/),
        timestamp: expect.any(Number),
      },
    ],
  });
  await h.call("agent_start", {});
  await h.call("tool_execution_end", { toolName: "read" });
  await h.call("message_end", { message: { usage: { totalTokens: 10 } } });
  await h.call("agent_end", {
    messages: [{ role: "assistant", stopReason: "stop" }],
  });
  await h.call("agent_settled", {});
  expect(await h.tool("get_goal", {})).toMatchObject({
    details: { goal: { tokensUsed: 10 } },
  });
  await h.tool("update_goal", {
    status: "complete",
    reason: "Verified artifacts",
  });
  expect(await h.tool("get_goal", {})).toMatchObject({
    details: { goal: { status: "complete" } },
  });
  await h.call("session_shutdown", {});
});
it("user controls stop scheduling, change budgets and clear goals", async () => {
  const h: Harness = harness();
  await h.call("session_start", {});
  await h.command("task");
  await h.command("pause");
  await h.command("budget 100");
  await h.command("edit revised");
  await h.command("resume");
  await h.tool("goal_wait", { delaySeconds: 60, reason: "External check" });
  expect(await h.tool("get_goal", {})).toMatchObject({
    details: { goal: { objective: "revised", tokenBudget: 100 } },
  });
  await h.call("input", { source: "user", text: "other work" });
  await h.command("clear");
  expect(await h.tool("get_goal", {})).toMatchObject({
    details: { goal: null },
  });
  await h.command("--bad");
  expect(h.context.ui.notify).toHaveBeenLastCalledWith(
    expect.stringMatching(/\/goal \[/),
    "error",
  );
});
it("editor preserves cancellation and detects concurrent session changes", async () => {
  const h: Harness = harness();
  await h.call("session_start", {});
  await h.command("task");
  h.context.ui.editor.mockResolvedValueOnce(undefined);
  await h.command("edit");
  expect(await h.tool("get_goal", {})).toMatchObject({
    details: { goal: { objective: "task", status: "paused" } },
  });
  h.context.ui.editor.mockResolvedValueOnce("edited");
  await h.command("edit");
  expect(await h.tool("get_goal", {})).toMatchObject({
    details: { goal: { objective: "edited" } },
  });
  h.context.ui.editor.mockImplementationOnce(async () => {
    await h.call("session_tree", {});
    return "stale";
  });
  await h.command("edit");
  expect(h.context.ui.notify).toHaveBeenLastCalledWith(
    "Goal changed while the editor was open; retry editing.",
    "error",
  );
});
it("compaction, blocking UI and pending user input prevent competing delivery", async () => {
  const h: Harness = harness();
  await h.call("session_start", {});
  await h.command("task");
  await h.call("session_before_compact", {});
  await vi.advanceTimersByTimeAsync(5000);
  expect(h.pi.sendUserMessage).not.toHaveBeenCalled();
  await h.call("session_compact", {
    compactionEntry: { usage: { totalTokens: 5 } },
  });
  await h.call("ui_prompt_start", {});
  await vi.advanceTimersByTimeAsync(5000);
  expect(h.pi.sendUserMessage).not.toHaveBeenCalled();
  await h.call("ui_prompt_end", {});
  h.context.hasPendingMessages.mockReturnValue(true);
  await vi.advanceTimersByTimeAsync(5000);
  expect(h.pi.sendUserMessage).not.toHaveBeenCalled();
  h.context.hasPendingMessages.mockReturnValue(false);
  await h.call("session_compact_failed", {});
  await vi.advanceTimersByTimeAsync(5000);
  expect(h.pi.sendUserMessage).not.toHaveBeenCalled();
  expect(await h.tool("get_goal", {})).toMatchObject({
    details: { goal: { tokensUsed: 5, status: "paused" } },
  });
  await h.call("session_shutdown", {});
});

it("refreshes goal state between tool rounds without freezing prompts or changing user messages", async () => {
  const h: Harness = harness();
  await h.call("session_start", {});
  await h.command("Finish the authorized task");
  const messages = [
    {
      role: "system",
      content: "Project rules",
      sections: { project: "Preserve constraints" },
      toolsAdded: [{ name: "read" }],
      timestamp: 0,
    },
    { role: "user", content: "Only JSON output", timestamp: 1 },
  ];
  const active: unknown = await h.call("context_with_system", { messages });
  expect(JSON.stringify(active)).toMatch(/active/u);
  await h.command("pause");
  const paused: unknown = await h.call("context_with_system", { messages });
  expect(field(paused, "messages")).toMatchObject([
    messages[0],
    messages[1],
    { role: "user", content: expect.stringMatching(/"status":"paused"/u) },
  ]);
  await h.command("clear");
  expect(await h.call("context_with_system", { messages })).toBeUndefined();
  expect(
    h.pi.on.mock.calls.some(([name]) => name === "before_agent_start"),
  ).toBe(false);
  expect(messages).toHaveLength(2);
});

it("attaches goal guidance inside a trailing toolResult without injecting a synthetic user turn", async () => {
  const h: Harness = harness();
  await h.call("session_start", {});
  await h.command("Finish the audit");
  const originalToolResult = {
    role: "toolResult",
    toolCallId: "call-1",
    toolName: "bash",
    content: [{ type: "text", text: "ok" }],
    isError: false,
    timestamp: 2,
  };
  const messages = [
    { role: "user", content: "Run check", timestamp: 1 },
    originalToolResult,
  ];
  const projected: unknown = await h.call("context_with_system", { messages });
  const projectedMessages = field(projected, "messages");
  expect(projectedMessages).toHaveLength(2);
  expect(projectedMessages).toMatchObject([
    messages[0],
    {
      role: "toolResult",
      toolCallId: "call-1",
      content: [
        { type: "text", text: "ok" },
        {
          type: "text",
          text: expect.stringMatching(/Finish the audit/u),
        },
      ],
    },
  ]);
  expect(originalToolResult.content).toHaveLength(1);
  await h.call("session_shutdown", {});
});
