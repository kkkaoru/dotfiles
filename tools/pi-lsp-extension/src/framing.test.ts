// This TypeScript file is executed with Bun.
import { Buffer } from "node:buffer";
import { expect, it } from "vitest";
import { encodeLspFrame, LspFrameDecoder } from "./framing.ts";

it("encodes and decodes split, batched, and multibyte UTF-8 LSP frames accurately", () => {
  const frameOne = encodeLspFrame({ jsonrpc: "2.0", id: 1, result: { text: "日本語テスト" } });
  const frameTwo = encodeLspFrame({ jsonrpc: "2.0", id: 2, result: null });
  const combined = Buffer.concat([frameOne, frameTwo]);

  const decoder = new LspFrameDecoder();
  expect(decoder.push(combined.subarray(0, 12))).toStrictEqual([]);
  // Header complete, body still incomplete -> returns [] until remaining bytes arrive.
  expect(decoder.push(combined.subarray(12, 28))).toStrictEqual([]);
  expect(decoder.push(combined.subarray(28, frameOne.length + 5))).toStrictEqual([
    { jsonrpc: "2.0", id: 1, result: { text: "日本語テスト" } },
  ]);
  expect(decoder.push(combined.subarray(frameOne.length + 5))).toStrictEqual([
    { jsonrpc: "2.0", id: 2, result: null },
  ]);
});

it("skips headers missing Content-Length without hanging", () => {
  const decoder = new LspFrameDecoder();
  expect(decoder.push(Buffer.from("X-Custom: 1\r\n\r\n", "ascii"))).toStrictEqual([]);
  expect(decoder.push(encodeLspFrame({ ok: true }))).toStrictEqual([{ ok: true }]);
});
