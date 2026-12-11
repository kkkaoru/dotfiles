// This TypeScript file is executed with Bun.
import { execFileSync } from "node:child_process";
import process from "node:process";

export type TerminalSignal = "SIGINT" | "SIGTERM" | "SIGKILL" | "SIGTSTP" | "SIGHUP";

export type CommandExecutor = (command: string, args: readonly string[], cwd?: string) => string;

export interface SpawnBackendOptions {
  readonly sessionName: string;
  readonly cwd: string;
  readonly command?: string | undefined;
  readonly cols: number;
  readonly rows: number;
}

export interface PaneState {
  readonly alive: boolean;
  readonly dead: boolean;
  readonly exitCode: number | null;
  readonly pid: number | null;
}

export interface TerminalBackend {
  spawn(options: SpawnBackendOptions): PaneState;
  send(sessionName: string, text: string, submit: boolean): void;
  capture(sessionName: string, scrollbackLines: number): string;
  inspect(sessionName: string): PaneState;
  signal(sessionName: string, signal: TerminalSignal): { readonly targetPid: number | null };
  kill(sessionName: string): boolean;
}

function defaultExec(command: string, args: readonly string[], cwd?: string): string {
  return execFileSync(command, [...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function parseOptionalInt(value: string | undefined): number | null {
  if (value === undefined || value.trim().length === 0) {
    return null;
  }
  const parsed = Math.trunc(Number(value.trim()));
  return Number.isNaN(parsed) ? null : parsed;
}

function exactTarget(sessionName: string): string {
  return `=${sessionName}`;
}

function inspectPane(exec: CommandExecutor, sessionName: string): PaneState {
  try {
    const out = exec("tmux", [
      "list-panes",
      "-t",
      exactTarget(sessionName),
      "-F",
      "#{pane_dead}\t#{pane_dead_status}\t#{pane_pid}",
    ]);
    const firstLine = out.trim().split("\n")[0] ?? "";
    const [deadRaw, statusRaw, pidRaw] = firstLine.split("\t");
    const dead = deadRaw === "1";
    return {
      alive: true,
      dead,
      exitCode: dead ? parseOptionalInt(statusRaw) : null,
      pid: parseOptionalInt(pidRaw),
    };
  } catch {
    return { alive: false, dead: true, exitCode: null, pid: null };
  }
}

function findForegroundChildPid(exec: CommandExecutor, shellPid: number): number | null {
  try {
    const out = exec("pgrep", ["-P", String(shellPid)]);
    const pids = out
      .trim()
      .split(/\s+/u)
      .map((item) => parseOptionalInt(item))
      .filter((item): item is number => item !== null);
    return pids.at(-1) ?? null;
  } catch {
    return null;
  }
}

function sendTmuxSignal(
  exec: CommandExecutor,
  sessionName: string,
  signal: TerminalSignal,
  killPid: (pid: number, sig: NodeJS.Signals) => void,
): { readonly targetPid: number | null } {
  const state = inspectPane(exec, sessionName);
  if (!state.alive || state.dead) {
    throw new Error(`Terminal session "${sessionName}" is not running.`);
  }
  if (signal === "SIGINT" || signal === "SIGTSTP") {
    exec("tmux", [
      "send-keys",
      "-t",
      exactTarget(sessionName),
      signal === "SIGINT" ? "C-c" : "C-z",
    ]);
    return { targetPid: state.pid };
  }
  if (state.pid === null) {
    throw new Error(`Unable to determine foreground PID for session "${sessionName}".`);
  }
  const childPid = findForegroundChildPid(exec, state.pid);
  if (signal === "SIGKILL" && childPid === null) {
    throw new Error("Shell-targeted SIGKILL is rejected; use terminal_close instead.");
  }
  const targetPid = childPid ?? state.pid;
  killPid(targetPid, signal);
  return { targetPid };
}

function defaultKillPid(pid: number, sig: NodeJS.Signals): void {
  process.kill(pid, sig);
}

export function createTmuxBackend(
  exec: CommandExecutor = defaultExec,
  killPid: (pid: number, sig: NodeJS.Signals) => void = defaultKillPid,
): TerminalBackend {
  return {
    spawn(options) {
      const args = [
        "new-session",
        "-d",
        "-s",
        options.sessionName,
        "-c",
        options.cwd,
        "-x",
        String(options.cols),
        "-y",
        String(options.rows),
      ];
      if (options.command !== undefined && options.command.trim().length > 0) {
        args.push(options.command);
      }
      exec("tmux", args, options.cwd);
      exec("tmux", ["set-option", "-t", exactTarget(options.sessionName), "remain-on-exit", "on"]);
      return inspectPane(exec, options.sessionName);
    },
    send(sessionName, text, submit) {
      if (text.length > 0) {
        exec("tmux", ["send-keys", "-t", exactTarget(sessionName), "-l", "--", text]);
      }
      if (submit) {
        exec("tmux", ["send-keys", "-t", exactTarget(sessionName), "Enter"]);
      }
    },
    capture(sessionName, scrollbackLines) {
      return exec("tmux", [
        "capture-pane",
        "-p",
        "-J",
        "-t",
        exactTarget(sessionName),
        "-S",
        `-${scrollbackLines}`,
      ]);
    },
    inspect(sessionName) {
      return inspectPane(exec, sessionName);
    },
    signal(sessionName, signal) {
      return sendTmuxSignal(exec, sessionName, signal, killPid);
    },
    kill(sessionName) {
      try {
        exec("tmux", ["kill-session", "-t", exactTarget(sessionName)]);
        return true;
      } catch {
        return false;
      }
    },
  };
}
