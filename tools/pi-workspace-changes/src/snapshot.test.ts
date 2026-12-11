// This TypeScript file is executed with Bun.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  captureGitSnapshot,
  diffSnapshots,
  formatChangesReport,
  formatStatusBadge,
  readBoundedDiff,
} from "./snapshot.ts";

const tempDirs: string[] = [];

function makeTempRepo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "pi-ws-changes-"));
  tempDirs.push(dir);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  writeFileSync(path.join(dir, "tracked.txt"), "v1\n");
  writeFileSync(path.join(dir, "to-delete.txt"), "bye\n");
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("detects per-turn added, modified, and deleted files in a real git repo", () => {
  const repo = makeTempRepo();
  const before = captureGitSnapshot(repo);
  expect(before).toBeDefined();

  writeFileSync(path.join(repo, "added.txt"), "hello\n");
  writeFileSync(path.join(repo, "tracked.txt"), "v2\n");
  unlinkSync(path.join(repo, "to-delete.txt"));

  const after = captureGitSnapshot(repo);
  const delta = diffSnapshots(before, after, new Set());
  expect(delta).toStrictEqual({
    added: ["added.txt"],
    modified: ["tracked.txt"],
    deleted: ["to-delete.txt"],
  });
  expect(formatStatusBadge(delta)).toBe("Δ +1 ~1 -1");
  expect(formatChangesReport("Turn", delta)).toContain("A added.txt");
  expect(formatChangesReport("Turn", delta)).toContain("M tracked.txt");
  expect(formatChangesReport("Turn", delta)).toContain("D to-delete.txt");

  // Second edit to already-modified file is still caught via SHA-256 fingerprint change.
  writeFileSync(path.join(repo, "tracked.txt"), "v3\n");
  const afterSecond = captureGitSnapshot(repo);
  expect(diffSnapshots(after, afterSecond, new Set())).toStrictEqual({
    added: [],
    modified: ["tracked.txt"],
    deleted: [],
  });

  // Real git diff returns unified diff output, and deleting a modified file marks it deleted.
  expect(readBoundedDiff(repo, "tracked.txt")).toContain("+v3");
  unlinkSync(path.join(repo, "tracked.txt"));
  const afterDelete = captureGitSnapshot(repo);
  expect(diffSnapshots(afterSecond, afterDelete, new Set())).toStrictEqual({
    added: [],
    modified: [],
    deleted: ["tracked.txt"],
  });
});

it("falls back to non-git touched paths and handles renames, empty diffs, and truncation", () => {
  const nonGitDir = mkdtempSync(path.join(tmpdir(), "pi-ws-nongit-"));
  tempDirs.push(nonGitDir);
  expect(captureGitSnapshot(nonGitDir)).toBeUndefined();

  const fallback = diffSnapshots(undefined, undefined, new Set(["notes.md"]));
  expect(fallback).toStrictEqual({ added: [], modified: ["notes.md"], deleted: [] });
  expect(formatStatusBadge({ added: [], modified: [], deleted: [] })).toBeUndefined();
  expect(formatChangesReport("Turn", { added: [], modified: [], deleted: [] })).toContain(
    "no workspace file changes",
  );

  // Rename entry in porcelain -z output skips original path token cleanly.
  const mockSnap = captureGitSnapshot(nonGitDir, {
    run: (_cwd, args) => (args[0] === "rev-parse" ? nonGitDir : "R  new.ts\0old.ts\0?? extra.ts\0"),
  });
  expect(mockSnap?.has("new.ts")).toBe(true);
  expect(mockSnap?.has("extra.ts")).toBe(true);

  expect(
    captureGitSnapshot(nonGitDir, {
      run: (_cwd, args) => (args[0] === "rev-parse" ? nonGitDir : undefined),
    }),
  ).toBeUndefined();
  expect(readBoundedDiff(nonGitDir, undefined, { run: () => undefined })).toContain("Not in a git");
  expect(readBoundedDiff(nonGitDir, undefined, { run: () => "   " })).toContain("No unstaged");
  expect(readBoundedDiff(nonGitDir, undefined, { run: () => "x".repeat(13_000) })).toContain(
    "Diff truncated",
  );
});
