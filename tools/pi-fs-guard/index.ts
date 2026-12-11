// This TypeScript file is executed with Bun.
import process from "node:process";
import type {
  ExtensionAPI,
  ExtensionContext,
  ToolCallEvent,
  ToolCallEventResult,
  ToolResultEvent,
} from "@earendil-works/pi-coding-agent";
import { ObservedFileGate } from "./src/gate.ts";

const OBSERVE_TOOLS = new Set(["read", "edit", "write", "str_replace_editor"]);

export type FsGuardHost = Pick<ExtensionAPI, "on">;

export interface FsGuardOptions {
  readonly enabled?: boolean;
}

export function isGuardEnabled(rawEnv: string | undefined): boolean {
  return rawEnv?.trim() !== "0";
}

function pathInputOf(input: Record<string, unknown>): string | undefined {
  const { path } = input;
  return typeof path === "string" && path.trim().length > 0 ? path : undefined;
}

function isEditorEditCommand(input: Record<string, unknown>): boolean {
  const { command } = input;
  return command !== "view" && command !== "create";
}

/**
 * Enforces read-before-edit and CAS external-modification checks on Pi's built-in `edit`,
 * `write`, and `str_replace_editor` tools without registering extra tools.
 */
export function registerFsGuard(pi: FsGuardHost, options: FsGuardOptions = {}): void {
  const enabled = options.enabled ?? isGuardEnabled(process.env["PI_FS_GUARD"]);
  if (!enabled) {
    return;
  }
  const gate = new ObservedFileGate();
  const reset = (): void => {
    gate.reset();
  };

  pi.on("session_start", reset);
  pi.on("session_tree", reset);
  pi.on("session_shutdown", reset);

  pi.on(
    "tool_call",
    (event: ToolCallEvent, ctx: Pick<ExtensionContext, "cwd">): ToolCallEventResult | undefined => {
      const target = pathInputOf(event.input);
      if (target === undefined) {
        return;
      }
      if (
        event.toolName === "edit" ||
        (event.toolName === "str_replace_editor" && isEditorEditCommand(event.input))
      ) {
        const verdict = gate.checkEdit(ctx.cwd, target);
        return verdict.ok ? undefined : { block: true, reason: verdict.reason };
      }
      if (event.toolName === "write") {
        const verdict = gate.checkWrite(ctx.cwd, target);
        return verdict.ok ? undefined : { block: true, reason: verdict.reason };
      }
    },
  );

  pi.on("tool_result", (event: ToolResultEvent, ctx: Pick<ExtensionContext, "cwd">): void => {
    if (event.isError || !OBSERVE_TOOLS.has(event.toolName)) {
      return;
    }
    const target = pathInputOf(event.input);
    if (target !== undefined) {
      gate.observe(ctx.cwd, target);
    }
  });
}

export default function fsGuard(pi: ExtensionAPI): void {
  registerFsGuard(pi);
}
