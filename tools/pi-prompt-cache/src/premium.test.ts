// This TypeScript file is executed with Bun.
import { expect, test } from "vitest";
import type { Row } from "./ledger.ts";
import { wasteText, writesWasted } from "./premium.ts";

const row = (wrote: number, cached: number): Row => ({
  at: 0,
  cached,
  model: "m",
  part: null,
  prompt: wrote + cached + 100,
  wrote,
});

test("four writes that nothing reads back are waste", () => {
  expect(writesWasted([row(100, 0), row(100, 0), row(100, 0), row(100, 1)])).toBe(true);
});

test("one cold start is not a pattern", () => {
  expect(writesWasted([row(100, 0), row(100, 0), row(100, 0)])).toBe(false);
});

test("a provider that reads back a tenth of what it wrote is working", () => {
  expect(writesWasted([row(100, 10), row(100, 10), row(100, 10), row(100, 10)])).toBe(false);
});

test("requests that asked for no write are no evidence either way", () => {
  expect(writesWasted([row(0, 0), row(0, 0), row(0, 0), row(0, 0), row(0, 0)])).toBe(false);
});

test("the explanation counts both sides", () => {
  expect(wasteText([row(1000, 5), row(2000, 5)])).toBe("3,000 tokens written, 10 read back");
});
