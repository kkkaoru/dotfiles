// This TypeScript file is executed with Bun.
import { Buffer } from "node:buffer";
import { expect, it } from "vitest";
import {
  boundNativeSummary,
  guidedInstructions,
  nativeCompactionInstructions,
} from "./bounded-summary.ts";

it("adds the abandoned-approaches guideline after the person's compaction focus", () => {
  expect(guidedInstructions(undefined)).toBe(
    "Under Critical Context, also list approaches that were tried and abandoned, with the error or reason, so they are not repeated.",
  );
  expect(guidedInstructions("Keep next steps")).toBe(
    "Keep next steps\n\nUnder Critical Context, also list approaches that were tried and abandoned, with the error or reason, so they are not repeated.",
  );
});

it("adds a concise budget and consolidation guideline for native compaction", () => {
  expect(nativeCompactionInstructions("Keep next steps", 6000)).toMatch(
    /^Keep next steps[\s\S]*Under Critical Context[\s\S]*under 6000 characters/u,
  );
  const trimmed = boundNativeSummary(`## Goal\n${"x".repeat(4000)}\n## Next Steps\nFinish`, 512);
  expect(Buffer.byteLength(trimmed, "utf8")).toBeLessThanOrEqual(512);
  expect(trimmed).toMatch(/^## Goal[\s\S]*Summary middle trimmed[\s\S]*Finish$/u);
});
