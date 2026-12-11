// This TypeScript file is executed with Bun.
import { Buffer } from "node:buffer";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { expect, it, vi } from "vitest";
import { boundedEdges, summarizeBounded, summaryInputBudget } from "./bounded-summary.ts";

const RESPONSE: AssistantMessage = {
  role: "assistant",
  content: [{ type: "text", text: "handoff" }],
  api: "openai-responses",
  provider: "openai",
  model: "test",
  timestamp: 0,
  stopReason: "stop",
  usage: {
    input: 1,
    output: 2,
    cacheRead: 3,
    cacheWrite: 4,
    totalTokens: 10,
    reasoning: 1,
    cost: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, total: 10 },
  },
};
const SIGNAL: AbortSignal = new globalThis.AbortController().signal;
const TRUNCATION_MARKER = "\n\n[Segment summary truncated to the compaction budget.]";
const TRUNCATION_BYTES = Buffer.byteLength(TRUNCATION_MARKER, "utf8");

it("bounds each multilingual request and carries the running summary and complete source", async () => {
  const complete = vi.fn().mockResolvedValue(RESPONSE);
  const result = await summarizeBounded({
    text: "あ".repeat(8000),
    contextWindow: 24_000,
    signal: SIGNAL,
    complete,
  });
  expect(complete).toHaveBeenCalledTimes(8);
  expect(
    complete.mock.calls.every(
      ([prompt]: string[]) => Buffer.byteLength(prompt ?? "", "utf8") < 12_000,
    ),
  ).toBe(true);
  expect(complete.mock.calls[1]?.[0]).toMatch(/<previous-summary>\nhandoff\n/u);
  expect(
    complete.mock.calls
      .map(([prompt]: string[]) => prompt?.match(/<segment>\n([\s\S]*)\n<\/segment>/u)?.[1])
      .join("").length,
  ).toBe(8000);
  expect(result).toStrictEqual({
    text: "handoff",
    usage: {
      input: 8,
      output: 16,
      cacheRead: 24,
      cacheWrite: 32,
      totalTokens: 80,
      reasoning: 8,
      cost: { input: 8, output: 16, cacheRead: 24, cacheWrite: 32, total: 80 },
    },
  });
});

it("preserves non-BMP code points across bounded segment boundaries", async () => {
  const complete = vi.fn().mockResolvedValue(RESPONSE);
  await summarizeBounded({
    text: "😀".repeat(2001),
    contextWindow: 24_000,
    signal: SIGNAL,
    complete,
  });
  expect(complete).toHaveBeenCalledTimes(3);
  expect(
    complete.mock.calls
      .map(([prompt]: string[]) => prompt?.match(/<segment>\n([\s\S]*)\n<\/segment>/u)?.[1])
      .join(""),
  ).toMatch(/^😀{2001}$/u);
  expect(
    complete.mock.calls.every(
      ([prompt]: string[]) => Buffer.byteLength(prompt ?? "", "utf8") < 12_000,
    ),
  ).toBe(true);
});

it("caps large windows and rejects unusable window metadata", () => {
  expect(summaryInputBudget(1_000_000)).toBe(96_000);
  expect(() => summaryInputBudget(100)).toThrow("too small");
  expect(() => summaryInputBudget(Number.NaN)).toThrow("too small");
});

it("rejects empty history before any provider call", async () => {
  const complete = vi.fn();
  await expect(
    summarizeBounded({ text: "", contextWindow: 24_000, signal: SIGNAL, complete }),
  ).rejects.toThrow("non-empty history");
  expect(complete).not.toHaveBeenCalled();
});

it("recovers an xAI-sized truncated history without provider calls", async () => {
  const complete = vi.fn().mockResolvedValue(RESPONSE);
  const result = await summarizeBounded({
    text: "x".repeat(80_000),
    contextWindow: 500_000,
    signal: SIGNAL,
    complete,
  });
  expect(complete).not.toHaveBeenCalled();
  expect(result.text).toMatch(/^Emergency recovery compaction:/u);
  expect(Buffer.byteLength(result.text, "utf8")).toBeLessThanOrEqual(8192);
  expect(result.usage.totalTokens).toBe(0);
});

it("automatically recovers histories beyond 8 chunks without unbounded calls", async () => {
  const complete = vi.fn().mockResolvedValue(RESPONSE);
  const onRecovery = vi.fn();
  const result = await summarizeBounded({
    text: `ORIGINAL GOAL\n${"x".repeat(2_000_000)}\nLATEST TASK`,
    contextWindow: 24_000,
    signal: SIGNAL,
    complete,
    onRecovery,
  });
  expect(complete).not.toHaveBeenCalled();
  expect(onRecovery).toHaveBeenCalledOnce();
  expect(result.text).toMatch(
    /^Emergency recovery compaction:[\s\S]*ORIGINAL GOAL[\s\S]*LATEST TASK$/u,
  );
  expect(Buffer.byteLength(result.text, "utf8")).toBeLessThanOrEqual(3000);
  expect(result.usage.totalTokens).toBe(0);
});

it("recovers without a notification callback or provider call", async () => {
  const complete = vi.fn();
  const result = await summarizeBounded({
    text: "x".repeat(129_000),
    contextWindow: 24_000,
    signal: SIGNAL,
    complete,
  });
  expect(complete).not.toHaveBeenCalled();
  expect(result.text).toMatch(/^Emergency recovery compaction:/u);
  expect(Buffer.byteLength(result.text, "utf8")).toBeLessThanOrEqual(3000);
});

it("rejects failed segmented recovery without partial output", async () => {
  const complete = vi.fn().mockRejectedValueOnce(new Error("provider unavailable"));
  await expect(
    summarizeBounded({
      text: "text",
      contextWindow: 24_000,
      signal: SIGNAL,
      complete,
    }),
  ).rejects.toThrow("provider unavailable");
});

it("honors cancellation before and after a provider call", async () => {
  const controller = new globalThis.AbortController();
  controller.abort();
  const complete = vi.fn();
  await expect(
    summarizeBounded({ text: "text", contextWindow: 24_000, signal: controller.signal, complete }),
  ).rejects.toThrow();
  expect(complete).not.toHaveBeenCalled();
  const pending = new globalThis.AbortController();
  complete.mockImplementation(async () => {
    pending.abort();
    return RESPONSE;
  });
  await expect(
    summarizeBounded({ text: "text", contextWindow: 24_000, signal: pending.signal, complete }),
  ).rejects.toThrow();
});

it.each(["error", "aborted", "toolUse"] satisfies AssistantMessage["stopReason"][])(
  "rejects %s rather than saving a partial compaction",
  async (stopReason) => {
    const complete = vi
      .fn()
      .mockResolvedValue({ ...RESPONSE, stopReason, errorMessage: "provider failure" });
    await expect(
      summarizeBounded({ text: "text", contextWindow: 24_000, signal: SIGNAL, complete }),
    ).rejects.toThrow("provider failure");
  },
);

it("retries connection drops then keeps the recovered segment", async () => {
  const failed: AssistantMessage = {
    ...RESPONSE,
    stopReason: "error",
    errorMessage: "Connection error.",
    content: [],
  };
  const complete = vi.fn().mockResolvedValueOnce(failed).mockResolvedValueOnce(RESPONSE);
  const result = await summarizeBounded({
    text: "text",
    contextWindow: 24_000,
    signal: SIGNAL,
    complete,
  });
  expect(complete).toHaveBeenCalledTimes(2);
  expect(result.text).toBe("handoff");
});

it("retries a transient rejected request instead of cancelling compaction", async () => {
  const complete = vi
    .fn()
    .mockRejectedValueOnce(new Error("Connection error."))
    .mockResolvedValueOnce(RESPONSE);
  const result = await summarizeBounded({
    text: "text",
    contextWindow: 24_000,
    signal: SIGNAL,
    complete,
  });
  expect(result.text).toBe("handoff");
  expect(complete).toHaveBeenCalledTimes(2);
});

it("gives up after repeated connection errors", async () => {
  const complete = vi.fn().mockResolvedValue({
    ...RESPONSE,
    stopReason: "error",
    errorMessage: "Retry failed after 3 attempts: Connection error.",
    content: [],
  });
  await expect(
    summarizeBounded({ text: "text", contextWindow: 24_000, signal: SIGNAL, complete }),
  ).rejects.toThrow("Connection error");
  expect(complete).toHaveBeenCalledTimes(3);
});

it("keeps a length-truncated summary instead of aborting compaction", async () => {
  const complete = vi.fn().mockResolvedValue({
    ...RESPONSE,
    stopReason: "length",
    content: [{ type: "text", text: "partial handoff" }],
  });
  const result = await summarizeBounded({
    text: "text",
    contextWindow: 24_000,
    signal: SIGNAL,
    complete,
  });
  expect(result.text).toBe("partial handoff");
});

it("keeps thinking-only segment content instead of failing the segment", async () => {
  const complete = vi.fn().mockResolvedValue({
    ...RESPONSE,
    content: [{ type: "thinking", thinking: "reasoned handoff" }],
  });
  const result = await summarizeBounded({
    text: "text",
    contextWindow: 24_000,
    signal: SIGNAL,
    complete,
  });
  expect(result.text).toBe("reasoned handoff");
});

it("keeps earlier segments when a later segment returns no content", async () => {
  const complete = vi
    .fn()
    .mockResolvedValueOnce(RESPONSE)
    .mockResolvedValueOnce({ ...RESPONSE, content: [] });
  const result = await summarizeBounded({
    text: "x".repeat(1500),
    contextWindow: 24_000,
    signal: SIGNAL,
    complete,
  });
  expect(complete).toHaveBeenCalledTimes(2);
  expect(result.text).toBe("handoff");
});

it("rejects tool calls, empty output and truncates an overlong generated summary", async () => {
  const complete = vi
    .fn()
    .mockResolvedValueOnce({
      ...RESPONSE,
      content: [{ type: "toolCall", id: "tool", name: "bash", arguments: {} }],
    })
    .mockResolvedValueOnce({ ...RESPONSE, content: [] })
    .mockResolvedValueOnce({ ...RESPONSE, content: [{ type: "text", text: "x".repeat(3001) }] });
  await expect(
    summarizeBounded({ text: "text", contextWindow: 24_000, signal: SIGNAL, complete }),
  ).rejects.toThrow("stop");
  await expect(
    summarizeBounded({ text: "text", contextWindow: 24_000, signal: SIGNAL, complete }),
  ).rejects.toThrow("empty summary");
  const truncated = await summarizeBounded({
    text: "text",
    contextWindow: 24_000,
    signal: SIGNAL,
    complete,
  });
  expect(truncated.text).toBe(`${"x".repeat(3000 - TRUNCATION_BYTES)}${TRUNCATION_MARKER}`);
});

it("bounds a runaway summary on a code-point boundary instead of aborting", async () => {
  const complete = vi.fn().mockResolvedValue({
    ...RESPONSE,
    content: [{ type: "text", text: "😀".repeat(3000) }],
  });
  const result = await summarizeBounded({
    text: "text",
    contextWindow: 24_000,
    signal: SIGNAL,
    complete,
  });
  expect(Buffer.byteLength(result.text, "utf8")).toBeLessThanOrEqual(3000);
  expect(result.text.endsWith(TRUNCATION_MARKER)).toBe(true);
  expect(result.text).not.toMatch(/[\uD800-\uDBFF]$/u);
});

it("handles providers without reasoning usage and joins only text blocks", async () => {
  const complete = vi.fn().mockResolvedValue({
    ...RESPONSE,
    usage: { ...RESPONSE.usage, reasoning: undefined },
    content: [
      { type: "thinking", thinking: "private" },
      { type: "text", text: "one" },
      { type: "text", text: "two" },
    ],
  });
  const result = await summarizeBounded({
    text: "text",
    contextWindow: 24_000,
    signal: SIGNAL,
    complete,
  });
  expect(result.text).toBe("one\ntwo");
  expect(result.usage.reasoning).toBeUndefined();
});

it("honors cancellation after a committed segment without starting another request", async () => {
  const controller = new globalThis.AbortController();
  const complete = vi.fn().mockResolvedValue(RESPONSE);
  const save = vi.fn().mockImplementation(async () => {
    controller.abort();
  });
  await expect(
    summarizeBounded({
      text: "x".repeat(2001),
      contextWindow: 24_000,
      signal: controller.signal,
      complete,
      checkpoint: { load: vi.fn().mockResolvedValue(undefined), save },
    }),
  ).rejects.toThrow();
  expect(complete).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledOnce();
  expect(save.mock.calls[0]?.[0]).toMatchObject({ nextChunk: 1, text: "handoff" });
});
it("bounds an emergency handoff in the middle so multibyte history keeps its newest tail", () => {
  const text = `${"古".repeat(400)}${"新".repeat(400)}`;
  const bounded = boundedEdges(text, 1200);
  expect(Buffer.byteLength(bounded, "utf8") <= 1200).toBe(true);
  expect(bounded.endsWith("新新新")).toBe(true);
  expect(bounded.startsWith("古古古")).toBe(true);
  expect(boundedEdges("short", 1200)).toBe("short");
});

it("caps segmented summaries at 8192 UTF-8 bytes even on large context windows", async () => {
  const complete = vi.fn().mockResolvedValue({
    ...RESPONSE,
    content: [{ type: "text", text: "y".repeat(20_000) }],
  });
  const result = await summarizeBounded({
    text: "segment input",
    contextWindow: 262_144,
    signal: SIGNAL,
    complete,
  });
  expect(Buffer.byteLength(result.text, "utf8")).toBeLessThanOrEqual(8192);
  expect(result.text.endsWith(TRUNCATION_MARKER)).toBe(true);
});

it("strips prior emergency recovery notices instead of stacking identical paragraphs", async () => {
  const complete = vi.fn();
  const stackedInput = [
    "Emergency recovery compaction: 75759 UTF-16 code units of historical middle were omitted from the summary input. The original session history is preserved. Verify missing requirements and decisions from that history before acting on them.",
    "Emergency recovery compaction: 63383 UTF-16 code units of historical middle were omitted from the summary input. The original session history is preserved. Verify missing requirements and decisions from that history before acting on them.",
    `REAL GOAL\n${"x".repeat(200_000)}\nLATEST EVIDENCE`,
  ].join("\n\n");
  const result = await summarizeBounded({
    text: stackedInput,
    contextWindow: 262_144,
    signal: SIGNAL,
    complete,
  });
  expect(complete).not.toHaveBeenCalled();
  expect(result.text.match(/Emergency recovery compaction:/gu)).toHaveLength(1);
  expect(result.text).toMatch(/REAL GOAL[\s\S]*LATEST EVIDENCE$/u);
});
