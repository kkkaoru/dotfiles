// Runs with Bun. Registers /goal and its lifecycle hooks; not a barrel module.
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { GOAL_USAGE, parseGoalCommand } from "./src/parser.ts";
import {
  goalContext,
  goalGuidance,
  goalSummary,
  runError,
  usageTokens,
} from "./src/presentation.ts";
import { GOAL_MESSAGE_PREFIX, GoalRuntime } from "./src/runtime.ts";

export interface GoalExtensionHost
  extends Pick<
    ExtensionAPI,
    | "events"
    | "on"
    | "registerCommand"
    | "registerTool"
    | "sendUserMessage"
    | "appendEntry"
  > {}
interface BridgeState {
  runtime: GoalRuntime | null;
  compacting: boolean;
  uiBusy: boolean;
}
interface AttachInput {
  readonly pi: GoalExtensionHost;
  readonly state: BridgeState;
  readonly context: ExtensionContext;
}
interface CommandInput {
  readonly args: string;
  readonly context: ExtensionContext;
  readonly state: BridgeState;
}

function requireRuntime(state: BridgeState): GoalRuntime {
  if (state.runtime === null)
    throw new Error("Goal session is not initialized.");
  return state.runtime;
}

function attach(input: AttachInput): void {
  input.state.runtime?.shutdown();
  input.state.compacting = false;
  input.state.uiBusy = false;
  input.state.runtime = new GoalRuntime({
    bus: input.pi.events,
    sessionId: input.context.sessionManager.getSessionId(),
    isReady: () =>
      !input.state.compacting &&
      !input.state.uiBusy &&
      input.context.isIdle() &&
      !input.context.hasPendingMessages(),
    send: (text) => input.pi.sendUserMessage(text, { deliverAs: "followUp" }),
    persist: (type, data) => input.pi.appendEntry(type, data),
    display: (goal) =>
      input.context.ui.setStatus(
        "goal",
        goal === null ? undefined : `goal: ${goal.status}`,
      ),
  });
  input.state.runtime.restore(input.context.sessionManager.getBranch());
}

async function command(input: CommandInput): Promise<void> {
  const parsed = parseGoalCommand(input.args);
  const runtime: GoalRuntime = requireRuntime(input.state);
  switch (parsed.kind) {
    case "create": {
      // An explicit /goal <objective> replaces an unfinished goal without a dialog; the old goal
      // stays in session history and independent loops or tmux jobs are untouched.
      const previous = runtime.state;
      if (previous !== null && previous.status !== "complete") runtime.clear();
      runtime.start(parsed);
      break;
    }
    case "status":
      break;
    case "pause":
      runtime.pause();
      break;
    case "resume":
      runtime.resume();
      break;
    case "clear":
      runtime.clear();
      break;
    case "budget":
      runtime.budget(parsed.tokens);
      break;
    case "edit": {
      if (parsed.objective !== null) {
        runtime.edit(parsed.objective);
        break;
      }
      runtime.pause();
      const original = runtime.state;
      const text: string | undefined = await input.context.ui.editor(
        "Edit goal (remains paused)",
        original?.objective,
      );
      if (text === undefined) return;
      if (input.state.runtime !== runtime || runtime.state !== original)
        throw new Error(
          "Goal changed while the editor was open; retry editing.",
        );
      runtime.edit(text);
      break;
    }
  }
  input.context.ui.notify(
    `${goalSummary(runtime.state)}\nPause/clear do not stop independent loops or tmux processes.`,
    "info",
  );
}

function registerTools(pi: GoalExtensionHost, state: BridgeState): void {
  pi.registerTool({
    name: "start_goal",
    label: "Start Goal",
    description:
      "Autonomously define a durable goal grounded in the user's established task. Refuses only an active goal, which must be reused instead; a paused, blocked or budget-limited goal is replaced with a fresh objective and fresh accounting. Cannot resume stopped automation in place or invent permissions. Creates no token budget.",
    executionMode: "sequential",
    parameters: Type.Object({
      objective: Type.String({
        minLength: 1,
        description:
          "User-requested outcome and verifiable completion criteria",
      }),
    }),
    promptSnippet: "Define a persistent goal for the user's authorized work",
    promptGuidelines: [
      "Use start_goal autonomously when the user's established task benefits from durable completion tracking across turns or compaction. Do not invent unrelated objectives or permissions.",
      "Inspect get_goal first; reuse an active goal. A stopped goal (paused, blocked or budget-limited) never blocks new work: start_goal replaces it with a fresh objective from the user's established task. A loop the user paused never blocks new work, because start_loop supersedes it. Do not invent unrelated objectives or permissions.",
      "After start_goal, continue work in the current turn, verify completion with update_goal, and prefer existing loop/tmux pacing over duplicate wakeups.",
      'Give the goal its own timeline tree as soon as it starts: timeline action "start", then "add" a task per deliverable and keep it current as the work moves. A goal without a tree loses its plan to compaction and leaves progress to be read from tmux rows or the transcript, so start the tree before the first substantive step.',
      "Write the goal as outcomes, verifiable completion criteria, and explicit constraints/non-goals. Preserve the user's prohibitions and approval boundaries; do not paste transcripts, task IDs or execution logs into the objective. Keep detailed evidence in artifacts and reference their paths.",
      "Keep goal and loop instructions complementary: the goal defines success; a loop wakeup states the next useful observation, evidence to inspect and completion/blocker conditions. Reference the current goal instead of copying its state or task history. Use live tmux notifications rather than model polling, and report changed evidence instead of repeating unchanged status.",
    ],
    async execute(_id, params) {
      const runtime: GoalRuntime = requireRuntime(state);
      runtime.startFromAgent(params.objective);
      return {
        content: [{ type: "text", text: goalGuidance(runtime.state) }],
        details: { goal: runtime.state },
      };
    },
  });
  pi.registerTool({
    name: "get_goal",
    label: "Get Goal",
    description:
      "Read the current session goal and its usage. Internal tmux ownership history is summarized as trackedTaskCount, not a work plan or live-job count. Does not create a goal.",
    executionMode: "parallel",
    parameters: Type.Object({}),
    async execute() {
      const goal = requireRuntime(state).state;
      return {
        content: [{ type: "text", text: goalContext(goal) }],
        details: { goal },
      };
    },
  });
  pi.registerTool({
    name: "update_goal",
    label: "Audit Goal",
    description:
      "Audit the goal as verified complete or report the same genuine blocker once per turn. Completion is accepted even for a stopped goal, because closing it is bookkeeping rather than resumption. Three consecutive blocked turns stop continuation. Cannot resume or replace goals.",
    executionMode: "sequential",
    parameters: Type.Object({
      status: Type.Union([Type.Literal("complete"), Type.Literal("blocked")]),
      reason: Type.String({
        minLength: 1,
        description:
          "Completion evidence, or a stable unchanged blocker reason.",
      }),
    }),
    async execute(_id, params) {
      const runtime: GoalRuntime = requireRuntime(state);
      runtime.update(params.status, params.reason);
      return {
        content: [{ type: "text", text: goalSummary(runtime.state) }],
        details: { goal: runtime.state },
      };
    },
  });
  pi.registerTool({
    name: "goal_wait",
    label: "Wait for Goal",
    description:
      "Schedule a justified later goal check (60–3,600 seconds). Prefer live tmux notifications or existing loop pacing. Never use while immediately actionable work remains.",
    executionMode: "sequential",
    parameters: Type.Object({
      delaySeconds: Type.Integer({ minimum: 60, maximum: 3600 }),
      reason: Type.String({ minLength: 1 }),
    }),
    async execute(_id, params) {
      const runtime: GoalRuntime = requireRuntime(state);
      runtime.wait(params);
      return {
        content: [
          {
            type: "text",
            text: "Goal check scheduled; no duplicate loop wakeup is needed.",
          },
        ],
        details: { goal: runtime.state },
      };
    },
  });
}

export default function goalExtension(pi: GoalExtensionHost): void {
  const state: BridgeState = {
    runtime: null,
    compacting: false,
    uiBusy: false,
  };
  registerTools(pi, state);
  pi.registerCommand("goal", {
    description: GOAL_USAGE,
    handler: async (args, context) => {
      try {
        await command({ args, context, state });
      } catch (error: unknown) {
        context.ui.notify(
          error instanceof Error ? error.message : "Goal command failed.",
          "error",
        );
      }
    },
  });
  pi.on("session_start", (_event, context) => attach({ pi, state, context }));
  pi.on("session_tree", (_event, context) => attach({ pi, state, context }));
  pi.on("session_shutdown", () => {
    state.runtime?.shutdown();
    state.runtime = null;
  });
  pi.on("input", (event) => {
    if (event.source !== "extension") {
      state.runtime?.invalidateTicket();
      return;
    }
    if (!event.text.startsWith(GOAL_MESSAGE_PREFIX)) return;
    return state.runtime?.accept(event.text) === true
      ? { action: "continue" }
      : { action: "handled" };
  });
  // A system message here is hoisted into the leading prompt, so a changed goal state
  // would rewrite the provider's prompt prefix and drop its cache. Ride at the tail instead:
  // attach inside a trailing toolResult to preserve assistant -> tool -> assistant turn
  // structure (avoiding synthetic user turns mid-tool-loop that destabilize reasoning models).
  pi.on("context_with_system", (event) => {
    const guidance: string = goalGuidance(state.runtime?.state ?? null);
    if (guidance.length === 0) return undefined;
    const last = event.messages.at(-1);
    if (last !== undefined && last.role === "toolResult") {
      return {
        messages: [
          ...event.messages.slice(0, -1),
          {
            ...last,
            content: [
              ...last.content,
              { type: "text", text: `\n\n${guidance}` },
            ],
          },
        ],
      };
    }
    return {
      messages: [
        ...event.messages,
        {
          role: "user",
          content: guidance,
          timestamp: Date.now(),
        },
      ],
    };
  });
  pi.on("agent_start", () => state.runtime?.begin());
  pi.on("message_end", (event) =>
    state.runtime?.recordTokens(usageTokens(event.message)),
  );
  pi.on("tool_execution_end", (event) =>
    state.runtime?.recordTool(event.toolName, event.isError),
  );
  pi.on("agent_end", (event) => state.runtime?.end(runError(event.messages)));
  pi.on("agent_settled", () => state.runtime?.settled());
  pi.on("session_before_compact", () => {
    state.compacting = true;
  });
  pi.on("session_compact", (event) => {
    state.compacting = false;
    state.runtime?.recordTokens(usageTokens(event.compactionEntry));
    state.runtime?.compactionFinished(true);
  });
  pi.on("session_compact_failed", () => {
    state.compacting = false;
    state.runtime?.compactionFinished(false);
  });
  pi.on("ui_prompt_start", () => {
    state.uiBusy = true;
  });
  pi.on("ui_prompt_end", () => {
    state.uiBusy = false;
  });
}
