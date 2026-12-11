// This TypeScript file is executed with Bun.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  createTerminalManager,
  type OpenTerminalResult,
  type ReadTerminalResult,
  type SendTerminalResult,
  type TerminalManager,
  type TerminalSnapshot,
} from "./src/manager.ts";
import type { TerminalSignal } from "./src/tmux-backend.ts";

const SIGNALS: readonly TerminalSignal[] = ["SIGINT", "SIGTERM", "SIGKILL", "SIGTSTP", "SIGHUP"];

const OPEN_PARAMS = Type.Object({
  name: Type.Optional(
    Type.String({ description: "Optional display name such as 'repl' or 'gdb'." }),
  ),
  cwd: Type.Optional(
    Type.String({ description: "Initial working directory (relative to workspace or absolute)." }),
  ),
  command: Type.Optional(
    Type.String({
      description: "Optional shell command or REPL to run instead of the default shell.",
    }),
  ),
  cols: Type.Optional(Type.Number({ description: "Terminal width in columns (default 120)." })),
  rows: Type.Optional(Type.Number({ description: "Terminal height in rows (default 40)." })),
});

const SEND_PARAMS = Type.Object({
  sessionId: Type.String({
    description: "Terminal session id returned by terminal_open or terminal_list.",
  }),
  text: Type.String({ description: "UTF-8 text to type into the terminal." }),
  submit: Type.Optional(Type.Boolean({ description: "Press Enter after text (default true)." })),
  waitMs: Type.Optional(
    Type.Number({ description: "Max wait duration in ms (default 5000, max 60000)." }),
  ),
  quietMs: Type.Optional(
    Type.Number({ description: "Output quiet window in ms to infer idle (default 350)." }),
  ),
});

const READ_PARAMS = Type.Object({
  sessionId: Type.String({ description: "Terminal session id." }),
  offset: Type.Optional(Type.Number({ description: "Newest-relative line offset (default 0)." })),
  count: Type.Optional(
    Type.Number({ description: "Number of lines to read (default 200, max 500)." }),
  ),
});

const SIGNAL_PARAMS = Type.Object({
  sessionId: Type.String({ description: "Terminal session id." }),
  signal: Type.String({ description: "One of SIGINT, SIGTERM, SIGKILL, SIGTSTP, SIGHUP." }),
});

const CLOSE_PARAMS = Type.Object({
  sessionId: Type.String({ description: "Terminal session id to close." }),
});

const LIST_PARAMS = Type.Object({});

function formatStatus(status: TerminalSnapshot["status"]): string {
  return status.kind === "running" ? "running" : `exited (code: ${status.exitCode ?? "unknown"})`;
}

function formatOpenResult(result: OpenTerminalResult): string {
  const label =
    result.name === undefined ? result.sessionId : `${result.sessionId} (${result.name})`;
  const header = `Opened terminal ${label}\ncwd: ${result.cwd}\nstatus: ${formatStatus(result.status)}`;
  return result.motd.length === 0 ? header : `${header}\n\n${result.motd}`;
}

function formatSendResult(result: SendTerminalResult): string {
  const header = `Terminal ${result.sessionId} [${result.waitReason}, ${formatStatus(result.status)}]`;
  return result.viewport.length === 0 ? header : `${header}\n\n${result.viewport}`;
}

function formatReadResult(result: ReadTerminalResult): string {
  const range = `lines ${result.lineBegin}..${result.lineEnd} of ${result.totalLines}`;
  const suffix = result.truncated ? " (truncated)" : "";
  const header = `Terminal ${result.sessionId} [${range}${suffix}]`;
  return result.text.length === 0 ? header : `${header}\n\n${result.text}`;
}

function formatListResult(items: readonly TerminalSnapshot[]): string {
  if (items.length === 0) {
    return "No active persistent terminal sessions.";
  }
  return items
    .map((item) => {
      const namePart = item.name === undefined ? "" : ` (${item.name})`;
      const pidPart = item.pid === null ? "" : ` pid=${item.pid}`;
      return `- ${item.sessionId}${namePart} [${formatStatus(item.status)}]${pidPart} ${item.cwd}`;
    })
    .join("\n");
}

function isTerminalSignal(value: string): value is TerminalSignal {
  return SIGNALS.some((candidate) => candidate === value);
}

function registerSessionTools(pi: ExtensionAPI, manager: TerminalManager): void {
  pi.registerTool({
    name: "terminal_open",
    label: "Terminal Open",
    description:
      "Create a persistent interactive PTY terminal session (detached tmux). Use only for stateful shells or REPLs that must survive across calls; prefer bash for one-shot commands.",
    exposure: "deferred",
    parameters: OPEN_PARAMS,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const result = await manager.open({
        baseCwd: ctx.cwd,
        name: params.name,
        cwd: params.cwd,
        command: params.command,
        cols: params.cols,
        rows: params.rows,
      });
      return { content: [{ type: "text", text: formatOpenResult(result) }], details: result };
    },
  });

  pi.registerTool({
    name: "terminal_send",
    label: "Terminal Send",
    description:
      "Send text (and optional Enter) to a persistent terminal and wait for output silence, timeout, or exit. An inferred_idle or timeout result does not prove the foreground command finished.",
    exposure: "deferred",
    parameters: SEND_PARAMS,
    async execute(_toolCallId, params, signal) {
      const result = await manager.send({
        sessionId: params.sessionId,
        text: params.text,
        submit: params.submit,
        waitMs: params.waitMs,
        quietMs: params.quietMs,
        signal,
      });
      return { content: [{ type: "text", text: formatSendResult(result) }], details: result };
    },
  });

  pi.registerTool({
    name: "terminal_close",
    label: "Terminal Close",
    description: "Close a persistent terminal session and terminate its tmux session.",
    exposure: "deferred",
    parameters: CLOSE_PARAMS,
    execute(_toolCallId, params) {
      const result = manager.close(params.sessionId);
      const text = result.closed
        ? `Closed terminal session ${result.sessionId}.`
        : `Terminal session ${result.sessionId} was already closed.`;
      return Promise.resolve({ content: [{ type: "text", text }], details: result });
    },
  });
}

function registerInspectionTools(pi: ExtensionAPI, manager: TerminalManager): void {
  pi.registerTool({
    name: "terminal_read",
    label: "Terminal Read",
    description:
      "Read a bounded newest-relative page of scrollback output from a persistent terminal without sending input.",
    exposure: "deferred",
    executionMode: "parallel",
    parameters: READ_PARAMS,
    execute(_toolCallId, params) {
      const result = manager.read({
        sessionId: params.sessionId,
        offset: params.offset,
        count: params.count,
      });
      return Promise.resolve({
        content: [{ type: "text", text: formatReadResult(result) }],
        details: result,
      });
    },
  });

  pi.registerTool({
    name: "terminal_signal",
    label: "Terminal Signal",
    description:
      "Send SIGINT, SIGTERM, SIGKILL, SIGTSTP, or SIGHUP to the foreground process of a persistent terminal. Shell-targeted SIGKILL is rejected; use terminal_close.",
    exposure: "deferred",
    parameters: SIGNAL_PARAMS,
    execute(_toolCallId, params) {
      if (!isTerminalSignal(params.signal)) {
        throw new Error(
          `Unsupported signal "${params.signal}". Expected one of: ${SIGNALS.join(", ")}.`,
        );
      }
      const result = manager.signal(params.sessionId, params.signal);
      const pidText = result.targetPid === null ? "foreground pane" : `pid ${result.targetPid}`;
      return Promise.resolve({
        content: [
          {
            type: "text",
            text: `Delivered ${result.signal} to ${pidText} in ${result.sessionId}.`,
          },
        ],
        details: result,
      });
    },
  });

  pi.registerTool({
    name: "terminal_list",
    label: "Terminal List",
    description: "List persistent terminal sessions owned by the current Pi session.",
    exposure: "deferred",
    executionMode: "parallel",
    parameters: LIST_PARAMS,
    execute() {
      const items = manager.list();
      return Promise.resolve({
        content: [{ type: "text", text: formatListResult(items) }],
        details: { items },
      });
    },
  });
}

export function registerTerminalExtension(
  pi: ExtensionAPI,
  manager: TerminalManager = createTerminalManager(),
): void {
  registerSessionTools(pi, manager);
  registerInspectionTools(pi, manager);
  pi.on("session_shutdown", () => {
    manager.closeAll();
  });
}

export default function (pi: ExtensionAPI): void {
  registerTerminalExtension(pi);
}
