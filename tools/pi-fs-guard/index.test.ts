// This TypeScript file is executed with Bun.
import type {
  ToolCallEvent,
  ToolCallEventResult,
  ToolResultEvent,
} from "@earendil-works/pi-coding-agent";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import fsGuard, { isGuardEnabled, registerFsGuard, type FsGuardHost } from "./index.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

interface TestHarness {
  readonly host: FsGuardHost;
  readonly events: string[];
  readonly fireVoid: (name: string) => void;
  readonly fireCall: (event: ToolCallEvent, cwd: string) => ToolCallEventResult | undefined;
  readonly fireResult: (event: ToolResultEvent, cwd: string) => void;
}

function createHarness(): TestHarness {
  const events: string[] = [];
  const handlers = new Map<string, (...args: readonly unknown[]) => unknown>();
  const host = {
    on: (name: string, handler: (...args: readonly unknown[]) => unknown) => {
      events.push(name);
      handlers.set(name, handler);
      return () => {};
    },
  } as unknown as FsGuardHost;
  return {
    host,
    events,
    fireVoid: (name) => {
      handlers.get(name)?.();
    },
    fireCall: (event, cwd) =>
      handlers.get("tool_call")?.(event, { cwd }) as ToolCallEventResult | undefined,
    fireResult: (event, cwd) => {
      handlers.get("tool_result")?.(event, { cwd });
    },
  };
}

it("blocks unread edit/write/str_replace_editor and allows them after observing read", () => {
  const root = mkdtempSync(path.join(tmpdir(), "pi-fs-guard-ext-"));
  tempDirs.push(root);
  writeFileSync(path.join(root, "main.ts"), "const value = 1;\n");

  const harness = createHarness();
  registerFsGuard(harness.host, { enabled: true });

  const editCall = {
    type: "tool_call",
    toolCallId: "e1",
    toolName: "edit",
    input: { path: "main.ts", edits: [] },
  } as unknown as ToolCallEvent;
  expect(harness.fireCall(editCall, root)).toStrictEqual({
    block: true,
    reason: 'Read "main.ts" first before editing it.',
  });

  const editorView = {
    type: "tool_call",
    toolCallId: "v1",
    toolName: "str_replace_editor",
    input: { command: "view", path: "main.ts" },
  } as unknown as ToolCallEvent;
  expect(harness.fireCall(editorView, root)).toBeUndefined();

  const editorReplace = {
    type: "tool_call",
    toolCallId: "r1",
    toolName: "str_replace_editor",
    input: { command: "str_replace", path: "main.ts" },
  } as unknown as ToolCallEvent;
  expect(harness.fireCall(editorReplace, root)?.block).toBe(true);

  const readResult = {
    type: "tool_result",
    toolCallId: "rd1",
    toolName: "read",
    input: { path: "main.ts" },
    content: [{ type: "text", text: "const value = 1;\n" }],
    isError: false,
    details: undefined,
  } as ToolResultEvent;
  harness.fireResult(readResult, root);
  expect(harness.fireCall(editCall, root)).toBeUndefined();

  const writeCall = {
    type: "tool_call",
    toolCallId: "w1",
    toolName: "write",
    input: { path: "main.ts", content: "const value = 2;\n" },
  } as unknown as ToolCallEvent;
  expect(harness.fireCall(writeCall, root)).toBeUndefined();

  harness.fireVoid("session_start");
  expect(harness.fireCall(writeCall, root)?.block).toBe(true);
});

it("handles disabled mode, non-file calls, error results, and default export", () => {
  expect(isGuardEnabled(undefined)).toBe(true);
  expect(isGuardEnabled("1")).toBe(true);
  expect(isGuardEnabled("0")).toBe(false);

  const disabled = createHarness();
  registerFsGuard(disabled.host, { enabled: false });
  expect(disabled.events).toStrictEqual([]);

  const harness = createHarness();
  registerFsGuard(harness.host, { enabled: true });
  expect(
    harness.fireCall(
      {
        type: "tool_call",
        toolCallId: "b1",
        toolName: "bash",
        input: { command: "ls" },
      } as unknown as ToolCallEvent,
      tmpdir(),
    ),
  ).toBeUndefined();
  harness.fireResult(
    {
      type: "tool_result",
      toolCallId: "e1",
      toolName: "read",
      input: { path: "nope.ts" },
      content: [],
      isError: true,
      details: undefined,
    },
    tmpdir(),
  );

  const defaultHarness = createHarness();
  fsGuard(defaultHarness.host as unknown as Parameters<typeof fsGuard>[0]);
  expect(defaultHarness.events).toStrictEqual([
    "session_start",
    "session_tree",
    "session_shutdown",
    "tool_call",
    "tool_result",
  ]);
});
