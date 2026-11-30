// This TypeScript file is executed with Bun.
import { expect, test, vi } from "vitest";

import { newestFirst } from "./plamo.ts";

interface Gate {
  readonly promise: Promise<string>;
  readonly open: (value: string) => void;
}

function gate(): Gate {
  const opener: { open: (value: string) => void } = { open: () => undefined };
  const promise = new Promise<string>((resolve) => {
    opener.open = resolve;
  });
  return { promise, open: (value) => opener.open(value) };
}

test("runs at most the limit at once and gives a free slot to the newest waiting task", async () => {
  const enqueue = newestFirst(2);
  const started: string[] = [];
  const gates = { first: gate(), second: gate(), third: gate(), fourth: gate() };
  const run = (name: "first" | "second" | "third" | "fourth"): Promise<string> =>
    enqueue(() => {
      started.push(name);
      return gates[name].promise;
    });
  const results = [run("first"), run("second"), run("third"), run("fourth")];
  await vi.waitFor(() => expect(started).toStrictEqual(["first", "second"]));
  gates.first.open("A");
  await vi.waitFor(() => expect(started).toStrictEqual(["first", "second", "fourth"]));
  gates.second.open("B");
  gates.fourth.open("D");
  await vi.waitFor(() => expect(started).toStrictEqual(["first", "second", "fourth", "third"]));
  gates.third.open("C");
  expect(await Promise.all(results)).toStrictEqual(["A", "B", "C", "D"]);
});

test("a failing task frees its slot and rejects to its caller", async () => {
  const enqueue = newestFirst(1);
  const failed = enqueue(() => Promise.reject(new Error("server down")));
  const next = enqueue(async () => "ok");
  await expect(failed).rejects.toThrow("server down");
  expect(await next).toBe("ok");
});
