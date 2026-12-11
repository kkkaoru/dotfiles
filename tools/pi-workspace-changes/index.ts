// This TypeScript file is executed with Bun.
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  ToolResultEvent,
} from "@earendil-works/pi-coding-agent";
import {
  captureGitSnapshot,
  diffSnapshots,
  formatChangesReport,
  formatStatusBadge,
  readBoundedDiff,
  type GitRunner,
  type TurnChangeSummary,
  type WorkspaceSnapshot,
} from "./src/snapshot.ts";

const STATUS_KEY = "pi-workspace-changes";
const WRITE_TOOLS = new Set(["write", "edit", "str_replace_editor"]);
const EMPTY_SUMMARY: TurnChangeSummary = { added: [], modified: [], deleted: [] };

export type WorkspaceChangesHost = Pick<ExtensionAPI, "on" | "registerCommand">;

export interface WorkspaceChangesOptions {
  readonly runner?: GitRunner;
}

function mergeSummary(base: TurnChangeSummary, delta: TurnChangeSummary): TurnChangeSummary {
  return {
    added: [...new Set([...base.added, ...delta.added])].toSorted(),
    modified: [...new Set([...base.modified, ...delta.modified])].toSorted(),
    deleted: [...new Set([...base.deleted, ...delta.deleted])].toSorted(),
  };
}

function touchedPathOf(event: ToolResultEvent): string | undefined {
  if (event.isError || !WRITE_TOOLS.has(event.toolName)) {
    return undefined;
  }
  if (event.toolName === "str_replace_editor" && event.input["command"] === "view") {
    return undefined;
  }
  const { path: rawPath } = event.input;
  return typeof rawPath === "string" && rawPath.trim().length > 0 ? rawPath.trim() : undefined;
}

/**
 * Per-turn workspace file change tracker ported from deepseek-harness `workspace-changes`.
 * Adds zero model tools; snapshots git state on `agent_start`/`agent_end`, tracks non-git
 * file edits, updates the footer badge (`Δ +A ~M -D`), and provides `/changes` and `/diff`.
 */
export function registerWorkspaceChanges(
  pi: WorkspaceChangesHost,
  options: WorkspaceChangesOptions = {},
): void {
  let turnStartSnapshot: WorkspaceSnapshot | undefined = undefined;
  const turnTouched = new Set<string>();
  let lastTurnSummary: TurnChangeSummary = EMPTY_SUMMARY;
  let sessionSummary: TurnChangeSummary = EMPTY_SUMMARY;

  const reset = (ctx?: Pick<ExtensionContext, "ui">): void => {
    turnStartSnapshot = undefined;
    turnTouched.clear();
    lastTurnSummary = EMPTY_SUMMARY;
    sessionSummary = EMPTY_SUMMARY;
    ctx?.ui.setStatus(STATUS_KEY, undefined);
  };

  pi.on("session_start", (_event, ctx) => reset(ctx));
  pi.on("session_tree", (_event, ctx) => reset(ctx));
  pi.on("session_shutdown", () => reset());

  pi.on("agent_start", (_event, ctx) => {
    turnTouched.clear();
    turnStartSnapshot = captureGitSnapshot(ctx.cwd, options.runner);
  });

  pi.on("tool_result", (event: ToolResultEvent) => {
    const touched = touchedPathOf(event);
    if (touched !== undefined) {
      turnTouched.add(touched);
    }
  });

  pi.on("agent_end", (_event, ctx) => {
    const afterSnapshot = captureGitSnapshot(ctx.cwd, options.runner);
    lastTurnSummary = diffSnapshots(turnStartSnapshot, afterSnapshot, turnTouched);
    sessionSummary = mergeSummary(sessionSummary, lastTurnSummary);
    ctx.ui.setStatus(STATUS_KEY, formatStatusBadge(lastTurnSummary));
    turnStartSnapshot = undefined;
    turnTouched.clear();
  });

  pi.registerCommand("changes", {
    description: "Show files changed in the last agent turn and this session",
    async handler(_args: string, ctx: ExtensionCommandContext): Promise<void> {
      const report = [
        formatChangesReport("Last turn", lastTurnSummary),
        formatChangesReport("Session total", sessionSummary),
      ].join("\n\n");
      ctx.ui.notify(report, "info");
    },
  });

  pi.registerCommand("diff", {
    description: "Show bounded unstaged git diff: /diff [path]",
    async handler(args: string, ctx: ExtensionCommandContext): Promise<void> {
      ctx.ui.notify(readBoundedDiff(ctx.cwd, args, options.runner), "info");
    },
  });
}

export default function workspaceChanges(pi: ExtensionAPI): void {
  registerWorkspaceChanges(pi);
}
