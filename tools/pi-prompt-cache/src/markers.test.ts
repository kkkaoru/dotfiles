// This TypeScript file is executed with Bun.
import { expect, test } from "vitest";
import { withoutCacheMarkers, withoutMessageBreakpoints } from "./markers.ts";

const bedrock = (): unknown => ({
  messages: [
    { content: [{ text: "a" }], role: "user" },
    { content: [{ cachePoint: { type: "default" } }, { text: "b" }], role: "user" },
  ],
  system: [{ cachePoint: { type: "default" } }, { text: "sys" }],
});

test("every breakpoint goes, in both the Bedrock and the Anthropic shape", () => {
  expect(
    withoutCacheMarkers({
      messages: [
        { content: [{ cache_control: { ttl: "1h", type: "ephemeral" }, text: "a" }], role: "user" },
        { content: [{ cachePoint: { type: "default" } }, { text: "b" }], role: "user" },
      ],
    }),
  ).toStrictEqual({
    messages: [
      { content: [{ text: "a" }], role: "user" },
      { content: [{ text: "b" }], role: "user" },
    ],
  });
});

test("a node that held only a breakpoint is dropped with it", () => {
  expect(
    withoutCacheMarkers({ messages: [{ cache_control: { type: "ephemeral" } }] }),
  ).toStrictEqual({ messages: [] });
});

test("the message breakpoints go while the system prompt and tools keep theirs", () => {
  expect(
    withoutMessageBreakpoints({ ...(bedrock() as object), tools: [{ name: "bash" }] }),
  ).toStrictEqual({
    messages: [
      { content: [{ text: "a" }], role: "user" },
      { content: [{ text: "b" }], role: "user" },
    ],
    system: [{ cachePoint: { type: "default" } }, { text: "sys" }],
    tools: [{ name: "bash" }],
  });
});

test("a payload that was nothing but a breakpoint strips to nothing", () => {
  expect(withoutCacheMarkers({ cachePoint: { type: "default" } })).toBeUndefined();
  expect(
    withoutMessageBreakpoints({ messages: [{ cachePoint: { type: "default" } }] }),
  ).toStrictEqual({ messages: [] });
});

test("a payload without messages is returned as it came", () => {
  const payload = { model: "m" };
  expect(withoutMessageBreakpoints(payload)).toBe(payload);
  expect(withoutMessageBreakpoints("raw")).toBe("raw");
  expect(withoutCacheMarkers(undefined)).toBeUndefined();
});
