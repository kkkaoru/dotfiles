// This TypeScript file is executed with Bun.
import { Buffer } from "node:buffer";
import { expect, it } from "vitest";
import { sanitizeReasoningPayload, sanitizeReplayedReasoning } from "./reasoning-hygiene.ts";
import { isRecord } from "./settings.ts";

function payloadMessages(payload: unknown): readonly Record<string, unknown>[] {
  if (!isRecord(payload) || !Array.isArray(payload["messages"])) {
    throw new Error("Expected sanitized payload with messages array");
  }
  return payload["messages"].filter(isRecord);
}

it("clears stale reasoning_content from all turns before the latest user message while preserving the key", () => {
  const staleTurns = Array.from({ length: 25 }, (_unused, index) => [
    {
      role: "assistant",
      content: `Step ${String(index)} summary`,
      reasoning_content: `Deliberation ${String(index)}.\n\nLet me do it.\n\nLet me run.\n\nLet me do it.`,
      tool_calls: [{ id: `call_${String(index)}`, type: "function", function: { name: "bash" } }],
    },
    {
      role: "tool",
      tool_call_id: `call_${String(index)}`,
      content: "exit 0",
    },
  ]).flat();

  const payload = {
    model: "workers-ai/@cf/deepseek-ai/deepseek-v4.1-flash-1017",
    messages: [
      { role: "system", content: "System instructions" },
      { role: "user", content: "Initial task" },
      ...staleTurns,
      { role: "user", content: "Make autonomous decisions and continue working." },
      {
        role: "assistant",
        content: "Checking the audio pipeline.",
        reasoning_content:
          "Inspecting src/replay/local_asr.py line 141 for chunking.\n\nLet me do it.\n\nLet me run.\n\nLet me do it.",
        tool_calls: [{ id: "call_cur", type: "function", function: { name: "read" } }],
      },
      { role: "tool", tool_call_id: "call_cur", content: "def side_transcribe(): pass" },
    ],
  };

  const sanitized = sanitizeReasoningPayload(payload);
  expect(sanitized).toBeDefined();
  const nextMessages = payloadMessages(sanitized);

  // All 25 prior-turn assistant messages must have reasoning_content cleared to "" (never deleted).
  const priorAssistants = nextMessages
    .slice(0, -3)
    .filter((message) => message["role"] === "assistant");
  expect(priorAssistants).toHaveLength(25);
  expect(priorAssistants.every((message) => message["reasoning_content"] === "")).toBe(true);
  expect(
    priorAssistants.every(
      (message) => typeof message["content"] === "string" && Array.isArray(message["tool_calls"]),
    ),
  ).toBe(true);

  // Current-turn assistant keeps its real analysis, with self-talk fillers stripped cleanly.
  const currentAssistant = nextMessages.at(-2);
  expect(currentAssistant?.["reasoning_content"]).toBe(
    "Inspecting src/replay/local_asr.py line 141 for chunking.",
  );
  // Original payload is not mutated.
  expect(staleTurns[0]?.reasoning_content).toMatch(/Let me do it\./u);
});

it("strips self-talk fillers, deduplicates repeated short lines, and bounds oversized reasoning deterministically", () => {
  const noisy = [
    "Checked src/replay/caption_plan_srt.py: MAX_LINES=2 forces a leaning break at index 601.",
    "",
    "Let me check.",
    "",
    "Let me do it.",
    "",
    "Checking wrap_points next.",
    "",
    "Checking wrap_points next.",
    "",
    "OK.",
    "",
    "Issuing.",
    "",
    "Doing it.",
    "",
    "OK issuing.",
    "",
    "Emit the call.",
    "",
    "Let me issue the call.",
    "",
    "Let me be concise.",
    "",
    "Let me emit.",
    "",
    "Let me do it now.",
    "",
    "Next step: test fontSize=70 on the exact probe slice.",
  ].join("\n");

  const cleaned = sanitizeReplayedReasoning(noisy);
  expect(cleaned).toBe(
    [
      "Checked src/replay/caption_plan_srt.py: MAX_LINES=2 forces a leaning break at index 601.",
      "",
      "Checking wrap_points next.",
      "",
      "Next step: test fontSize=70 on the exact probe slice.",
    ].join("\n"),
  );
  // Deterministic: running twice yields byte-identical output for prompt cache stability.
  expect(sanitizeReplayedReasoning(cleaned)).toBe(cleaned);
  expect(sanitizeReplayedReasoning("   \n\n  ")).toBe("");

  const oversized = `Start analysis.\n${"Distinct technical detail about frame alignment and timing offsets. ".repeat(120)}\nFinal decision.`;
  const bounded = sanitizeReplayedReasoning(oversized);
  expect(Buffer.byteLength(bounded, "utf8")).toBeLessThanOrEqual(4096);
  expect(bounded).toMatch(
    /^Start analysis\.[\s\S]*Earlier reasoning trimmed[\s\S]*Final decision\.$/u,
  );
});

it("returns undefined for non-chat or already-clean payloads and sanitizes messages without a user turn", () => {
  expect(sanitizeReasoningPayload(null)).toBeUndefined();
  expect(sanitizeReasoningPayload({ input: [] })).toBeUndefined();
  expect(
    sanitizeReasoningPayload({
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "hello", reasoning_content: "" },
      ],
    }),
  ).toBeUndefined();
  expect(
    sanitizeReasoningPayload({
      messages: [
        {
          role: "assistant",
          content: "done",
          reasoning: "Checked path.\n\nLet me do it.\n\nLet me do it.",
        },
      ],
    }),
  ).toStrictEqual({
    messages: [
      {
        role: "assistant",
        content: "done",
        reasoning: "Checked path.",
      },
    ],
  });
});
