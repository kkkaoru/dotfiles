// This TypeScript file is executed with Bun.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import {
  CompletionDelivery,
  type CompletionDeliveryContext,
  type CompletionDeliveryHost,
  wakePiOnCompletion,
} from "./delivery.ts";
import { createTmuxLaunch } from "./tmux.ts";

it.each([
  null,
  "invalid",
  {},
  { toolName: "bash" },
  { toolName: "read" },
  { toolName: "read", isError: true },
  { toolName: "read", isError: false },
  { toolName: "read", isError: false, input: null },
  { toolName: "read", isError: false, input: "invalid" },
  { toolName: "read", isError: false, input: {} },
  { toolName: "read", isError: false, input: { path: 1 } },
  { toolName: "read", isError: false, input: { path: "/unrelated/output.log" } },
])("does not acknowledge an overdue job from an unrelated or malformed result: %j", (event) => {
  const delivery = new CompletionDelivery({ sendUserMessage: vi.fn() });
  delivery.setContext({ isIdle: () => false, ui: { notify: vi.fn(), setStatus: vi.fn() } });
  delivery.overdue([createTmuxLaunch({ command: "review", id: 1, namespace: "a".repeat(32) })]);
  delivery.inspectedLog(event);
  expect(delivery.hasPending()).toBe(true);
});

it("requires a successful log read, not a failed read or status-only inspection", () => {
  const delivery = new CompletionDelivery({ sendUserMessage: vi.fn() });
  const launch = createTmuxLaunch({ command: "review", id: 1, namespace: "a".repeat(32) });
  delivery.setContext({ isIdle: () => false, ui: { notify: vi.fn(), setStatus: vi.fn() } });
  delivery.overdue([launch]);
  delivery.inspectedLog({ toolName: "read", isError: true, input: { path: launch.logPath } });
  expect(delivery.hasPending()).toBe(true);
  delivery.inspectedLog({ toolName: "read", isError: false, input: { path: launch.statusPath } });
  expect(delivery.hasPending()).toBe(true);
  delivery.inspectedLog({
    toolName: "read",
    isError: false,
    input: { path: `@${launch.logPath}` },
  });
  expect(delivery.hasPending()).toBe(false);
  delivery.overdue([launch]);
  expect(delivery.hasPending()).toBe(true);
});

it("still wakes an idle agent after a context notice was ignored or its provider call failed", () => {
  const sendUserMessage = vi.fn();
  const delivery = new CompletionDelivery({ sendUserMessage });
  const context: CompletionDeliveryContext = {
    isIdle: () => false,
    ui: { notify: vi.fn(), setStatus: vi.fn() },
  };
  delivery.setContext(context);
  delivery.overdue([createTmuxLaunch({ command: "review", id: 1, namespace: "a".repeat(32) })]);
  expect(delivery.injectOverdue({ messages: [] })?.messages).toHaveLength(1);
  expect(delivery.injectOverdue({ messages: [] })?.messages).toHaveLength(1);
  delivery.agentSettled({ ...context, isIdle: () => true });
  expect(sendUserMessage).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(/^tmux overdue check-in: 1 task/u),
    { deliverAs: "followUp" },
  );
  delivery.agentSettled({ ...context, isIdle: () => true });
  expect(sendUserMessage).toHaveBeenCalledOnce();
  expect(delivery.hasPending()).toBe(true);
  delivery.inspectedLog({
    toolName: "read",
    isError: false,
    input: { path: "/unrelated/output.log" },
  });
  expect(delivery.hasPending()).toBe(true);
  delivery.inspectedLog({
    toolName: "read",
    isError: false,
    input: { path: "/tmp/does-not-exist" },
  });
});

it("clears an overdue notice after an explicit bounded recheck", () => {
  const delivery = new CompletionDelivery({ sendUserMessage: vi.fn() });
  delivery.setContext({
    isIdle: (): boolean => false,
    ui: { notify: vi.fn(), setStatus: vi.fn() },
  });
  const launch = createTmuxLaunch({ command: "watcher", id: 1, namespace: "a".repeat(32) });
  delivery.overdue([launch]);
  expect(delivery.hasPending()).toBe(true);

  delivery.resolved([launch]);

  expect(delivery.hasPending()).toBe(false);
  expect(delivery.injectOverdue({ messages: [] })).toBeUndefined();
});

it("keeps delivered overdue visible to later model requests until log inspection and re-alerts on the next interval", () => {
  vi.useFakeTimers();
  const sendUserMessage = vi.fn();
  const delivery = new CompletionDelivery({ sendUserMessage });
  const launch = createTmuxLaunch({ command: "long job", id: 1, namespace: "a".repeat(32) });
  const context: CompletionDeliveryContext = {
    isIdle: () => true,
    ui: { notify: vi.fn(), setStatus: vi.fn() },
  };
  delivery.setContext(context);
  delivery.overdue([launch]);
  expect(sendUserMessage).toHaveBeenCalledOnce();
  expect(delivery.pendingTaskNames()).toStrictEqual([launch.sessionName]);
  expect(delivery.injectOverdue({ messages: [] })?.messages).toStrictEqual([
    expect.objectContaining({ content: expect.stringMatching(/task: long job/u) }),
  ]);
  delivery.agentSettled(context);
  vi.advanceTimersByTime(5000);
  expect(sendUserMessage).toHaveBeenCalledOnce();
  delivery.overdue([launch]);
  expect(sendUserMessage).toHaveBeenCalledTimes(2);
  delivery.inspectedLog({ toolName: "read", isError: false, input: { path: launch.logPath } });
  expect(delivery.hasPending()).toBe(false);
  delivery.clear();
  vi.useRealTimers();
});

it("rotates the twenty-first job into the next request without dropping earlier notices", () => {
  const delivery = new CompletionDelivery({ sendUserMessage: vi.fn() });
  delivery.setContext({ isIdle: () => false, ui: { notify: vi.fn(), setStatus: vi.fn() } });
  delivery.overdue(
    Array.from({ length: 21 }, (_value, id) =>
      createTmuxLaunch({ command: `review ${id}`, id, namespace: "a".repeat(32) }),
    ),
  );
  expect(delivery.injectOverdue({ messages: [] })?.messages).toStrictEqual([
    expect.objectContaining({ content: expect.not.stringMatching(/task: review 20\n/u) }),
  ]);
  expect(delivery.injectOverdue({ messages: [] })?.messages).toStrictEqual([
    expect.objectContaining({ content: expect.stringMatching(/task: review 20\n/u) }),
  ]);
  expect(delivery.hasPending()).toBe(true);
});

it("preserves original instructions and user requests when projecting overdue evidence", () => {
  const delivery = new CompletionDelivery({ sendUserMessage: vi.fn() });
  delivery.setContext({ isIdle: () => false, ui: { notify: vi.fn(), setStatus: vi.fn() } });
  delivery.overdue([createTmuxLaunch({ command: "review", id: 1, namespace: "a".repeat(32) })]);
  const messages = [
    { role: "system", content: "Project constraints", sections: { goal: "paused" } },
    { role: "user", content: "Answer only in JSON" },
  ];
  const result = delivery.injectOverdue({ messages });
  expect(result?.messages.slice(0, 2)).toStrictEqual(messages);
  expect(result?.messages.at(-1)).toMatchObject({
    role: "user",
    content: expect.stringMatching(
      /Current user instructions, goal state and output requirements take precedence/u,
    ),
  });
  expect(result?.messages.at(-1)).not.toHaveProperty("customType");
  expect(messages).toHaveLength(2);
});

it("attaches overdue evidence inside a trailing toolResult without injecting a synthetic user turn", () => {
  const delivery = new CompletionDelivery({ sendUserMessage: vi.fn() });
  delivery.setContext({ isIdle: () => false, ui: { notify: vi.fn(), setStatus: vi.fn() } });
  delivery.overdue([createTmuxLaunch({ command: "review", id: 1, namespace: "a".repeat(32) })]);
  const toolResult = {
    role: "toolResult",
    toolCallId: "call-1",
    toolName: "bash",
    content: [{ type: "text", text: "exit 0" }],
    isError: false,
  };
  const messages = [{ role: "user", content: "Run check" }, toolResult];
  const result = delivery.injectOverdue({ messages });
  expect(result?.messages).toHaveLength(2);
  expect(result?.messages[1]).toMatchObject({
    role: "toolResult",
    toolCallId: "call-1",
    content: [
      { type: "text", text: "exit 0" },
      { type: "text", text: expect.stringMatching(/tmux overdue check-in: 1 task/u) },
    ],
  });
  expect(toolResult.content).toHaveLength(1);
});

it("reports an error to the agent when a completed job's log hit the cap", () => {
  const directory: string = mkdtempSync(path.join(tmpdir(), "pi-tmux-cap-"));
  writeFileSync(path.join(directory, "log-truncated"), "");
  const sendUserMessage = vi.fn<CompletionDeliveryHost["sendUserMessage"]>();

  wakePiOnCompletion(
    { sendUserMessage },
    {
      completedAt: new Date(2026, 7, 26, 2, 15).toISOString(),
      exitCode: 0,
      launch: {
        command: "tmux command",
        completionChannel: "pi-tmux-test-complete",
        logPath: path.join(directory, "output.log"),
        sessionName: "pi-tmux-test",
        socketName: "pi-tmux-socket",
        statusPath: path.join(directory, "exit-status"),
        submittedAt: new Date(2026, 7, 26, 2, 14).toISOString(),
        taskCommand: "cat pi-tmux-*/output.log",
      },
    },
  );
  rmSync(directory, { recursive: true });

  expect(sendUserMessage).toHaveBeenCalledWith(
    expect.stringMatching(
      /\nERROR: output exceeded the 536870912-byte log cap, so the job was terminated\. A runaway loop, such as a command reading its own output\.log, is the usual cause\.$/u,
    ),
    { deliverAs: "followUp" },
  );
});
