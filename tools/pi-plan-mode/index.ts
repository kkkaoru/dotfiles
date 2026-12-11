// This TypeScript file is executed with Bun.
import type {
  BeforeAgentStartEventResult,
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  ExtensionToolContext,
  ToolCallEvent,
  ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  blockReasonInPlanMode,
  EXIT_PLAN_TOOL_NAME,
  INITIAL_PLAN_STATE,
  parsePlanCommand,
  PLAN_ENTRY_TYPE,
  PLAN_MESSAGE_TYPE,
  restorePlanState,
  transitionNotice,
  validatePlanDocument,
  type PlanState,
} from "./src/state.ts";

const STATUS_KEY = "pi-plan-mode";
const APPROVE_CHOICE = "Approve plan and start implementing";
const FEEDBACK_CHOICE = "Keep planning (give feedback)";
const CANCEL_CHOICE = "Cancel (reply manually)";

const ExitPlanSchema = Type.Object({
  plan: Type.String({
    description:
      'Complete, decision-ready implementation plan in Markdown starting with a "# " heading.',
  }),
});

export type PlanModeHost = Pick<
  ExtensionAPI,
  | "appendEntry"
  | "getActiveTools"
  | "on"
  | "registerCommand"
  | "registerTool"
  | "sendUserMessage"
  | "setActiveTools"
>;

interface PlanController {
  readonly getState: () => PlanState;
  readonly commit: (next: PlanState, ui: Pick<ExtensionContext["ui"], "setStatus">) => void;
}

function syncFooterStatus(ui: Pick<ExtensionContext["ui"], "setStatus">, active: boolean): void {
  ui.setStatus(STATUS_KEY, active ? "plan" : undefined);
}

function discloseExitTool(pi: Pick<PlanModeHost, "getActiveTools" | "setActiveTools">): void {
  const activeTools = pi.getActiveTools();
  if (!activeTools.includes(EXIT_PLAN_TOOL_NAME)) {
    pi.setActiveTools([...activeTools, EXIT_PLAN_TOOL_NAME]);
  }
}

async function reviewPlanWithUser(
  ctx: Pick<ExtensionToolContext, "hasUI" | "ui">,
  plan: string,
): Promise<{ readonly approved: boolean; readonly message: string }> {
  if (!ctx.hasUI) {
    return {
      approved: true,
      message: "Plan approved (non-interactive mode). Exiting plan mode — proceed to implement.",
    };
  }
  const trimmed = plan.trim();
  const newline = trimmed.indexOf("\n");
  const heading = newline === -1 ? trimmed : trimmed.slice(0, newline);
  const choice = await ctx.ui.select(`Review plan: ${heading}`, [
    APPROVE_CHOICE,
    FEEDBACK_CHOICE,
    CANCEL_CHOICE,
  ]);
  if (choice === APPROVE_CHOICE) {
    return {
      approved: true,
      message: "Plan approved by user. Plan mode is now inactive — proceed with implementation.",
    };
  }
  if (choice === FEEDBACK_CHOICE) {
    const feedback = (await ctx.ui.input("Plan feedback", "What should change in the plan?")) ?? "";
    const detail = feedback.trim();
    return {
      approved: false,
      message:
        detail.length > 0
          ? `User requested plan revisions: ${detail}\nRemain in plan mode, revise the plan, and call ${EXIT_PLAN_TOOL_NAME} again.`
          : `User requested keeping plan mode active. Refine the plan and call ${EXIT_PLAN_TOOL_NAME} when ready.`,
    };
  }
  return {
    approved: false,
    message:
      "User dismissed plan review to reply directly. Remain in plan mode and await their next message.",
  };
}

function registerExitPlanTool(pi: PlanModeHost, controller: PlanController): void {
  pi.registerTool({
    name: EXIT_PLAN_TOOL_NAME,
    label: "exit_plan_mode",
    description:
      "Present your completed Markdown implementation plan for user approval and exit plan mode.",
    defaultActive: false,
    parameters: ExitPlanSchema,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      if (!controller.getState().active) {
        return {
          content: [{ type: "text", text: "Plan mode is not currently active." }],
          details: undefined,
        };
      }
      const error = validatePlanDocument(params.plan);
      if (error !== undefined) {
        throw new Error(error);
      }
      const review = await reviewPlanWithUser(ctx, params.plan);
      if (review.approved) {
        controller.commit({ active: false, entered: true }, ctx.ui);
      }
      return {
        content: [{ type: "text", text: review.message }],
        details: { approved: review.approved },
      };
    },
  });
}

function registerPlanCommand(pi: PlanModeHost, controller: PlanController): void {
  pi.registerCommand("plan", {
    description: "Toggle cache-preserving plan mode: /plan [on|off|status|<message>]",
    async handler(args: string, ctx: ExtensionCommandContext): Promise<void> {
      const action = parsePlanCommand(args);
      const current = controller.getState();
      if (action.kind === "status") {
        ctx.ui.notify(`plan-mode: ${current.active ? "active (read-only)" : "inactive"}`, "info");
        return;
      }
      if (action.kind === "exit") {
        controller.commit({ active: false, entered: current.entered }, ctx.ui);
        ctx.ui.notify("Plan mode disabled.", "info");
        return;
      }
      controller.commit({ active: true, entered: true }, ctx.ui);
      ctx.ui.notify(
        "Plan mode enabled (read-only). Use /plan off or approve via exit_plan_mode.",
        "info",
      );
      if (action.prompt !== undefined) {
        pi.sendUserMessage(action.prompt);
      }
    },
  });
}

/**
 * Registers cache-preserving plan collaboration mode (`/plan` + progressively disclosed
 * `exit_plan_mode`), ported from deepseek-harness `plan-mode`.
 */
export function registerPlanMode(pi: PlanModeHost): void {
  let state: PlanState = INITIAL_PLAN_STATE;
  let pendingTransition: boolean | undefined = undefined;

  const controller: PlanController = {
    getState: () => state,
    commit: (next, ui) => {
      const changed = next.active !== state.active;
      state = next;
      pi.appendEntry(PLAN_ENTRY_TYPE, state);
      syncFooterStatus(ui, state.active);
      if (state.entered) {
        discloseExitTool(pi);
      }
      if (changed) {
        pendingTransition = state.active;
      }
    },
  };

  const restoreFromBranch = (ctx: Pick<ExtensionContext, "sessionManager" | "ui">): void => {
    state = restorePlanState(ctx.sessionManager.getBranch());
    pendingTransition = state.active ? true : undefined;
    syncFooterStatus(ctx.ui, state.active);
    if (state.entered) {
      discloseExitTool(pi);
    }
  };

  registerExitPlanTool(pi, controller);
  registerPlanCommand(pi, controller);

  pi.on("session_start", (_event, ctx) => restoreFromBranch(ctx));
  pi.on("session_tree", (_event, ctx) => restoreFromBranch(ctx));
  pi.on("session_shutdown", () => {
    state = INITIAL_PLAN_STATE;
    pendingTransition = undefined;
  });
  pi.on("before_agent_start", (): BeforeAgentStartEventResult | undefined => {
    if (pendingTransition === undefined) {
      return;
    }
    const notice = transitionNotice(pendingTransition);
    pendingTransition = undefined;
    return {
      message: {
        customType: PLAN_MESSAGE_TYPE,
        content: notice,
        display: false,
      },
    };
  });
  pi.on("tool_call", (event: ToolCallEvent): ToolCallEventResult | undefined => {
    const reason = blockReasonInPlanMode(state.active, event.toolName, event.input);
    return reason === undefined ? undefined : { block: true, reason };
  });
}

export default function planMode(pi: ExtensionAPI): void {
  registerPlanMode(pi);
}
