// This TypeScript file is executed with Bun.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { ObservedFileGate } from "./gate.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "pi-fs-guard-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("blocks unread edits and overwrites, allows new file creation, and passes after read", () => {
  const root = makeTempDir();
  const existing = path.join(root, "app.ts");
  writeFileSync(existing, "export const count = 1;\n");

  const gate = new ObservedFileGate();
  // Unread edit and overwrite are blocked.
  expect(gate.checkEdit(root, "app.ts")).toStrictEqual({
    ok: false,
    reason: 'Read "app.ts" first before editing it.',
  });
  expect(gate.checkWrite(root, "@app.ts")).toStrictEqual({
    ok: false,
    reason: 'File "@app.ts" already exists; read it first before overwriting it with write.',
  });

  // Non-existent files pass write (create) and pass edit (let Pi return ENOENT).
  expect(gate.checkWrite(root, "brand-new.ts")).toStrictEqual({ ok: true });
  expect(gate.checkEdit(root, "missing.ts")).toStrictEqual({ ok: true });

  // After observing via read, edit and write pass cleanly.
  gate.observe(root, "app.ts");
  expect(gate.checkEdit(root, existing)).toStrictEqual({ ok: true });
  expect(gate.checkWrite(root, "app.ts")).toStrictEqual({ ok: true });
});

it("detects external modifications via CAS content hash and resets cleanly", () => {
  const root = makeTempDir();
  const filePath = path.join(root, "config.ts");
  writeFileSync(filePath, "export const v = 1;\n");

  const gate = new ObservedFileGate();
  gate.observe(root, "config.ts");

  // External change of identical length is caught by SHA-256 hash.
  writeFileSync(filePath, "export const v = 2;\n");
  expect(gate.checkEdit(root, "config.ts")).toStrictEqual({
    ok: false,
    reason:
      '"config.ts" was modified externally since you last read it. Re-read it before editing.',
  });
  expect(gate.checkWrite(root, "config.ts")).toStrictEqual({
    ok: false,
    reason:
      '"config.ts" was modified externally since you last read it. Re-read it before overwriting.',
  });

  // External change of different length is also caught.
  writeFileSync(filePath, "export const v = 200;\n");
  expect(gate.checkEdit(root, "config.ts").ok).toBe(false);

  // Re-reading refreshes the observed version and allows editing again.
  gate.observe(root, "config.ts");
  expect(gate.checkEdit(root, "config.ts")).toStrictEqual({ ok: true });

  // Reset drops all observations; observing directories is safely ignored.
  const dirPath = path.join(root, "subdir");
  mkdirSync(dirPath);
  gate.observe(root, "subdir");
  gate.reset();
  expect(gate.checkEdit(root, "config.ts").ok).toBe(false);

  // Files above maxHashBytes fall back cleanly to size + mtimeMs comparison.
  const largeGate = new ObservedFileGate({ maxHashBytes: 4 });
  largeGate.observe(root, "config.ts");
  expect(largeGate.checkEdit(root, "config.ts")).toStrictEqual({ ok: true });
});
