// This TypeScript file is executed with Bun.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { expect, test } from "vitest";
import imageBudget from "./index.ts";
import { OMITTED } from "./src/budget.ts";

type EventHandler = (...args: readonly unknown[]) => unknown;

function harness(): {
  readonly notes: string[];
  readonly emit: (name: string) => void;
  readonly run: (messages: unknown[], model: unknown) => unknown;
} {
  const notes: string[] = [];
  const handlers = new Map<string, EventHandler>();
  const api = {
    on: (name: string, handler: EventHandler) => {
      handlers.set(name, handler);
    },
  };
  imageBudget(api as unknown as ExtensionAPI);
  return {
    notes,
    emit: (name) => {
      handlers.get(name)?.();
    },
    run: (messages, model) =>
      handlers.get("context")?.(
        { messages },
        { model, ui: { notify: (note: string) => notes.push(note) } },
      ),
  };
}

const images = (count: number, size = 1): unknown[] => [
  {
    role: "toolResult",
    content: Array.from({ length: count }, (_unused, index) => ({
      type: "image",
      data: String(index).padEnd(size, "x"),
      mimeType: "image/png",
    })),
  },
];

const turns = (count: number, size = 10): unknown[] =>
  Array.from({ length: count }, (_unused, index) => ({
    role: "toolResult",
    content: [
      {
        type: "image",
        data: String(index).padEnd(size, "x"),
        mimeType: "image/png",
      },
    ],
  }));

test("a model that declares an image cap keeps only the newest images", () => {
  const { notes, run } = harness();
  const messages = images(3);
  expect(run(messages, { inputLimits: { images: { maxPerRequest: 1 } } })).toStrictEqual({
    messages,
  });
  expect(JSON.stringify(messages)).toContain(OMITTED);
  expect(notes).toStrictEqual([
    "image-budget: 2 older images are left out of this request; the newest ones are sent.",
  ]);
  // Said once, so a long session is not flooded.
  run(images(3), { inputLimits: { images: { maxPerRequest: 1 } } });
  expect(notes).toHaveLength(1);
});

test("a model without a declared cap is left alone", () => {
  const { notes, run } = harness();
  const messages = images(3);
  expect(run(messages, {})).toBeUndefined();
  expect(JSON.stringify(messages)).not.toContain(OMITTED);
  expect(run(images(3), undefined)).toBeUndefined();
  expect(notes).toStrictEqual([]);
});

test("a declared per-message cap is enforced on its own", () => {
  const { notes, run } = harness();
  const messages = images(3);
  expect(run(messages, { inputLimits: { images: { maxPerMessage: 2 } } })).toStrictEqual({
    messages,
  });
  expect(JSON.stringify(messages).match(/"type":"image"/gu)).toHaveLength(2);
  expect(notes).toStrictEqual([
    "image-budget: 1 older images are left out of this request; the newest ones are sent.",
  ]);
});

test("holds the quantum offload watermark across turns and resets on shrink or compaction", () => {
  const { emit, run } = harness();
  const model = { inputLimits: { images: { maxPerRequest: 4, maxPerMessage: 4 } } };

  const five = [null, { role: "user", content: "inspect screenshots" }, ...turns(5)];
  run(five, model);
  expect(JSON.stringify(five).match(/"type":"image"/gu)).toHaveLength(3);

  // Adding a 6th image keeps the exact same 2-image offloaded prefix for prompt cache stability.
  const six = [null, { role: "user", content: "inspect screenshots" }, ...turns(6)];
  run(six, model);
  expect(JSON.stringify(six.slice(0, 7))).toBe(JSON.stringify(five));
  expect(JSON.stringify(six).match(/"type":"image"/gu)).toHaveLength(4);

  // Shrinking message history (branch or compaction) resets the sticky watermark.
  const three = turns(3);
  run(three, model);
  expect(JSON.stringify(three).match(/"type":"image"/gu)).toHaveLength(3);

  emit("session_compact");
  const byteLimited = turns(3, 500);
  run(byteLimited, { inputLimits: { maxRequestBytes: 1800 } });
  expect(JSON.stringify(byteLimited).match(/"type":"image"/gu)).toHaveLength(2);
});
