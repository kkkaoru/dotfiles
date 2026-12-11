// This TypeScript file is executed with Bun.
import type {
  BeforeAgentStartEventResult,
  ToolResultEvent,
  ToolResultEventResult,
} from "@earendil-works/pi-coding-agent";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import dshContext, { parseTimeInterval, registerDshContext, type DshContextHost } from "./index.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

interface TestHost {
  readonly host: DshContextHost;
  readonly fireVoid: (event: string) => void;
  readonly fireBeforeStart: (cwd: string) => BeforeAgentStartEventResult | undefined;
  readonly fireToolResult: (
    event: ToolResultEvent,
    cwd: string,
  ) => ToolResultEventResult | undefined;
}

function createHost(): TestHost {
  const handlers = new Map<string, (...args: readonly unknown[]) => unknown>();
  const host = {
    on: (event: string, handler: (...args: readonly unknown[]) => unknown) => {
      handlers.set(event, handler);
      return () => {};
    },
  } as unknown as DshContextHost;
  return {
    host,
    fireVoid: (event) => {
      handlers.get(event)?.();
    },
    fireBeforeStart: (cwd) =>
      handlers.get("before_agent_start")?.({ type: "before_agent_start" }, { cwd }) as
        | BeforeAgentStartEventResult
        | undefined,
    fireToolResult: (event, cwd) =>
      handlers.get("tool_result")?.(event, { cwd }) as ToolResultEventResult | undefined,
  };
}

function messageText(result: BeforeAgentStartEventResult | undefined): string {
  const content = result?.message?.content;
  return typeof content === "string" ? content : "";
}

it("emits throttled time, tmux context, and live nested instruction updates", () => {
  const root = mkdtempSync(path.join(tmpdir(), "pi-dsh-context-ext-"));
  tempDirs.push(root);
  mkdirSync(path.join(root, "pkg"), { recursive: true });
  writeFileSync(path.join(root, "pkg", "AGENTS.md"), "Package specific rule");

  let clock = Date.UTC(2026, 11, 11, 5, 0, 0);
  const harness = createHost();
  registerDshContext(harness.host, {
    time: { refreshIntervalMs: 600_000, now: () => clock, timeZone: () => "UTC" },
    tmux: {
      env: { TMUX: "/tmp/tmux", TMUX_PANE: "%2" },
      pid: 42,
      runner: { run: (cmd) => (cmd === "ps" ? "ttys001" : "/dev/ttys001\tdev\t0:pi\t%2\t1") },
    },
  });

  const firstText = messageText(harness.fireBeforeStart(root));
  expect(firstText).toContain("2026-12-11 05:00:00 (UTC)");
  expect(firstText).toContain("tmux session=dev");
  expect(harness.fireBeforeStart(root)).toBeUndefined();

  const readEvent = {
    type: "tool_result",
    toolCallId: "t1",
    toolName: "read",
    input: { path: "pkg/app.ts" },
    content: [{ type: "text", text: "export const x = 1;" }],
    isError: false,
    details: undefined,
  } as ToolResultEvent;
  const enriched = harness.fireToolResult(readEvent, root);
  expect(enriched?.content?.[1]).toMatchObject({
    type: "text",
    text: expect.stringContaining("Package specific rule"),
  });

  writeFileSync(path.join(root, "pkg", "AGENTS.md"), "Updated package rule");
  clock += 1000;
  expect(messageText(harness.fireBeforeStart(root))).toContain("Updated package rule");

  harness.fireVoid("session_compact");
  expect(messageText(harness.fireBeforeStart(root))).toContain("Current local time");
});

it("ignores non-file tool results and wires the default export", () => {
  const root = mkdtempSync(path.join(tmpdir(), "pi-dsh-context-ign-"));
  tempDirs.push(root);
  const harness = createHost();
  registerDshContext(harness.host, {
    time: { refreshIntervalMs: 0 },
    tmux: { env: {} },
  });

  const readEvent = {
    type: "tool_result",
    toolCallId: "t1",
    toolName: "read",
    input: { path: "README.md" },
    content: [{ type: "text", text: "ok" }],
    isError: false,
    details: undefined,
  } as ToolResultEvent;
  expect(harness.fireToolResult(readEvent, root)).toBeUndefined();
  expect(harness.fireToolResult({ ...readEvent, isError: true }, root)).toBeUndefined();
  expect(harness.fireToolResult({ ...readEvent, toolName: "bash" }, root)).toBeUndefined();
  expect(harness.fireToolResult({ ...readEvent, input: {} }, root)).toBeUndefined();

  const defaultEvents: string[] = [];
  dshContext({
    on: (name: string) => {
      defaultEvents.push(name);
      return () => {};
    },
  } as unknown as Parameters<typeof dshContext>[0]);
  expect(defaultEvents).toStrictEqual([
    "session_start",
    "session_tree",
    "session_compact",
    "session_shutdown",
    "before_agent_start",
    "tool_result",
  ]);
});

it("parses PI_TIME_CONTEXT_INTERVAL_MS with safe fallback on invalid values", () => {
  expect(parseTimeInterval(undefined)).toBe(600_000);
  expect(parseTimeInterval("   ")).toBe(600_000);
  expect(parseTimeInterval("300000")).toBe(300_000);
  expect(parseTimeInterval("0")).toBe(0);
  expect(parseTimeInterval("-1")).toBe(600_000);
  expect(parseTimeInterval("not-a-number")).toBe(600_000);
});
