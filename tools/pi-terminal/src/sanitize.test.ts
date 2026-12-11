// This TypeScript file is executed with Bun.
import { Buffer } from "node:buffer";
import { expect, it } from "vitest";
import { boundTailUtf8, sliceNewestLines, stripAnsi } from "./sanitize.ts";

it("strips CSI, OSC, single escapes, and carriage returns", () => {
  const input = "\u001B]0;title\u0007\u001B[32mhello\u001B[0m\r\n\u001B=world\r";
  expect(stripAnsi(input)).toBe("hello\nworld");
});

it("bounds UTF-8 tail cleanly without corrupting multibyte characters", () => {
  const plain = "short";
  expect(boundTailUtf8(plain, 100)).toEqual({ text: "short", truncated: false });

  const jp = "あいうえおかきくけこさしすせそ";
  const bounded = boundTailUtf8(jp, 32);
  expect(bounded.truncated).toBe(true);
  expect(bounded.text.startsWith("[output truncated]\n")).toBe(true);
  expect(Buffer.byteLength(bounded.text, "utf8")).toBeLessThanOrEqual(32);
  expect(bounded.text.includes("\uFFFD")).toBe(false);

  const tiny = boundTailUtf8("0123456789abcdef", 6);
  expect(tiny.truncated).toBe(true);
  expect(tiny.text).toBe("abcdef");
});

it("slices newest-relative line pages with bounds", () => {
  const raw = "line0\nline1\nline2\nline3\nline4\n";
  expect(sliceNewestLines(raw, 0, 2)).toEqual({
    text: "line3\nline4",
    totalLines: 5,
    lineBegin: 3,
    lineEnd: 5,
    truncated: true,
  });
  expect(sliceNewestLines(raw, 2, 2)).toEqual({
    text: "line1\nline2",
    totalLines: 5,
    lineBegin: 1,
    lineEnd: 3,
    truncated: true,
  });
  expect(sliceNewestLines("", 0, 10)).toEqual({
    text: "",
    totalLines: 0,
    lineBegin: 0,
    lineEnd: 0,
    truncated: false,
  });
});
