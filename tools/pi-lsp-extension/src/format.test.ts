// This TypeScript file is executed with Bun.
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { formatHoverResult, formatLocationsResult } from "./format.ts";

it("formats Location, LocationLink, empty, and truncated location lists with 1-based positions", () => {
  const cwd = path.resolve("/tmp/workspace");
  const fileUri = pathToFileURL(path.join(cwd, "src", "app.ts")).href;
  const outsideUri = pathToFileURL(path.resolve("/tmp/other/lib.ts")).href;

  expect(formatLocationsResult(null, cwd)).toBe("No locations found.");
  expect(formatLocationsResult([null, { uri: 123 }], cwd)).toBe("No locations found.");
  expect(
    formatLocationsResult({ uri: fileUri, range: { start: { line: 9, character: 4 } } }, cwd),
  ).toBe("src/app.ts:10:5");

  expect(
    formatLocationsResult(
      [
        {
          targetUri: outsideUri,
          targetSelectionRange: { start: { line: 0, character: 0 } },
        },
        { uri: "untitled:buf", range: { start: { line: 1, character: 2 } } },
      ],
      cwd,
    ),
  ).toBe(`${path.resolve("/tmp/other/lib.ts")}:1:1\nuntitled:buf:2:3`);

  const many = Array.from({ length: 55 }, (_unused, index) => ({
    uri: fileUri,
    range: { start: { line: index, character: 0 } },
  }));
  const formattedMany = formatLocationsResult(many, cwd);
  expect(formattedMany).toContain("5 more locations omitted");
});

it("formats MarkupContent, MarkedString, arrays, empty, and oversized hover results", () => {
  expect(formatHoverResult(null)).toBe("No hover information available.");
  expect(formatHoverResult({ contents: [] })).toBe("No hover information available.");
  expect(
    formatHoverResult({ contents: { kind: "markdown", value: "**fn** add(a: number)" } }),
  ).toBe("**fn** add(a: number)");
  expect(
    formatHoverResult({
      contents: ["Plain docs", { language: "ts", value: "const x: number" }, 42],
    }),
  ).toBe("Plain docs\n\n```ts\nconst x: number\n```");

  const huge = formatHoverResult({ contents: "x".repeat(13_000) });
  expect(huge).toContain("LSP output truncated to 12000 chars.");
});
