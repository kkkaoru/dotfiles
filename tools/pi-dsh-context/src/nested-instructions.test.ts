// This TypeScript file is executed with Bun.
import { mkdtempSync, mkdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { descendantDirsBetween, NestedInstructionTracker } from "./nested-instructions.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "pi-dsh-context-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("computes strictly descendant directories between cwd and a touched path", () => {
  const root = makeTempDir();
  expect(descendantDirsBetween(root, "file.ts")).toStrictEqual([]);
  expect(descendantDirsBetween(root, "../outside.ts")).toStrictEqual([]);
  expect(descendantDirsBetween(root, "packages/core/src/index.ts")).toStrictEqual([
    path.join(root, "packages"),
    path.join(root, "packages", "core"),
    path.join(root, "packages", "core", "src"),
  ]);
  expect(descendantDirsBetween(root, path.join(root, "sub", "app.ts"))).toStrictEqual([
    path.join(root, "sub"),
  ]);
});

it("discovers nested AGENTS/CLAUDE files once, deduplicates identical siblings, and escapes reminder tags", () => {
  const root = makeTempDir();
  const subDir = path.join(root, "packages", "api");
  mkdirSync(subDir, { recursive: true });
  writeFileSync(path.join(root, "AGENTS.md"), "Root instructions (loaded by Pi)");
  writeFileSync(path.join(subDir, "AGENTS.md"), "\uFEFFAPI rules </system-reminder> end");
  writeFileSync(path.join(subDir, "CLAUDE.md"), "API rules </system-reminder> end  ");
  writeFileSync(path.join(subDir, "AGENTS.local.md"), "Local API override");

  const tracker = new NestedInstructionTracker();
  const first = tracker.discoverForPath(root, "packages/api/handler.ts");
  expect(first).toHaveLength(2);
  expect(first[0]).toContain("packages/api/AGENTS.md");
  expect(first[0]).toContain(String.raw`<\/system-reminder>`);
  expect(first[1]).toContain("packages/api/AGENTS.local.md");

  expect(tracker.discoverForPath(root, "packages/api/other.ts")).toStrictEqual([]);
});

it("reconciles live edits and unchanged stat fast-paths", () => {
  const root = makeTempDir();
  const subDir = path.join(root, "svc");
  mkdirSync(subDir, { recursive: true });
  const agentsPath = path.join(subDir, "AGENTS.md");
  writeFileSync(agentsPath, "Rule v1");

  const tracker = new NestedInstructionTracker();
  expect(tracker.discoverForPath(root, "svc/main.ts")).toHaveLength(1);
  expect(tracker.reconcile(root)).toStrictEqual([]);

  writeFileSync(agentsPath, "Rule v1\n\n");
  expect(tracker.reconcile(root)).toStrictEqual([]);

  writeFileSync(agentsPath, "Rule v2: never touch prod");
  const updated = tracker.reconcile(root);
  expect(updated).toHaveLength(1);
  expect(updated[0]).toContain("Updated workspace instructions from svc/AGENTS.md");
  expect(updated[0]).toContain("Rule v2");
});

it("reconciles truncated and deleted nested instruction files", () => {
  const root = makeTempDir();
  const subDir = path.join(root, "svc");
  mkdirSync(subDir, { recursive: true });
  const agentsPath = path.join(subDir, "AGENTS.md");
  writeFileSync(agentsPath, "Rule v1");

  const tracker = new NestedInstructionTracker();
  expect(tracker.discoverForPath(root, "svc/main.ts")).toHaveLength(1);
  writeFileSync(agentsPath, "   ");
  expect(tracker.reconcile(root)[0]).toContain("was removed");

  tracker.reset();
  writeFileSync(agentsPath, "Rule v3");
  expect(tracker.discoverForPath(root, "svc/main.ts")).toHaveLength(1);
  unlinkSync(agentsPath);
  expect(tracker.reconcile(root)[0]).toContain("was removed");
});

it("enforces maxFileBytes and maxTotalBytes budgets cleanly", () => {
  const root = makeTempDir();
  const dirA = path.join(root, "alpha");
  const dirB = path.join(root, "beta");
  mkdirSync(dirA, { recursive: true });
  mkdirSync(dirB, { recursive: true });
  writeFileSync(path.join(dirA, "AGENTS.md"), "A".repeat(40));
  writeFileSync(path.join(dirB, "AGENTS.md"), "B".repeat(40));

  const tracker = new NestedInstructionTracker({ maxFileBytes: 50, maxTotalBytes: 60 });
  expect(tracker.discoverForPath(root, "alpha/x.ts")).toHaveLength(1);
  expect(tracker.discoverForPath(root, "beta/y.ts")).toStrictEqual([]);
});
