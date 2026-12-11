// This TypeScript file is executed with Bun.
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";

const PRIMARY_CANDIDATES: readonly string[] = ["AGENTS.override.md", "AGENTS.md", "CLAUDE.md"];
const LOCAL_CANDIDATES: readonly string[] = ["AGENTS.local.md", "CLAUDE.local.md"];
const CANDIDATE_GROUPS: readonly (readonly string[])[] = [PRIMARY_CANDIDATES, LOCAL_CANDIDATES];
const DEFAULT_MAX_TOTAL_BYTES = 65_536;
const DEFAULT_MAX_FILE_BYTES = 1_048_576;

export interface NestedInstructionsOptions {
  readonly maxTotalBytes?: number;
  readonly maxFileBytes?: number;
}

interface LoadedInstruction {
  readonly path: string;
  readonly mtimeMs: number;
  readonly size: number;
  readonly digest: string;
  readonly bytes: number;
}

function sha256Trimmed(content: string): string {
  return createHash("sha256").update(content.trim()).digest("hex");
}

function stripBom(text: string): string {
  return text.startsWith("\uFEFF") ? text.slice(1) : text;
}

/**
 * Returns every descendant directory strictly below `cwd` down to `targetDir`, ordered parent-first.
 * Ancestor directories and `cwd` itself are excluded because Pi's built-in resource loader already
 * loads them into the system prompt at session start.
 */
export function descendantDirsBetween(cwd: string, touchedPath: string): readonly string[] {
  const root = path.resolve(cwd);
  const absoluteTarget = path.isAbsolute(touchedPath)
    ? path.resolve(touchedPath)
    : path.resolve(root, touchedPath);
  const targetDir = path.dirname(absoluteTarget);
  const rel = path.relative(root, targetDir);
  if (rel.length === 0 || rel === "." || rel.startsWith("..") || path.isAbsolute(rel)) {
    return [];
  }
  const parts = rel.split(/[\\/]+/u).filter((segment) => segment.length > 0);
  const dirs: string[] = [];
  let cursor = root;
  for (const part of parts) {
    cursor = path.join(cursor, part);
    dirs.push(cursor);
  }
  return dirs;
}

function safeStatFile(
  filePath: string,
): { readonly mtimeMs: number; readonly size: number } | undefined {
  try {
    const stats = statSync(filePath);
    return stats.isFile() ? { mtimeMs: stats.mtimeMs, size: stats.size } : undefined;
  } catch {
    return undefined;
  }
}

function readInstructionFile(
  filePath: string,
  maxFileBytes: number,
): { readonly content: string; readonly mtimeMs: number; readonly size: number } | undefined {
  const stats = safeStatFile(filePath);
  if (stats === undefined || stats.size === 0 || stats.size > maxFileBytes) {
    return undefined;
  }
  try {
    const content = stripBom(readFileSync(filePath, "utf8"));
    return content.trim().length > 0
      ? { content, mtimeMs: stats.mtimeMs, size: stats.size }
      : undefined;
  } catch {
    return undefined;
  }
}

function escapeReminderTag(text: string): string {
  return text.replaceAll(/<\/system-reminder>/giu, String.raw`<\/system-reminder>`);
}

function formatAddedReminder(relPath: string, content: string): string {
  return `<system-reminder>\nNested workspace instructions loaded from ${relPath}:\n\n${escapeReminderTag(content.trim())}\n</system-reminder>`;
}

function formatUpdatedReminder(relPath: string, content: string): string {
  return `<system-reminder>\nUpdated workspace instructions from ${relPath} (supersedes earlier version):\n\n${escapeReminderTag(content.trim())}\n</system-reminder>`;
}

function formatRemovedReminder(relPath: string): string {
  return `<system-reminder>\nWorkspace instructions file ${relPath} was removed and no longer applies.\n</system-reminder>`;
}

/**
 * Discovers nested subdirectory `AGENTS.md`/`CLAUDE.md` files on file touch and reconciles live
 * edits or deletions via mtime/size stat fast-paths.
 */
export class NestedInstructionTracker {
  readonly #maxTotalBytes: number;
  readonly #maxFileBytes: number;
  readonly #loaded = new Map<string, LoadedInstruction>();
  readonly #scannedDirs = new Set<string>();
  #totalBytes = 0;

  constructor(options: NestedInstructionsOptions = {}) {
    this.#maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
    this.#maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  }

  reset(): void {
    this.#loaded.clear();
    this.#scannedDirs.clear();
    this.#totalBytes = 0;
  }

  /** Discovers unseen nested instruction files along `cwd -> dirname(touchedPath)`. */
  discoverForPath(cwd: string, touchedPath: string): readonly string[] {
    const reminders: string[] = [];
    for (const dir of descendantDirsBetween(cwd, touchedPath)) {
      if (!this.#scannedDirs.has(dir)) {
        this.#scannedDirs.add(dir);
        reminders.push(...this.#loadDirectory(cwd, dir));
      }
    }
    return reminders;
  }

  /** Stat-checks previously loaded nested instruction files and returns update/removal deltas. */
  reconcile(cwd: string): readonly string[] {
    const reminders: string[] = [];
    for (const [filePath, entry] of this.#loaded.entries()) {
      const reminder = this.#reconcileEntry(cwd, filePath, entry);
      if (reminder !== undefined) {
        reminders.push(reminder);
      }
    }
    return reminders;
  }

  #loadDirectory(cwd: string, dir: string): readonly string[] {
    const reminders: string[] = [];
    for (const group of CANDIDATE_GROUPS) {
      const groupDigests = new Set<string>();
      for (const filename of group) {
        const reminder = this.#tryLoadCandidate(cwd, path.join(dir, filename), groupDigests);
        if (reminder !== undefined) {
          reminders.push(reminder);
        }
      }
    }
    return reminders;
  }

  #tryLoadCandidate(cwd: string, filePath: string, groupDigests: Set<string>): string | undefined {
    if (this.#loaded.has(filePath)) {
      return undefined;
    }
    const file = readInstructionFile(filePath, this.#maxFileBytes);
    if (file === undefined) {
      return undefined;
    }
    const digest = sha256Trimmed(file.content);
    if (groupDigests.has(digest)) {
      return undefined;
    }
    const bytes = Buffer.byteLength(file.content, "utf8");
    if (this.#totalBytes + bytes > this.#maxTotalBytes) {
      return undefined;
    }
    groupDigests.add(digest);
    this.#totalBytes += bytes;
    this.#loaded.set(filePath, {
      path: filePath,
      mtimeMs: file.mtimeMs,
      size: file.size,
      digest,
      bytes,
    });
    return formatAddedReminder(path.relative(path.resolve(cwd), filePath), file.content);
  }

  #reconcileEntry(cwd: string, filePath: string, entry: LoadedInstruction): string | undefined {
    const stats = safeStatFile(filePath);
    if (stats === undefined) {
      this.#loaded.delete(filePath);
      this.#totalBytes -= entry.bytes;
      return formatRemovedReminder(path.relative(path.resolve(cwd), filePath));
    }
    if (stats.mtimeMs === entry.mtimeMs && stats.size === entry.size) {
      return undefined;
    }
    const file = readInstructionFile(filePath, this.#maxFileBytes);
    if (file === undefined) {
      this.#loaded.delete(filePath);
      this.#totalBytes -= entry.bytes;
      return formatRemovedReminder(path.relative(path.resolve(cwd), filePath));
    }
    const digest = sha256Trimmed(file.content);
    const bytes = Buffer.byteLength(file.content, "utf8");
    this.#totalBytes = this.#totalBytes - entry.bytes + bytes;
    this.#loaded.set(filePath, {
      path: filePath,
      mtimeMs: file.mtimeMs,
      size: file.size,
      digest,
      bytes,
    });
    return digest === entry.digest
      ? undefined
      : formatUpdatedReminder(path.relative(path.resolve(cwd), filePath), file.content);
  }
}
