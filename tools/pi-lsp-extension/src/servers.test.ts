// This TypeScript file is executed with Bun.
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { findBinaryOnPath, resolveServerForFile } from "./servers.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("resolves binaries from PATH and maps file extensions to language servers", () => {
  const binDir = mkdtempSync(path.join(tmpdir(), "pi-lsp-bin-"));
  tempDirs.push(binDir);
  const fakeTs = path.join(binDir, "typescript-language-server");
  writeFileSync(fakeTs, "#!/bin/sh\nexit 0\n");
  chmodSync(fakeTs, 0o755);

  expect(findBinaryOnPath("typescript-language-server", undefined)).toBeUndefined();
  expect(findBinaryOnPath("typescript-language-server", "")).toBeUndefined();
  expect(findBinaryOnPath("typescript-language-server", `${path.delimiter}${binDir}`)).toBe(fakeTs);
  expect(findBinaryOnPath("nonexistent-lsp-bin", binDir)).toBeUndefined();

  expect(
    resolveServerForFile("src/app.ts", (cmd) =>
      cmd === "typescript-language-server" ? fakeTs : undefined,
    ),
  ).toStrictEqual({
    id: "typescript",
    languageId: "typescript",
    command: fakeTs,
    args: ["--stdio"],
  });
  expect(
    resolveServerForFile("script.py", (cmd) =>
      cmd === "pyright-langserver" ? "/usr/bin/pyright-langserver" : undefined,
    ),
  ).toStrictEqual({
    id: "python",
    languageId: "python",
    command: "/usr/bin/pyright-langserver",
    args: ["--stdio"],
  });
  expect(resolveServerForFile("README.md", () => "/bin/true")).toBeUndefined();
  expect(resolveServerForFile("main.rs", () => undefined)).toBeUndefined();
  // Default PATH lookup runs cleanly without throwing.
  expect(resolveServerForFile("file.unknownext")).toBeUndefined();
  resolveServerForFile("app.ts");
});
