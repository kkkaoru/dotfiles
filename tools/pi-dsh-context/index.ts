// This TypeScript file is executed with Bun.
import process from "node:process";
import type {
  BeforeAgentStartEvent,
  BeforeAgentStartEventResult,
  ExtensionAPI,
  ExtensionContext,
  ToolResultEvent,
  ToolResultEventResult,
} from "@earendil-works/pi-coding-agent";
import {
  NestedInstructionTracker,
  type NestedInstructionsOptions,
} from "./src/nested-instructions.ts";
import {
  DEFAULT_TIME_REFRESH_MS,
  TimeContextTracker,
  type TimeContextOptions,
} from "./src/time-context.ts";
import { TmuxContextTracker, type TmuxContextOptions } from "./src/tmux-context.ts";

const FILE_TOUCH_TOOLS = new Set(["read", "write", "edit"]);
const CONTEXT_MESSAGE_TYPE = "pi-dsh-context-reminder";

export interface DshContextConfig {
  readonly nested?: NestedInstructionsOptions;
  readonly time?: TimeContextOptions;
  readonly tmux?: TmuxContextOptions;
}

export type DshContextHost = Pick<ExtensionAPI, "on">;

export function parseTimeInterval(raw: string | undefined): number {
  if (raw === undefined || raw.trim().length === 0) {
    return DEFAULT_TIME_REFRESH_MS;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : DEFAULT_TIME_REFRESH_MS;
}

function touchedPathOf(input: Record<string, unknown>): string | undefined {
  const { path } = input;
  return typeof path === "string" && path.trim().length > 0 ? path : undefined;
}

/**
 * Complements Pi's built-in system prompt and ancestor AGENTS.md loader with three cache-friendly
 * context features ported from deepseek-harness:
 * 1. Dynamic nested subdirectory AGENTS.md/CLAUDE.md discovery on file touch + live reconciliation.
 * 2. Throttled (10-min) wall-clock and elapsed time updates via turn messages, never system prompt.
 * 3. TTY-verified change-only tmux pane/session context.
 */
export function registerDshContext(pi: DshContextHost, config: DshContextConfig = {}): void {
  const nested = new NestedInstructionTracker(config.nested);
  const time = new TimeContextTracker({
    refreshIntervalMs: parseTimeInterval(process.env["PI_TIME_CONTEXT_INTERVAL_MS"]),
    ...config.time,
  });
  const tmux = new TmuxContextTracker(config.tmux);

  const reset = (): void => {
    nested.reset();
    time.reset();
    tmux.reset();
  };

  pi.on("session_start", reset);
  pi.on("session_tree", reset);
  pi.on("session_compact", reset);
  pi.on("session_shutdown", reset);

  pi.on(
    "before_agent_start",
    (
      _event: BeforeAgentStartEvent,
      ctx: Pick<ExtensionContext, "cwd">,
    ): BeforeAgentStartEventResult | undefined => {
      const parts: string[] = [...nested.reconcile(ctx.cwd)];
      const timeNote = time.maybeReminder();
      if (timeNote !== undefined) {
        parts.push(timeNote);
      }
      const tmuxNote = tmux.maybeReminder();
      if (tmuxNote !== undefined) {
        parts.push(tmuxNote);
      }
      if (parts.length === 0) {
        return;
      }
      return {
        message: {
          customType: CONTEXT_MESSAGE_TYPE,
          content: parts.join("\n\n"),
          display: false,
        },
      };
    },
  );

  pi.on(
    "tool_result",
    (
      event: ToolResultEvent,
      ctx: Pick<ExtensionContext, "cwd">,
    ): ToolResultEventResult | undefined => {
      if (event.isError || !FILE_TOUCH_TOOLS.has(event.toolName)) {
        return;
      }
      const touched = touchedPathOf(event.input);
      if (touched === undefined) {
        return;
      }
      const notes = nested.discoverForPath(ctx.cwd, touched);
      if (notes.length === 0) {
        return;
      }
      return {
        content: [...event.content, { type: "text", text: notes.join("\n\n") }],
      };
    },
  );
}

export default function dshContext(pi: ExtensionAPI): void {
  registerDshContext(pi);
}
