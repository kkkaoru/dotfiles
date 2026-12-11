// This TypeScript file is executed with Bun.

export const PLAN_ENTRY_TYPE = "pi-plan-mode:state";
export const PLAN_MESSAGE_TYPE = "pi-plan-mode:notice";
export const EXIT_PLAN_TOOL_NAME = "exit_plan_mode";

export interface PlanState {
  readonly active: boolean;
  readonly entered: boolean;
}

export const INITIAL_PLAN_STATE: PlanState = { active: false, entered: false };

const MUTATING_TOOLS = new Set(["edit", "write", "bash", "powershell"]);

const PLAN_ACTIVE_NOTICE = [
  "<system-reminder>",
  "Plan mode is ACTIVE (read-only collaboration).",
  "- Inspect files with read/grep/find/ls; do not modify files or run mutating shell commands.",
  "- Conversational user agreement alone does NOT exit plan mode.",
  `- When your plan is complete and decision-ready, call ${EXIT_PLAN_TOOL_NAME} as your sole final tool call with a Markdown document starting with a "# " heading.`,
  "</system-reminder>",
].join("\n");

const PLAN_INACTIVE_NOTICE =
  "<system-reminder>Plan mode is now INACTIVE. You may now edit files and execute commands to implement the approved plan.</system-reminder>";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Replays persisted `pi-plan-mode:state` custom entries along the active session branch. */
export function restorePlanState(branch: readonly unknown[]): PlanState {
  let state = INITIAL_PLAN_STATE;
  for (const entry of branch) {
    if (
      isRecord(entry) &&
      entry["type"] === "custom" &&
      entry["customType"] === PLAN_ENTRY_TYPE &&
      isRecord(entry["data"])
    ) {
      const { active, entered } = entry["data"];
      if (typeof active === "boolean" && typeof entered === "boolean") {
        state = { active, entered };
      }
    }
  }
  return state;
}

export type PlanCommandAction =
  | { readonly kind: "enter"; readonly prompt?: string }
  | { readonly kind: "exit" }
  | { readonly kind: "status" };

/** Parses `/plan [on|off|status|<message>]`. */
export function parsePlanCommand(rawArgs: string): PlanCommandAction {
  const trimmed = rawArgs.trim();
  const lowered = trimmed.toLowerCase();
  if (lowered === "" || lowered === "on") {
    return { kind: "enter" };
  }
  if (lowered === "off" || lowered === "exit") {
    return { kind: "exit" };
  }
  if (lowered === "status") {
    return { kind: "status" };
  }
  return { kind: "enter", prompt: trimmed };
}

/** Validates the Markdown plan passed to `exit_plan_mode`. */
export function validatePlanDocument(plan: string): string | undefined {
  const trimmed = plan.trim();
  if (trimmed.length === 0) {
    return "Plan document must not be empty.";
  }
  if (!trimmed.startsWith("# ")) {
    return 'Plan document must start with a top-level Markdown heading ("# <Title>").';
  }
  return undefined;
}

/** Returns a blocking reason if `toolName` is a mutating tool invoked while plan mode is active. */
export function blockReasonInPlanMode(
  active: boolean,
  toolName: string,
  input: Record<string, unknown>,
): string | undefined {
  if (!active) {
    return undefined;
  }
  const isBlockedEditor = toolName === "str_replace_editor" && input["command"] !== "view";
  if (MUTATING_TOOLS.has(toolName) || isBlockedEditor) {
    return `Plan mode is active (read-only). Do not call "${toolName}" while planning; inspect with read/grep/find/ls and call ${EXIT_PLAN_TOOL_NAME} when the plan is ready for approval.`;
  }
  return undefined;
}

export function transitionNotice(active: boolean): string {
  return active ? PLAN_ACTIVE_NOTICE : PLAN_INACTIVE_NOTICE;
}
