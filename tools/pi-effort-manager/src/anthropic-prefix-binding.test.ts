// This TypeScript file is executed with Bun.
import { expect, it } from "vitest";
import { AnthropicPrefixBinder } from "./anthropic-prefix-binding.ts";

function anthropicPayload(
  messages: readonly unknown[],
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    model: "claude-sonnet-4-6",
    max_tokens: 8192,
    system: "You are a helpful coding assistant.",
    tools: [{ name: "read", input_schema: { type: "object" } }],
    messages,
    ...extra,
  };
}

const SIGNED_ASSISTANT = {
  role: "assistant",
  content: [
    { type: "thinking", thinking: "Check src/app.ts first.", signature: "sig_abc123" },
    { type: "redacted_thinking", data: "opaque_blob" },
    { type: "text", text: "Reading src/app.ts." },
  ],
};

it("preserves signed thinking while the Anthropic prefix stays identical and strips it after prefix mutation", () => {
  const binder = new AnthropicPrefixBinder();

  // Turn 1: initial user request records request digest.
  const turn1 = anthropicPayload([{ role: "user", content: "Inspect app.ts" }]);
  expect(binder.sanitizePayload(turn1)).toBeUndefined();

  // Turn 2: assistant replied with signed thinking under turn1's exact prefix -> preserved.
  const turn2 = anthropicPayload([
    { role: "user", content: "Inspect app.ts" },
    SIGNED_ASSISTANT,
    { role: "user", content: "Now edit it." },
  ]);
  expect(binder.sanitizePayload(turn2)).toBeUndefined();

  // Turn 3: an earlier user message was rewritten (e.g. image offload or context edit) -> stale signed thinking stripped.
  const turn3Mutated = anthropicPayload([
    { role: "user", content: "[image omitted] Inspect app.ts" },
    SIGNED_ASSISTANT,
    { role: "user", content: "Now edit it." },
  ]);
  expect(binder.sanitizePayload(turn3Mutated)).toStrictEqual(
    anthropicPayload([
      { role: "user", content: "[image omitted] Inspect app.ts" },
      { role: "assistant", content: [{ type: "text", text: "Reading src/app.ts." }] },
      { role: "user", content: "Now edit it." },
    ]),
  );
});

it("keeps open tool-round assistant thinking when manual budget-based thinking is enabled", () => {
  const binder = new AnthropicPrefixBinder();
  const toolRoundAssistant = {
    role: "assistant",
    content: [
      { type: "thinking", thinking: "Need to run read.", signature: "sig_tool_1" },
      { type: "tool_use", id: "toolu_1", name: "read", input: { path: "a.ts" } },
    ],
  };

  // Seed a mismatched prior digest so the assistant's prefix does not match.
  expect(
    binder.sanitizePayload(anthropicPayload([{ role: "user", content: "Old" }])),
  ).toBeUndefined();

  const manualPayload = anthropicPayload(
    [
      { role: "user", content: "Mutated earlier prompt" },
      toolRoundAssistant,
      { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }] },
    ],
    { thinking: { type: "enabled", budget_tokens: 4096 } },
  );
  // Open tool-round assistant keeps its thinking under manual thinking mode.
  expect(binder.sanitizePayload(manualPayload)).toBeUndefined();

  // Manual thinking with a trailing plain user message (not tool_result) or trailing assistant still strips stale thinking.
  const manualPlainUser = anthropicPayload(
    [
      { role: "user", content: "Mutated earlier prompt" },
      toolRoundAssistant,
      { role: "user", content: "Plain follow-up" },
    ],
    { thinking: { type: "enabled", budget_tokens: 4096 } },
  );
  expect(binder.sanitizePayload(manualPlainUser)).toBeDefined();

  const manualTrailingAssistant = anthropicPayload(
    [{ role: "user", content: "Mutated earlier prompt" }, toolRoundAssistant],
    { thinking: { type: "enabled", budget_tokens: 4096 } },
  );
  expect(binder.sanitizePayload(manualTrailingAssistant)).toBeDefined();

  // Non-object blocks inside assistant content and tool_result-only trails are safely handled.
  expect(
    binder.sanitizePayload(anthropicPayload([{ role: "assistant", content: [null, "raw"] }])),
  ).toBeUndefined();
  expect(
    binder.sanitizePayload({
      max_tokens: 4096,
      thinking: { type: "enabled", budget_tokens: 1024 },
      messages: [null],
    }),
  ).toBeUndefined();
  expect(
    binder.sanitizePayload(
      anthropicPayload(
        [{ role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] }],
        { thinking: { type: "enabled", budget_tokens: 4096 } },
      ),
    ),
  ).toBeUndefined();

  // Without manual thinking, the same mismatched prefix strips the signed thinking.
  const adaptivePayload = anthropicPayload([
    { role: "user", content: "Mutated earlier prompt" },
    toolRoundAssistant,
    { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }] },
  ]);
  expect(binder.sanitizePayload(adaptivePayload)).toStrictEqual(
    anthropicPayload([
      { role: "user", content: "Mutated earlier prompt" },
      {
        role: "assistant",
        content: [{ type: "tool_use", id: "toolu_1", name: "read", input: { path: "a.ts" } }],
      },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }] },
    ]),
  );
});

it("ignores non-Anthropic payloads, supports resumed sessions, and resets cleanly", () => {
  const binder = new AnthropicPrefixBinder();
  expect(binder.sanitizePayload(null)).toBeUndefined();
  expect(binder.sanitizePayload({ messages: [{ role: "user", content: "hi" }] })).toBeUndefined();

  // First request after reload seeds existing assistant messages cleanly.
  const resumed = anthropicPayload([
    { role: "user", content: "Start" },
    SIGNED_ASSISTANT,
    { role: "user", content: "Continue" },
  ]);
  expect(binder.sanitizePayload(resumed)).toBeUndefined();

  // Subsequent request with same prefix stays untouched.
  expect(binder.sanitizePayload(resumed)).toBeUndefined();

  // Changing system prompt invalidates the seeded assistant's signed thinking.
  const changedSystem = anthropicPayload(
    [{ role: "user", content: "Start" }, SIGNED_ASSISTANT, { role: "user", content: "Continue" }],
    { system: "Different system prompt." },
  );
  expect(binder.sanitizePayload(changedSystem)).toBeDefined();

  // Reset clears recorded digests.
  binder.reset();
  expect(binder.sanitizePayload(changedSystem)).toBeUndefined();
});
