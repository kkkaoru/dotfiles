// This TypeScript file is executed with Bun.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";

const GIT_TIMEOUT_MS = 3000;
const GIT_MAX_BUFFER = 8 * 1024 * 1024;
const MAX_TRACKED_FILES = 500;
const MAX_HASH_BYTES = 2 * 1024 * 1024;
const MAX_DIFF_CHARS = 12_000;

export interface FileSnapshotEntry {
  readonly status: string;
  readonly fingerprint: string;
}

export type WorkspaceSnapshot = ReadonlyMap<string, FileSnapshotEntry>;

export interface TurnChangeSummary {
  readonly added: readonly string[];
  readonly modified: readonly string[];
  readonly deleted: readonly string[];
}

export interface GitRunner {
  readonly run: (cwd: string, args: readonly string[]) => string | undefined;
}

function defaultGitRun(cwd: string, args: readonly string[]): string | undefined {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      maxBuffer: GIT_MAX_BUFFER,
      stdio: ["ignore", "pipe", "ignore"],
      timeout: GIT_TIMEOUT_MS,
    });
  } catch {
    return undefined;
  }
}

const DEFAULT_GIT_RUNNER: GitRunner = { run: defaultGitRun };

function fingerprintFile(filePath: string): string {
  try {
    const stats = statSync(filePath);
    if (!stats.isFile()) {
      return "non-file";
    }
    if (stats.size <= MAX_HASH_BYTES) {
      return createHash("sha256").update(readFileSync(filePath)).digest("hex");
    }
    return `${String(stats.size)}:${String(stats.mtimeMs)}`;
  } catch {
    return "missing";
  }
}

function parsePorcelainZ(
  output: string,
): Array<{ readonly status: string; readonly filePath: string }> {
  const records = output.split("\0");
  const parsed: Array<{ readonly status: string; readonly filePath: string }> = [];
  let index = 0;
  while (index < records.length && parsed.length < MAX_TRACKED_FILES) {
    const entry = records[index] ?? "";
    index += 1;
    if (entry.length >= 4) {
      const status = entry.slice(0, 2);
      const filePath = entry.slice(3);
      if (status.includes("R") || status.includes("C")) {
        index += 1;
      }
      parsed.push({ status, filePath });
    }
  }
  return parsed;
}

/** Captures a bounded git working-tree snapshot (dirty + untracked files with content fingerprints). */
export function captureGitSnapshot(
  cwd: string,
  runner: GitRunner = DEFAULT_GIT_RUNNER,
): WorkspaceSnapshot | undefined {
  const root = runner.run(cwd, ["rev-parse", "--show-toplevel"])?.trim();
  if (root === undefined || root.length === 0) {
    return undefined;
  }
  const porcelain = runner.run(root, ["status", "--porcelain=v1", "-z", "-uall"]);
  if (porcelain === undefined) {
    return undefined;
  }
  const map = new Map<string, FileSnapshotEntry>();
  for (const { status, filePath } of parsePorcelainZ(porcelain)) {
    const absPath = path.join(root, filePath);
    const relFromCwd = path.relative(path.resolve(cwd), absPath);
    const displayPath =
      relFromCwd.length > 0 && !relFromCwd.startsWith("..") ? relFromCwd : filePath;
    map.set(displayPath, {
      status,
      fingerprint: status.includes("D") ? "deleted" : fingerprintFile(absPath),
    });
  }
  return map;
}

function isAddedStatus(status: string): boolean {
  return status === "??" || status.includes("A");
}

function isDeletedStatus(status: string): boolean {
  return status.includes("D");
}

function classifySnapshotDelta(
  prev: FileSnapshotEntry | undefined,
  entry: FileSnapshotEntry,
): "added" | "modified" | "deleted" | undefined {
  if (prev === undefined) {
    if (isDeletedStatus(entry.status)) {
      return "deleted";
    }
    return isAddedStatus(entry.status) ? "added" : "modified";
  }
  if (prev.fingerprint === entry.fingerprint && prev.status === entry.status) {
    return undefined;
  }
  return isDeletedStatus(entry.status) ? "deleted" : "modified";
}

/** Computes per-turn added, modified, and deleted paths from pre/post snapshots and tool touches. */
export function diffSnapshots(
  before: WorkspaceSnapshot | undefined,
  after: WorkspaceSnapshot | undefined,
  touchedPaths: ReadonlySet<string>,
): TurnChangeSummary {
  const buckets = {
    added: new Set<string>(),
    modified: new Set<string>(),
    deleted: new Set<string>(),
  };
  if (before !== undefined && after !== undefined) {
    for (const [filePath, entry] of after.entries()) {
      const bucket = classifySnapshotDelta(before.get(filePath), entry);
      if (bucket !== undefined) {
        buckets[bucket].add(filePath);
      }
    }
  } else {
    for (const filePath of touchedPaths) {
      buckets.modified.add(filePath);
    }
  }
  return {
    added: [...buckets.added].toSorted(),
    modified: [...buckets.modified].toSorted(),
    deleted: [...buckets.deleted].toSorted(),
  };
}

/** Formats a compact footer badge such as `Δ +2 ~1 -1`, or undefined when no files changed. */
export function formatStatusBadge(summary: TurnChangeSummary): string | undefined {
  const parts: string[] = [];
  if (summary.added.length > 0) {
    parts.push(`+${String(summary.added.length)}`);
  }
  if (summary.modified.length > 0) {
    parts.push(`~${String(summary.modified.length)}`);
  }
  if (summary.deleted.length > 0) {
    parts.push(`-${String(summary.deleted.length)}`);
  }
  return parts.length === 0 ? undefined : `Δ ${parts.join(" ")}`;
}

/** Formats a human-readable summary of changed files for `/changes`. */
export function formatChangesReport(label: string, summary: TurnChangeSummary): string {
  const lines: string[] = [];
  for (const filePath of summary.added) {
    lines.push(`A ${filePath}`);
  }
  for (const filePath of summary.modified) {
    lines.push(`M ${filePath}`);
  }
  for (const filePath of summary.deleted) {
    lines.push(`D ${filePath}`);
  }
  if (lines.length === 0) {
    return `${label}: no workspace file changes recorded.`;
  }
  return `${label} (${String(lines.length)} files):\n${lines.join("\n")}`;
}

/** Runs a bounded `git diff` for `/diff [path]`. */
export function readBoundedDiff(
  cwd: string,
  targetPath?: string,
  runner: GitRunner = DEFAULT_GIT_RUNNER,
): string {
  const args =
    targetPath !== undefined && targetPath.trim().length > 0
      ? ["diff", "--", targetPath.trim()]
      : ["diff"];
  const output = runner.run(cwd, args);
  if (output === undefined) {
    return "Not in a git repository or git diff failed.";
  }
  if (output.trim().length === 0) {
    return "No unstaged git diff.";
  }
  if (output.length <= MAX_DIFF_CHARS) {
    return output;
  }
  return `${output.slice(0, MAX_DIFF_CHARS)}\n\n[Diff truncated to ${String(MAX_DIFF_CHARS)} chars.]`;
}
