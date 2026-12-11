// This TypeScript file is executed with Bun.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { createWorktree, formatWorktreeList, listWorktrees, removeWorktree } from "./worktree.ts";

const tempDirs: string[] = [];

function makeTempRepo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "pi-worktree-"));
  tempDirs.push(dir);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  writeFileSync(path.join(dir, "README.md"), "# repo\n");
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("creates, reuses, lists, and removes linked git worktrees cleanly", () => {
  const repo = makeTempRepo();
  const created = createWorktree(repo, { name: "feat-alpha" });
  expect(created.created).toBe(true);
  expect(created.branch).toBe("worktree/feat-alpha");
  expect(existsSync(created.path)).toBe(true);

  // Reusing an existing worktree returns created=false cleanly.
  const reused = createWorktree(repo, { name: "feat-alpha" });
  expect(reused.created).toBe(false);
  expect(reused.path).toBe(created.path);

  const listed = listWorktrees(repo);
  expect(listed).toHaveLength(2);
  const formatted = formatWorktreeList(listed);
  expect(formatted).toContain("[main]");
  expect(formatted).toContain("[linked]");
  expect(formatted).toContain("worktree/feat-alpha");

  // Removing without deleting branch, then re-attaching existing branch works.
  expect(removeWorktree(repo, { nameOrPath: "feat-alpha" })).toContain("Removed worktree");
  const reattached = createWorktree(repo, { name: "feat-alpha" });
  expect(reattached.created).toBe(true);

  // Dirty worktree requires force=true; deleteBranch cleans up branch too.
  writeFileSync(path.join(reattached.path, "dirty.txt"), "untracked\n");
  expect(() => removeWorktree(repo, { nameOrPath: "feat-alpha" })).toThrow();
  expect(
    removeWorktree(repo, { nameOrPath: "feat-alpha", force: true, deleteBranch: true }),
  ).toContain("Removed worktree");
});

it("deletes clean worktree branches with safe git branch -d when deleteBranch is set", () => {
  const repo = makeTempRepo();
  createWorktree(repo, { name: "feat-beta" });
  expect(removeWorktree(repo, { nameOrPath: "feat-beta", deleteBranch: true })).toContain(
    "Removed worktree",
  );
});

it("rejects invalid names, non-git directories, missing worktrees, and main worktree removal", () => {
  const nonGit = mkdtempSync(path.join(tmpdir(), "pi-wt-nongit-"));
  tempDirs.push(nonGit);
  expect(() => listWorktrees(nonGit)).toThrow(/not inside a git repository/u);

  const repo = makeTempRepo();
  expect(() => createWorktree(repo, { name: "../escape" })).toThrow(/Invalid worktree name/u);
  expect(() => removeWorktree(repo, { nameOrPath: "does-not-exist" })).toThrow(/was not found/u);
  expect(() => removeWorktree(repo, { nameOrPath: repo })).toThrow(/main git worktree/u);
});
