// This TypeScript file is executed with Bun.
import type {
  ToolCallEvent,
  ToolCallEventResult,
  ToolExecutionEndEvent,
} from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";
import ptc, { registerPtc, type PtcHost } from "./index.ts";

interface TestHarness {
  readonly host: PtcHost;
  readonly fireCall: (
    event: Partial<ToolCallEvent>,
    signal?: AbortSignal,
  ) => Promise<ToolCallEventResult | undefined>;
  readonly fireEnd: (event: Partial<ToolExecutionEndEvent>) => void;
}

function createHarness(): TestHarness {
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const host = {
    on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) => {
      handlers.set(name, handler);
      return () => {};
    },
  } as unknown as PtcHost;
  return {
    host,
    fireCall: (event, signal) =>
      handlers.get("tool_call")?.({ type: "tool_call", ...event }, { signal }) as Promise<
        ToolCallEventResult | undefined
      >,
    fireEnd: (event) => {
      handlers.get("tool_execution_end")?.({ type: "tool_execution_end", ...event }, {});
    },
  };
}

function topCall(id: string, code: string): Partial<ToolCallEvent> {
  return { toolCallId: id, toolName: "codemode", input: { code } };
}

function nestedCall(id: string, parent: string): Partial<ToolCallEvent> {
  return {
    toolCallId: id,
    toolName: "read",
    parentToolCallId: parent,
    input: { path: "a" },
  };
}

function nestedEnd(id: string, parent: string): Partial<ToolExecutionEndEvent> {
  return { toolCallId: id, toolName: "read", parentToolCallId: parent };
}

it("rewrites codemode options with the deepseek timeout defaults", async () => {
  const harness = createHarness();
  registerPtc(harness.host);
  const input = { code: 'return tools.read({ path: "a" });' };
  const event: Partial<ToolCallEvent> = { toolCallId: "c1", toolName: "codemode", input };
  await expect(harness.fireCall(event)).resolves.toBeUndefined();
  expect(input.code).toBe('// @options: {"timeout_ms":120000}\nreturn tools.read({ path: "a" });');
});

it("ignores non-codemode calls and nested calls outside a tracked program", async () => {
  const harness = createHarness();
  registerPtc(harness.host);
  const read = { toolCallId: "r1", toolName: "read", input: { path: "a" } };
  await expect(harness.fireCall(read)).resolves.toBeUndefined();
  await expect(harness.fireCall(nestedCall("x1", "missing"))).resolves.toBeUndefined();
  harness.fireEnd({ toolCallId: "r1", toolName: "read" });
  harness.fireEnd({ toolCallId: "missing", toolName: "codemode" });
  harness.fireEnd(nestedEnd("x1", "missing"));
});

it("blocks nested calls past the timeout-based allowance", async () => {
  const harness = createHarness();
  registerPtc(harness.host, { callsPerMinute: 1 });
  await harness.fireCall(topCall("c1", "return 1;"));
  await expect(harness.fireCall(nestedCall("n1", "c1"))).resolves.toBeUndefined();
  await expect(harness.fireCall(nestedCall("n2", "c1"))).resolves.toBeUndefined();
  const blocked = await harness.fireCall(nestedCall("n3", "c1"));
  expect(blocked).toStrictEqual({
    block: true,
    reason:
      "codemode exceeded its limit of 2 tool calls (1 per minute of its timeout); call 3 was " +
      "not dispatched. The codemode program may contain an infinite loop. Check loop " +
      "termination or split the work into smaller codemode calls.",
  });
  harness.fireEnd(nestedEnd("n1", "c1"));
  harness.fireEnd(nestedEnd("n2", "c1"));
  harness.fireEnd(nestedEnd("n3", "c1"));
  harness.fireEnd({ toolCallId: "c1", toolName: "codemode" });
});

it("caps overlapping nested calls and hands slots to waiters", async () => {
  const harness = createHarness();
  registerPtc(harness.host, { maxParallelSubCalls: 1 });
  await harness.fireCall(topCall("c1", "return 1;"));
  const first = harness.fireCall(nestedCall("n1", "c1"));
  await expect(first).resolves.toBeUndefined();
  let settled = false;
  const second = harness.fireCall(nestedCall("n2", "c1")).then((result) => {
    settled = true;
    return result;
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(settled).toBe(false);
  harness.fireEnd(nestedEnd("n1", "c1"));
  await expect(second).resolves.toBeUndefined();
  harness.fireEnd(nestedEnd("n2", "c1"));
  harness.fireEnd({ toolCallId: "c1", toolName: "codemode" });
});

it("blocks a waiting nested call when its signal aborts", async () => {
  const harness = createHarness();
  registerPtc(harness.host, { maxParallelSubCalls: 1 });
  await harness.fireCall(topCall("c1", "return 1;"));
  await harness.fireCall(nestedCall("n1", "c1"));
  const controller = new globalThis.AbortController();
  const waiting = harness.fireCall(nestedCall("n2", "c1"), controller.signal);
  await Promise.resolve();
  controller.abort();
  await expect(waiting).resolves.toStrictEqual({
    block: true,
    reason: "The codemode program ended before this call could start.",
  });
  harness.fireEnd(nestedEnd("n1", "c1"));
  harness.fireEnd({ toolCallId: "c1", toolName: "codemode" });
});

it("blocks immediately when the signal is already aborted", async () => {
  const harness = createHarness();
  registerPtc(harness.host, { maxParallelSubCalls: 1 });
  await harness.fireCall(topCall("c1", "return 1;"));
  await harness.fireCall(nestedCall("n1", "c1"));
  const controller = new globalThis.AbortController();
  controller.abort();
  await expect(harness.fireCall(nestedCall("n2", "c1"), controller.signal)).resolves.toStrictEqual({
    block: true,
    reason: "The codemode program ended before this call could start.",
  });
  harness.fireEnd(nestedEnd("n1", "c1"));
  harness.fireEnd({ toolCallId: "c1", toolName: "codemode" });
});

it("cancels waiting calls when the codemode program ends", async () => {
  const harness = createHarness();
  registerPtc(harness.host, { maxParallelSubCalls: 1 });
  await harness.fireCall(topCall("c1", "return 1;"));
  await harness.fireCall(nestedCall("n1", "c1"));
  const waiting = harness.fireCall(nestedCall("n2", "c1"));
  await Promise.resolve();
  harness.fireEnd({ toolCallId: "c1", toolName: "codemode" });
  await expect(waiting).resolves.toStrictEqual({
    block: true,
    reason: "The codemode program ended before this call could start.",
  });
  harness.fireEnd(nestedEnd("n1", "c1"));
});

it("registers handlers as the default export", () => {
  const names: string[] = [];
  const host = {
    on: (name: string) => {
      names.push(name);
      return () => {};
    },
  } as unknown as Parameters<typeof ptc>[0];
  ptc(host);
  expect(names).toStrictEqual(["tool_call", "tool_execution_end"]);
});
