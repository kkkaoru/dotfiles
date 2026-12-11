// This TypeScript file is executed with Bun.
import { expect, it, vi } from "vitest";
import workspaceChanges, { registerWorkspaceChanges, type WorkspaceChangesHost } from "./index.ts";

function makeToolResult(toolName: string, input: Record<string, unknown>): Record<string, unknown> {
  return {
    type: "tool_result",
    toolCallId: `id-${toolName}`,
    toolName,
    input,
    content: [],
    isError: false,
    details: undefined,
  };
}

function createHarness() {
  const handlers = new Map<string, (...args: readonly unknown[]) => unknown>();
  const commands = new Map<string, (args: string, ctx: unknown) => Promise<void>>();
  const statuses: Array<string | undefined> = [];
  const notices: string[] = [];
  const ui = {
    setStatus: (_key: string, value: string | undefined) => statuses.push(value),
    notify: (msg: string) => notices.push(msg),
  };
  const host = {
    on: (name: string, handler: (...args: readonly unknown[]) => unknown) => {
      handlers.set(name, handler);
      return () => {};
    },
    registerCommand: (
      name: string,
      options: { readonly handler: (args: string, ctx: unknown) => Promise<void> },
    ) => {
      commands.set(name, options.handler);
    },
  } as unknown as WorkspaceChangesHost;

  registerWorkspaceChanges(host, { runner: { run: () => undefined } });
  return {
    statuses,
    notices,
    fire: (name: string, ...args: readonly unknown[]) => handlers.get(name)?.(...args),
    runCmd: async (name: string, args = "") =>
      commands.get(name)?.(args, { cwd: "/tmp/nongit", ui }),
    ui,
  };
}

it("tracks per-turn changes, updates footer badge, and serves /changes and /diff", async () => {
  const harness = createHarness();
  harness.fire("session_start", {}, { ui: harness.ui });
  harness.fire("agent_start", {}, { cwd: "/tmp/nongit" });
  harness.fire("tool_result", makeToolResult("write", { path: "hello.ts" }));
  harness.fire("tool_result", makeToolResult("write", { path: "  " }));
  harness.fire(
    "tool_result",
    makeToolResult("str_replace_editor", { command: "view", path: "ignored.ts" }),
  );
  harness.fire("tool_result", makeToolResult("read", { path: "ignored2.ts" }));
  harness.fire("agent_end", {}, { cwd: "/tmp/nongit", ui: harness.ui });

  expect(harness.statuses.at(-1)).toBe("Δ ~1");
  await harness.runCmd("changes");
  expect(harness.notices.at(-1)).toContain("M hello.ts");
  await harness.runCmd("diff");
  expect(harness.notices.at(-1)).toContain("Not in a git repository");

  harness.fire("session_tree", {}, { ui: harness.ui });
  harness.fire("session_shutdown");
  expect(harness.statuses.at(-1)).toBeUndefined();
});

it("wires the default export cleanly", () => {
  const on = vi.fn(() => () => {});
  const registerCommand = vi.fn();
  workspaceChanges({ on, registerCommand } as unknown as Parameters<typeof workspaceChanges>[0]);
  expect(registerCommand).toHaveBeenCalledTimes(2);
});
