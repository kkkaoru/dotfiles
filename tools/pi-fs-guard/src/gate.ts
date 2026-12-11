// This TypeScript file is executed with Bun.
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

const MAX_HASH_BYTES = 8 * 1024 * 1024;

export interface FileVersion {
  readonly mtimeMs: number;
  readonly size: number;
  readonly sha256: string | undefined;
}

export type GuardVerdict = { readonly ok: true } | { readonly ok: false; readonly reason: string };

function resolveTarget(cwd: string, rawPath: string): string {
  const expanded = rawPath.startsWith("@") ? rawPath.slice(1) : rawPath;
  const resolved = path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(cwd, expanded);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

export interface ObservedFileGateOptions {
  readonly maxHashBytes?: number;
}

function readDiskVersion(absolutePath: string, maxHashBytes: number): FileVersion | undefined {
  try {
    const stats = statSync(absolutePath);
    if (!stats.isFile()) {
      return undefined;
    }
    const sha256 =
      stats.size <= maxHashBytes
        ? createHash("sha256").update(readFileSync(absolutePath)).digest("hex")
        : undefined;
    return { mtimeMs: stats.mtimeMs, size: stats.size, sha256 };
  } catch {
    return undefined;
  }
}

function versionsEqual(left: FileVersion, right: FileVersion): boolean {
  if (left.size !== right.size) {
    return false;
  }
  if (left.sha256 !== undefined && right.sha256 !== undefined) {
    return left.sha256 === right.sha256;
  }
  return left.mtimeMs === right.mtimeMs;
}

/**
 * Per-session read-before-edit and optimistic-concurrency (CAS) file guard ported from
 * deepseek-harness `fs-observation-policy`. Protects Pi's built-in `edit` and `write` tools
 * without adding extra tools to the model's catalog.
 */
export class ObservedFileGate {
  readonly #observed = new Map<string, FileVersion>();
  readonly #maxHashBytes: number;

  constructor(options: ObservedFileGateOptions = {}) {
    this.#maxHashBytes = options.maxHashBytes ?? MAX_HASH_BYTES;
  }

  reset(): void {
    this.#observed.clear();
  }

  /** Records the current on-disk version after a successful read, edit, or write. */
  observe(cwd: string, rawPath: string): void {
    const key = resolveTarget(cwd, rawPath);
    const version = readDiskVersion(key, this.#maxHashBytes);
    if (version !== undefined) {
      this.#observed.set(key, version);
    }
  }

  /** Validates an `edit` (or in-place replace) call against prior observation and current disk state. */
  checkEdit(cwd: string, rawPath: string): GuardVerdict {
    const key = resolveTarget(cwd, rawPath);
    const current = readDiskVersion(key, this.#maxHashBytes);
    if (current === undefined) {
      return { ok: true };
    }
    const prior = this.#observed.get(key);
    if (prior === undefined) {
      return {
        ok: false,
        reason: `Read "${rawPath}" first before editing it.`,
      };
    }
    if (!versionsEqual(prior, current)) {
      return {
        ok: false,
        reason: `"${rawPath}" was modified externally since you last read it. Re-read it before editing.`,
      };
    }
    return { ok: true };
  }

  /**
   * Validates a `write` call: creating a new non-existent file is allowed immediately, while
   * overwriting an existing file requires prior observation with no intervening external edits.
   */
  checkWrite(cwd: string, rawPath: string): GuardVerdict {
    const key = resolveTarget(cwd, rawPath);
    const current = readDiskVersion(key, this.#maxHashBytes);
    if (current === undefined) {
      return { ok: true };
    }
    const prior = this.#observed.get(key);
    if (prior === undefined) {
      return {
        ok: false,
        reason: `File "${rawPath}" already exists; read it first before overwriting it with write.`,
      };
    }
    if (!versionsEqual(prior, current)) {
      return {
        ok: false,
        reason: `"${rawPath}" was modified externally since you last read it. Re-read it before overwriting.`,
      };
    }
    return { ok: true };
  }
}
