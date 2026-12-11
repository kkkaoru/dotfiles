// This TypeScript file is executed with Bun.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import worktreeExtension, { registerWorktreeExtension, type WorktreeHost } from "./index.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

interface ToolStub {
  readonly name: string;
  readonly exposure?: string;
  readonly execute: (
    id: string,
    params: Record<string, unknown>,
    signal: undefined,
    onUpdate: undefined,
    ctx: { cwd: string },
  ) => Promise<{ readonly content: readonly { readonly text: string }[] }>;
}

function makeTempRepo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "pi-wt-ext-"));
  tempDirs.push(dir);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  writeFileSync(path.join(dir, "README.md"), "# repo\n");
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
  return dir;
}

function setup() {
  const tools = new Map<string, ToolStub>();
  let cmdHandler: ((args: string, ctx: unknown) => Promise<void>) | undefined;
  registerWorktreeExtension({
    registerTool: (tool: ToolStub) => tools.set(tool.name, tool),
    registerCommand: (_name: string, options: { readonly handler: typeof cmdHandler }) => {
      cmdHandler = options.handler;
    },
  } as unknown as WorktreeHost);
  return {
    getTool: (name: string): ToolStub => {
      const tool = tools.get(name);
      if (tool === undefined) {
        throw new Error(`Missing tool ${name}`);
      }
      return tool;
    },
    tools,
    runCmd: async (args: string, cwd: string, notices: string[]) =>
      cmdHandler?.(args, { cwd, ui: { notify: (msg: string) => notices.push(msg) } }),
  };
}

it("registers deferred worktree tools and creates/lists/removes worktrees", async () => {
  const repo = makeTempRepo();
  const harness = setup();

  expect([...harness.tools.keys()]).toStrictEqual([
    "worktree_list",
    "worktree_create",
    "worktree_remove",
  ]);
  for (const tool of harness.tools.values()) {
    expect(tool.exposure).toBe("deferred");
  }

  const created = await harness
    .getTool("worktree_create")
    .execute("c1", { name: "iso-1", from: "HEAD" }, undefined, undefined, { cwd: repo });
  expect(created.content[0]?.text).toContain("Created linked worktree");

  const reused = await harness
    .getTool("worktree_create")
    .execute("c1b", { name: "iso-1" }, undefined, undefined, { cwd: repo });
  expect(reused.content[0]?.text).toContain("Reused linked worktree");

  const listed = await harness
    .getTool("worktree_list")
    .execute("c2", {}, undefined, undefined, { cwd: repo });
  expect(listed.content[0]?.text).toContain("worktree/iso-1");

  const removed = await harness
    .getTool("worktree_remove")
    .execute("c3", { nameOrPath: "iso-1" }, undefined, undefined, { cwd: repo });
  expect(removed.content[0]?.text).toContain("Removed worktree");

  await harness
    .getTool("worktree_create")
    .execute("c4", { name: "iso-1" }, undefined, undefined, { cwd: repo });
  const forced = await harness
    .getTool("worktree_remove")
    .execute("c5", { nameOrPath: "iso-1", force: true, deleteBranch: true }, undefined, undefined, {
      cwd: repo,
    });
  expect(forced.content[0]?.text).toContain("Removed worktree");
});

it("handles /worktree subcommands and default export wiring", async () => {
  const repo = makeTempRepo();
  const harness = setup();
  const notices: string[] = [];

  await harness.runCmd("create cmd-wt HEAD", repo, notices);
  expect(notices.at(-1)).toContain("Created worktree");
  await harness.runCmd("create cmd-wt", repo, notices);
  expect(notices.at(-1)).toContain("Reused worktree");
  await harness.runCmd("list", repo, notices);
  expect(notices.at(-1)).toContain("worktree/cmd-wt");
  await harness.runCmd("remove cmd-wt", repo, notices);
  expect(notices.at(-1)).toContain("Removed worktree");
  await harness.runCmd("invalid", repo, notices);
  expect(notices.at(-1)).toContain("Usage:");

  const registerTool = vi.fn();
  const registerCommand = vi.fn();
  worktreeExtension({ registerTool, registerCommand } as unknown as Parameters<
    typeof worktreeExtension
  >[0]);
  expect(registerTool).toHaveBeenCalledTimes(3);
  expect(registerCommand).toHaveBeenCalledTimes(1);
});
