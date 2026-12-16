import { expect, it } from "vitest";
import { DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS, resolveSource, subCallAllowance } from "./options.ts";

it("adds the default timeout line when the source has none", () => {
  const resolved = resolveSource("return tools.read({ path: 'a' });");
  expect(resolved.timeoutMs).toBe(DEFAULT_TIMEOUT_MS);
  expect(resolved.code).toBe(
    "// @options: {\"timeout_ms\":120000}\nreturn tools.read({ path: 'a' });",
  );
});

it("keeps max_output_tokens and an explicit timeout under the cap", () => {
  const resolved = resolveSource(
    '// @options: {"max_output_tokens": 500, "timeout_ms": 30000}\ntext("hi");',
  );
  expect(resolved.timeoutMs).toBe(30_000);
  expect(resolved.code).toBe(
    '// @options: {"max_output_tokens":500,"timeout_ms":30000}\ntext("hi");',
  );
});

it("adds a missing timeout next to max_output_tokens", () => {
  const resolved = resolveSource('// @options: {"max_output_tokens": 500}\ntext("hi");');
  expect(resolved.timeoutMs).toBe(DEFAULT_TIMEOUT_MS);
  expect(resolved.code).toBe(
    '// @options: {"max_output_tokens":500,"timeout_ms":120000}\ntext("hi");',
  );
});

it("caps a timeout above maxTimeoutMs", () => {
  const resolved = resolveSource('// @options: {"timeout_ms": 900000}\ntext("hi");');
  expect(resolved.timeoutMs).toBe(MAX_TIMEOUT_MS);
  expect(resolved.code).toBe('// @options: {"timeout_ms":600000}\ntext("hi");');
});

it("preserves a CRLF options line separator", () => {
  const resolved = resolveSource('// @options: {"timeout_ms": 30000}\r\ntext("hi");');
  expect(resolved.timeoutMs).toBe(30_000);
  expect(resolved.code).toBe('// @options: {"timeout_ms":30000}\r\ntext("hi");');
});

it.each([
  "   ",
  '// @options: {"timeout_ms": 30000}',
  "// @options: {bad json}\ntext(1);",
  "// @options: []\ntext(1);",
  "// @options: null\ntext(1);",
  "// @options: {}\ntext(1);",
  '// @options: {"unknown": 1}\ntext(1);',
  '// @options: {"max_output_tokens": -1}\ntext(1);',
  '// @options: {"max_output_tokens": "5"}\ntext(1);',
  '// @options: {"timeout_ms": 0}\ntext(1);',
  '// @options: {"timeout_ms": -5}\ntext(1);',
  '// @options: {"timeout_ms": 1.5}\ntext(1);',
  '// @options: {"timeout_ms": "100"}\ntext(1);',
])("leaves invalid or empty sources untouched: %j", (code) => {
  const resolved = resolveSource(code);
  expect(resolved.code).toBe(code);
  expect(resolved.timeoutMs).toBe(DEFAULT_TIMEOUT_MS);
});

it("computes the timeout-based call allowance", () => {
  expect(subCallAllowance(DEFAULT_TIMEOUT_MS, 1024)).toBe(2048);
  expect(subCallAllowance(30_000, 1024)).toBe(512);
  expect(subCallAllowance(1_000, 1024)).toBe(17);
});
