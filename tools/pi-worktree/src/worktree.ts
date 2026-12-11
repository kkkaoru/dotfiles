// This TypeScript file is executed with Bun.
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync } from "node:fs";
import path from "node:path";

const GIT_TIMEOUT_MS = 10_000;
const SLUG_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/iu;

export interface WorktreeEntry {
  readonly path: string;
  readonly head: string;
  readonly branch: string;
  readonly isMain: boolean;
}

export interface CreateWorktreeResult {
  readonly path: string;
  readonly branch: string;
  readonly created: boolean;
}

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: GIT_TIMEOUT_MS,
  }).trim();
}

function canonicalPath(filePath: string): string {
  const resolved = path.resolve(filePath);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function repoRootOf(cwd: string): string {
  try {
    return runGit(cwd, ["rev-parse", "--show-toplevel"]);
  } catch {
    throw new Error(`"${cwd}" is not inside a git repository.`);
  }
}

function validateName(rawName: string): string {
  const trimmed = rawName.trim();
  if (!SLUG_PATTERN.test(trimmed) || trimmed.includes("..")) {
    throw new Error(
      `Invalid worktree name "${rawName}". Use 1-64 characters of letters, digits, ".", "_", or "-".`,
    );
  }
  return trimmed;
}

function parsePorcelainBlock(block: string, index: number): WorktreeEntry {
  let wtPath = "";
  let head = "";
  let branch = "(detached)";
  for (const line of block.split(/\r?\n/u)) {
    if (line.startsWith("worktree ")) {
      wtPath = line.slice("worktree ".length).trim();
    } else if (line.startsWith("HEAD ")) {
      head = line.slice("HEAD ".length).trim();
    } else if (line.startsWith("branch ")) {
      branch = line
        .slice("branch ".length)
        .replace(/^refs\/heads\//u, "")
        .trim();
    }
  }
  return { path: wtPath, head, branch, isMain: index === 0 };
}

/** Lists all worktrees attached to the git repository containing `cwd`. */
export function listWorktrees(cwd: string): WorktreeEntry[] {
  const root = repoRootOf(cwd);
  const output = runGit(root, ["worktree", "list", "--porcelain"]);
  const blocks = output.split(/\r?\n\r?\n/u).filter((chunk) => chunk.includes("worktree "));
  return blocks.map((block, index) => parsePorcelainBlock(block, index));
}

function mainWorktreeRoot(cwd: string): string {
  const commonDir = runGit(repoRootOf(cwd), [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  return path.dirname(commonDir);
}

function branchExists(repoRoot: string, branch: string): boolean {
  try {
    runGit(repoRoot, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Creates (or reuses) a linked git worktree under `<main-repo>/.worktrees/<name>` with zero
 * network fetch. Uncommitted changes in the source checkout remain untouched.
 */
export function createWorktree(
  cwd: string,
  options: { readonly name: string; readonly from?: string },
): CreateWorktreeResult {
  const name = validateName(options.name);
  const mainRoot = mainWorktreeRoot(cwd);
  const worktreesDir = path.join(mainRoot, ".worktrees");
  const targetPath = path.join(worktreesDir, name);
  const existing = listWorktrees(mainRoot).find(
    (entry) => canonicalPath(entry.path) === canonicalPath(targetPath),
  );
  if (existing !== undefined) {
    return { path: existing.path, branch: existing.branch, created: false };
  }
  mkdirSync(worktreesDir, { recursive: true });
  const branch = `worktree/${name}`;
  if (branchExists(mainRoot, branch)) {
    runGit(mainRoot, ["worktree", "add", targetPath, branch]);
  } else {
    const trimmedFrom = options.from?.trim() ?? "";
    const startPoint = trimmedFrom.length > 0 ? trimmedFrom : "HEAD";
    runGit(mainRoot, ["worktree", "add", "-b", branch, targetPath, startPoint]);
  }
  return { path: targetPath, branch, created: true };
}

/** Safely removes a linked worktree (never removes the main worktree). */
export function removeWorktree(
  cwd: string,
  options: {
    readonly nameOrPath: string;
    readonly force?: boolean;
    readonly deleteBranch?: boolean;
  },
): string {
  const mainRoot = mainWorktreeRoot(cwd);
  const entries = listWorktrees(mainRoot);
  const trimmed = options.nameOrPath.trim();
  const byPath = canonicalPath(trimmed);
  const expectedSubdir = canonicalPath(path.join(mainRoot, ".worktrees", trimmed));
  const target = entries.find(
    (entry) =>
      canonicalPath(entry.path) === byPath ||
      canonicalPath(entry.path) === expectedSubdir ||
      entry.branch === trimmed ||
      entry.branch === `worktree/${trimmed}`,
  );
  if (target === undefined) {
    throw new Error(`Worktree "${options.nameOrPath}" was not found.`);
  }
  if (target.isMain) {
    throw new Error("Refusing to remove the main git worktree.");
  }
  const removeArgs =
    options.force === true
      ? ["worktree", "remove", "--force", target.path]
      : ["worktree", "remove", target.path];
  runGit(mainRoot, removeArgs);
  if (options.deleteBranch === true && target.branch !== "(detached)") {
    runGit(mainRoot, ["branch", options.force === true ? "-D" : "-d", target.branch]);
  }
  return `Removed worktree ${target.path} (${target.branch}).`;
}

export function formatWorktreeList(entries: readonly WorktreeEntry[]): string {
  return entries
    .map(
      (entry) =>
        `${entry.isMain ? "[main]" : "[linked]"} ${entry.path} (${entry.branch} @ ${entry.head.slice(0, 8)})`,
    )
    .join("\n");
}
