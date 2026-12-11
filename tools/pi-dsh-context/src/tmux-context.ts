// This TypeScript file is executed with Bun.
import { execFileSync } from "node:child_process";
import process from "node:process";

export interface TmuxCommandRunner {
  readonly run: (command: string, args: readonly string[]) => string | undefined;
}

export interface TmuxContextOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly pid?: number;
  readonly runner?: TmuxCommandRunner;
}

const DEFAULT_TIMEOUT_MS = 1000;
const TMUX_FORMAT =
  "#{pane_tty}\t#{session_name}\t#{window_index}:#{window_name}\t#{pane_id}\t#{window_panes}";

function defaultRun(command: string, args: readonly string[]): string | undefined {
  try {
    return execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: DEFAULT_TIMEOUT_MS,
    }).trim();
  } catch {
    return undefined;
  }
}

function normalizeTty(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed === "?" || trimmed === "??") {
    return "";
  }
  return trimmed.startsWith("/dev/") ? trimmed.slice("/dev/".length) : trimmed;
}

function activePaneId(env: Readonly<Record<string, string | undefined>>): string | undefined {
  const tmux = env["TMUX"];
  const pane = env["TMUX_PANE"];
  return tmux !== undefined && tmux.length > 0 && pane !== undefined && pane.length > 0
    ? pane
    : undefined;
}

function formatSnapshotIfMatchingTty(info: string, processTty: string): string | undefined {
  const [paneTtyRaw = "", sessionName = "", windowLabel = "", paneId = "", paneCount = ""] =
    info.split("\t");
  if (normalizeTty(paneTtyRaw) !== processTty) {
    return undefined;
  }
  return `tmux session=${sessionName} window=${windowLabel} pane=${paneId} panes=${paneCount}`;
}

/**
 * Verifies that the current process genuinely runs inside `$TMUX_PANE` (avoiding false positives
 * when an IDE integrated terminal inherits `$TMUX`) and emits a change-only `<system-reminder>`
 * describing the active tmux session, window, and pane.
 */
export class TmuxContextTracker {
  readonly #env: Readonly<Record<string, string | undefined>>;
  readonly #pid: number;
  readonly #runner: TmuxCommandRunner;
  #lastSnapshot: string | undefined = undefined;

  constructor(options: TmuxContextOptions = {}) {
    this.#env = options.env ?? process.env;
    this.#pid = options.pid ?? process.pid;
    this.#runner = options.runner ?? { run: defaultRun };
  }

  reset(): void {
    this.#lastSnapshot = undefined;
  }

  maybeReminder(): string | undefined {
    const snapshot = this.#readVerifiedSnapshot();
    if (snapshot === undefined || snapshot === this.#lastSnapshot) {
      return undefined;
    }
    this.#lastSnapshot = snapshot;
    return `<system-reminder>\nActive terminal context: ${snapshot}.\n</system-reminder>`;
  }

  #readVerifiedSnapshot(): string | undefined {
    const pane = activePaneId(this.#env);
    if (pane === undefined) {
      return undefined;
    }
    const processTty = normalizeTty(
      this.#runner.run("ps", ["-o", "tty=", "-p", String(this.#pid)]) ?? "",
    );
    if (processTty.length === 0) {
      return undefined;
    }
    const info = this.#runner.run("tmux", ["display-message", "-t", pane, "-p", TMUX_FORMAT]);
    return info === undefined ? undefined : formatSnapshotIfMatchingTty(info, processTty);
  }
}
