// This TypeScript file is executed with Bun.
import { expect, test } from "vitest";
import { capImages, capImagesWithPolicy, imageCapsOf, OMITTED } from "./budget.ts";

const image = (
  name: string,
  data = "",
): { readonly data: string; readonly name: string; readonly type: string } => ({
  data,
  name,
  type: "image",
});
const text = (value: string): { readonly text: string; readonly type: string } => ({
  text: value,
  type: "text",
});

function conversation(names: readonly string[]): unknown[] {
  return [
    { content: "plain prompt", role: "user" },
    { content: [text("first read"), image(names[0] ?? "")], role: "toolResult" },
    { content: [image(names[1] ?? ""), image(names[2] ?? "")], role: "user" },
    { content: [text("no image here")], role: "toolResult" },
  ];
}

test("the newest images stay and older ones become a note", () => {
  const messages = conversation(["a", "b", "c"]);
  expect(capImages(messages, 1, 99)).toBe(2);
  expect(messages).toStrictEqual([
    { content: "plain prompt", role: "user" },
    { content: [text("first read"), { text: OMITTED, type: "text" }], role: "toolResult" },
    { content: [{ text: OMITTED, type: "text" }, image("c")], role: "user" },
    { content: [text("no image here")], role: "toolResult" },
  ]);
});

test("a conversation under the cap is left alone", () => {
  const messages = conversation(["a", "b", "c"]);
  expect(capImages(messages, 3, 99)).toBe(0);
  expect(messages).toStrictEqual(conversation(["a", "b", "c"]));
});

test("a per-message cap trims inside one message even when the request is small", () => {
  const messages = conversation(["a", "b", "c"]);
  expect(capImages(messages, 99, 1)).toBe(1);
  expect(messages).toStrictEqual([
    { content: "plain prompt", role: "user" },
    { content: [text("first read"), image("a")], role: "toolResult" },
    { content: [{ text: OMITTED, type: "text" }, image("c")], role: "user" },
    { content: [text("no image here")], role: "toolResult" },
  ]);
});

test("a cap of zero drops every image, and other content is ignored", () => {
  const messages = conversation(["a", "b", "c"]);
  expect(capImages(messages, 0, 99)).toBe(3);
  expect(JSON.stringify(messages)).not.toContain('"type":"image"');
  expect(capImages([{ content: "text only" }, { role: "assistant" }, null, 3], 2, 2)).toBe(0);
});

test("quantum offloading drops in cache-stable batches and holds the watermark until the batch refills", () => {
  const makeTurns = (count: number): unknown[] =>
    Array.from({ length: count }, (_unused, index) => ({
      role: "toolResult",
      content: [image(`img_${String(index)}`, "x".repeat(100))],
    }));

  // 5th image crosses maxPerRequest=4 with quantum=2 -> drops 2 (images 0,1), keeps 2,3,4.
  const turn5 = makeTurns(5);
  const first = capImagesWithPolicy(turn5, 4, 4, { quantum: 2, stickyOffloadCount: 0 });
  expect(first).toStrictEqual({ dropped: 2, offloadedCount: 2 });

  // 6th image still fits under cap (6 - 2 = 4 <= 4) -> keeps watermark at 2 so prefix is byte-identical.
  const turn6 = makeTurns(6);
  const second = capImagesWithPolicy(turn6, 4, 4, {
    quantum: 2,
    stickyOffloadCount: first.offloadedCount,
  });
  expect(second).toStrictEqual({ dropped: 2, offloadedCount: 2 });
  expect(JSON.stringify(turn6.slice(0, 5))).toBe(JSON.stringify(turn5));

  // 7th image exceeds cap again (7 - 2 = 5 > 4) -> advances watermark to 4 in one batch.
  const turn7 = makeTurns(7);
  const third = capImagesWithPolicy(turn7, 4, 4, {
    quantum: 2,
    stickyOffloadCount: second.offloadedCount,
  });
  expect(third).toStrictEqual({ dropped: 4, offloadedCount: 4 });
});

test("total base64 byte budget trims oldest images even when count is under cap", () => {
  const messages = [
    { role: "toolResult", content: [{ type: "image" }, image("a", "a".repeat(400))] },
    { role: "toolResult", content: [image("b", "b".repeat(400))] },
    { role: "toolResult", content: [image("c", "c".repeat(400))] },
  ];
  const outcome = capImagesWithPolicy(messages, 8, 4, { maxTotalBytes: 900, quantum: 4 });
  expect(outcome).toStrictEqual({ dropped: 2, offloadedCount: 2 });
  expect(messages).toStrictEqual([
    {
      role: "toolResult",
      content: [
        { type: "text", text: OMITTED },
        { type: "text", text: OMITTED },
      ],
    },
    { role: "toolResult", content: [image("b", "b".repeat(400))] },
    { role: "toolResult", content: [image("c", "c".repeat(400))] },
  ]);
});

test("imageCapsOf resolves legacy image limits, full inputLimits byte budgets, and defaults", () => {
  expect(imageCapsOf(undefined)).toBeUndefined();
  expect(imageCapsOf({})).toBeUndefined();
  expect(imageCapsOf({ maxPerRequest: 8, maxPerMessage: 4 })).toStrictEqual({
    keep: 8,
    perMessage: 4,
    maxTotalBytes: Number.POSITIVE_INFINITY,
    quantum: 4,
  });
  expect(imageCapsOf({ maxRequestBytes: 10_000_000 })).toStrictEqual({
    keep: Number.POSITIVE_INFINITY,
    perMessage: Number.POSITIVE_INFINITY,
    maxTotalBytes: 6_000_000,
    quantum: 1,
  });
  expect(
    imageCapsOf({ maxRequestBytes: 1_000_000, images: { maxPerRequest: 6, maxPerMessage: 2 } }),
  ).toStrictEqual({
    keep: 6,
    perMessage: 2,
    maxTotalBytes: 600_000,
    quantum: 3,
  });
});
