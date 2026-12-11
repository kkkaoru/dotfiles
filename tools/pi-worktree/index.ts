// This TypeScript file is executed with Bun.
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  createWorktree,
  formatWorktreeList,
  listWorktrees,
  removeWorktree,
} from "./src/worktree.ts";

const EmptySchema = Type.Object({});
const CreateSchema = Type.Object({
  name: Type.String({ description: "Short slug name for the linked worktree (e.g. fix-auth)." }),
  from: Type.Optional(
    Type.String({ description: "Optional git ref/branch to branch from (defaults to HEAD)." }),
  ),
});
const RemoveSchema = Type.Object({
  nameOrPath: Type.String({ description: "Worktree name, branch, or path to remove." }),
  force: Type.Optional(
    Type.Boolean({ description: "Force removal even with uncommitted changes (default false)." }),
  ),
  deleteBranch: Type.Optional(
    Type.Boolean({ description: "Also delete the worktree branch after removal (default false)." }),
  ),
});

export type WorktreeHost = Pick<ExtensionAPI, "registerCommand" | "registerTool">;

function handleWorktreeCommand(args: string, ctx: ExtensionCommandContext): string {
  const [sub = "list", name, extra] = args
    .trim()
    .split(/\s+/u)
    .filter((token) => token.length > 0);
  if (sub === "list") {
    return formatWorktreeList(listWorktrees(ctx.cwd));
  }
  if (sub === "create" && name !== undefined) {
    const result = createWorktree(ctx.cwd, {
      name,
      ...(extra === undefined ? {} : { from: extra }),
    });
    return `${result.created ? "Created" : "Reused"} worktree ${result.path} (branch: ${result.branch}).`;
  }
  if (sub === "remove" && name !== undefined) {
    return removeWorktree(ctx.cwd, { nameOrPath: name, force: extra === "--force" });
  }
  return "Usage: /worktree [list | create <name> [from] | remove <name> [--force]]";
}

/**
 * Registers deferred git worktree isolation tools (`worktree_list`, `worktree_create`,
 * `worktree_remove`) and `/worktree`, ported from deepseek-harness `tool-worktree`.
 */
export function registerWorktreeExtension(pi: WorktreeHost): void {
  pi.registerTool({
    name: "worktree_list",
    label: "worktree_list",
    description: "List linked git worktrees for the current repository.",
    exposure: "deferred",
    executionMode: "parallel",
    parameters: EmptySchema,
    async execute(_id, _params, _signal, _onUpdate, ctx) {
      const entries = listWorktrees(ctx.cwd);
      return { content: [{ type: "text", text: formatWorktreeList(entries) }], details: entries };
    },
  });

  pi.registerTool({
    name: "worktree_create",
    label: "worktree_create",
    description:
      "Create or reuse an isolated linked git worktree under .worktrees/<name> without fetching or touching uncommitted files in the main checkout.",
    exposure: "deferred",
    parameters: CreateSchema,
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const result = createWorktree(ctx.cwd, {
        name: params.name,
        ...(params.from === undefined ? {} : { from: params.from }),
      });
      const text = `${result.created ? "Created" : "Reused"} linked worktree at ${result.path} (branch: ${result.branch}). Use this path for isolated read/edit/bash or subagent work.`;
      return { content: [{ type: "text", text }], details: result };
    },
  });

  pi.registerTool({
    name: "worktree_remove",
    label: "worktree_remove",
    description:
      "Remove a linked git worktree cleanly (refuses removing the main worktree or dirty worktrees unless force is true).",
    exposure: "deferred",
    parameters: RemoveSchema,
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const text = removeWorktree(ctx.cwd, {
        nameOrPath: params.nameOrPath,
        ...(params.force === undefined ? {} : { force: params.force }),
        ...(params.deleteBranch === undefined ? {} : { deleteBranch: params.deleteBranch }),
      });
      return { content: [{ type: "text", text }], details: { removed: params.nameOrPath } };
    },
  });

  pi.registerCommand("worktree", {
    description: "Manage linked git worktrees: /worktree [list|create <name> [from]|remove <name>]",
    async handler(args: string, ctx: ExtensionCommandContext): Promise<void> {
      ctx.ui.notify(handleWorktreeCommand(args, ctx), "info");
    },
  });
}

export default function worktreeExtension(pi: ExtensionAPI): void {
  registerWorktreeExtension(pi);
}
