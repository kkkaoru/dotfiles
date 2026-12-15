// This TypeScript file is executed with Bun.
import { expect, it, vi } from "vitest";
import { registerTmux, type TmuxExtensionHost } from "./index.ts";

it("writes the default foreground timeout onto non-detached bash tool inputs", async () => {
  const state: { onToolCall?: (event: unknown) => unknown } = {};
  const host: TmuxExtensionHost = {
    exec: vi.fn(),
    on: (event, handler): void => {
      if (event === "tool_call") {
        state.onToolCall = handler;
      }
    },
    registerTool: (): void => undefined,
    sendUserMessage: vi.fn(),
  };
  const unboundedInput: { command: string; timeout?: number } = { command: "echo ok" };
  const boundedInput: { command: string; timeout?: number } = { command: "echo ok", timeout: 15 };

  registerTmux(host, {
    events: { subscribe: (): (() => void) => (): void => undefined },
    recovery: false,
  });
  await state.onToolCall?.({ input: unboundedInput, toolCallId: "call-1", toolName: "bash" });
  await state.onToolCall?.({ input: boundedInput, toolCallId: "call-2", toolName: "bash" });

  expect(unboundedInput.timeout).toBe(30);
  expect(unboundedInput.command).toBe("echo ok");
  expect(boundedInput.timeout).toBe(15);
});
