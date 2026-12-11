// This TypeScript file is executed with Bun.
import type {
  ExtensionAPI,
  ExtensionToolContext,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";
import extensionDefault, { registerTerminalExtension } from "./index.ts";
import { createTerminalManager } from "./src/manager.ts";
import type { TerminalBackend } from "./src/tmux-backend.ts";

interface CapturedApi {
  readonly api: ExtensionAPI;
  readonly tools: Map<string, ToolDefinition>;
  readonly handlers: Map<string, ((event: unknown, ctx: unknown) => unknown)[]>;
}

function createHarness(): CapturedApi {
  const tools = new Map<string, ToolDefinition>();
  const handlers = new Map<string, ((event: unknown, ctx: unknown) => unknown)[]>();
  const api = {
    registerTool(def: ToolDefinition) {
      tools.set(def.name, def);
    },
    on(event: string, fn: (event: unknown, ctx: unknown) => unknown) {
      const list = handlers.get(event) ?? [];
      list.push(fn);
      handlers.set(event, list);
    },
  } as unknown as ExtensionAPI;
  return { api, tools, handlers };
}

function createMemoryBackend(): TerminalBackend {
  const outputs = new Map<string, string>();
  return {
    spawn(options) {
      outputs.set(options.sessionName, "ready\n");
      return { alive: true, dead: false, exitCode: null, pid: 77 };
    },
    send(name, text, submit) {
      outputs.set(name, `${outputs.get(name) ?? ""}${text}${submit ? "\n" : ""}`);
    },
    capture(name) {
      return outputs.get(name) ?? "";
    },
    inspect(name) {
      return outputs.has(name)
        ? { alive: true, dead: false, exitCode: null, pid: 77 }
        : { alive: false, dead: true, exitCode: 0, pid: null };
    },
    signal() {
      return { targetPid: 77 };
    },
    kill(name) {
      return outputs.delete(name);
    },
  };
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

function setupHarness(): { harness: CapturedApi; ctx: ExtensionToolContext } {
  const harness = createHarness();
  let clock = 0;
  const manager = createTerminalManager({
    backend: createMemoryBackend(),
    now: () => clock,
    sleep: (ms) => {
      clock += ms;
      return Promise.resolve();
    },
  });
  registerTerminalExtension(harness.api, manager);
  const ctx = { cwd: "/repo" } as unknown as ExtensionToolContext;
  return { harness, ctx };
}

it("registers all 6 deferred terminal tools with expected execution modes", () => {
  const { harness } = setupHarness();
  expect([...harness.tools.keys()].toSorted()).toEqual([
    "terminal_close",
    "terminal_list",
    "terminal_open",
    "terminal_read",
    "terminal_send",
    "terminal_signal",
  ]);
  for (const tool of harness.tools.values()) {
    expect(tool.exposure).toBe("deferred");
  }
  expect(harness.tools.get("terminal_read")?.executionMode).toBe("parallel");
  expect(harness.tools.get("terminal_list")?.executionMode).toBe("parallel");
});

it("executes open, send, read, signal, list, and close tools", async () => {
  const { harness, ctx } = setupHarness();
  const emptyList = await getTool(harness, "terminal_list").execute(
    "c0",
    {},
    undefined,
    undefined,
    ctx,
  );
  expect(textOf(emptyList)).toContain("No active persistent terminal sessions");

  const opened = await getTool(harness, "terminal_open").execute(
    "c1",
    { name: "repl" },
    undefined,
    undefined,
    ctx,
  );
  const { sessionId } = opened.details as { sessionId: string };
  expect(textOf(opened)).toContain("Opened terminal");

  const sent = await getTool(harness, "terminal_send").execute(
    "c2",
    { sessionId, text: "1 + 1" },
    undefined,
    undefined,
    ctx,
  );
  expect(textOf(sent)).toContain("1 + 1");

  const read = await getTool(harness, "terminal_read").execute(
    "c3",
    { sessionId },
    undefined,
    undefined,
    ctx,
  );
  expect(textOf(read)).toContain("lines ");

  const signaled = await getTool(harness, "terminal_signal").execute(
    "c4",
    { sessionId, signal: "SIGINT" },
    undefined,
    undefined,
    ctx,
  );
  expect(textOf(signaled)).toContain("Delivered SIGINT");

  expect(() =>
    getTool(harness, "terminal_signal").execute(
      "c5",
      { sessionId, signal: "SIGUSR1" },
      undefined,
      undefined,
      ctx,
    ),
  ).toThrow(/Unsupported signal/u);

  const listed = await getTool(harness, "terminal_list").execute(
    "c6",
    {},
    undefined,
    undefined,
    ctx,
  );
  expect(textOf(listed)).toContain(sessionId);

  const closed = await getTool(harness, "terminal_close").execute(
    "c7",
    { sessionId },
    undefined,
    undefined,
    ctx,
  );
  expect(textOf(closed)).toContain("Closed terminal session");
});

it("cleans up sessions on session_shutdown and supports default export", async () => {
  const harness = createHarness();
  const manager = createTerminalManager({
    backend: createMemoryBackend(),
    sleep: () => Promise.resolve(),
  });
  registerTerminalExtension(harness.api, manager);
  await manager.open({ baseCwd: "/repo" });
  expect(manager.list()).toHaveLength(1);

  for (const fn of harness.handlers.get("session_shutdown") ?? []) {
    fn({}, {});
  }
  expect(manager.list()).toHaveLength(0);

  const defaultHarness = createHarness();
  extensionDefault(defaultHarness.api);
  expect(defaultHarness.tools.size).toBe(6);
});

it("formats empty outputs, exited statuses, truncated reads, null pids, and already-closed sessions", async () => {
  const harness = createHarness();
  const manager: ReturnType<typeof createTerminalManager> = {
    open: () =>
      Promise.resolve({
        sessionId: "term-1",
        cwd: "/repo",
        pid: null,
        status: { kind: "exited", exitCode: null },
        motd: "",
        truncated: false,
      }),
    send: () =>
      Promise.resolve({
        sessionId: "term-1",
        viewport: "",
        waitReason: "session_exit",
        status: { kind: "exited", exitCode: 2 },
        truncated: false,
      }),
    read: () => ({
      sessionId: "term-1",
      text: "",
      totalLines: 10,
      lineBegin: 5,
      lineEnd: 10,
      truncated: true,
    }),
    signal: () => ({ sessionId: "term-1", signal: "SIGTERM", targetPid: null }),
    list: () => [
      { sessionId: "term-1", cwd: "/repo", pid: null, status: { kind: "exited", exitCode: null } },
    ],
    close: () => ({ sessionId: "term-1", closed: false }),
    closeAll: () => {},
  };
  registerTerminalExtension(harness.api, manager);
  const ctx = { cwd: "/repo" } as unknown as ExtensionToolContext;

  expect(
    textOf(await getTool(harness, "terminal_open").execute("1", {}, undefined, undefined, ctx)),
  ).toContain("exited (code: unknown)");
  expect(
    textOf(
      await getTool(harness, "terminal_send").execute(
        "2",
        { sessionId: "term-1", text: "x" },
        undefined,
        undefined,
        ctx,
      ),
    ),
  ).toContain("exited (code: 2)");
  expect(
    textOf(
      await getTool(harness, "terminal_read").execute(
        "3",
        { sessionId: "term-1" },
        undefined,
        undefined,
        ctx,
      ),
    ),
  ).toContain("(truncated)");
  expect(
    textOf(
      await getTool(harness, "terminal_signal").execute(
        "4",
        { sessionId: "term-1", signal: "SIGTERM" },
        undefined,
        undefined,
        ctx,
      ),
    ),
  ).toContain("foreground pane");
  expect(
    textOf(await getTool(harness, "terminal_list").execute("5", {}, undefined, undefined, ctx)),
  ).toContain("term-1");
  expect(
    textOf(
      await getTool(harness, "terminal_close").execute(
        "6",
        { sessionId: "term-1" },
        undefined,
        undefined,
        ctx,
      ),
    ),
  ).toContain("already closed");
});
