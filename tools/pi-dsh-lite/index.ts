/** Runs with bun. Low-overhead DeepSeek-harness first-turn anchoring for Pi. */

import type {
  AgentEndEvent,
  BeforeAgentStartEvent,
  BeforeProviderRequestEvent,
  ExtensionAPI,
  MessageEndEvent,
  ModelSelectEvent,
  SessionShutdownEvent,
  SessionStartEvent,
  ToolInfo,
} from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { readConfig, matchesModel, type LiteConfig } from "./src/config.ts";
import { COMMAND_NAME } from "./src/constants.ts";
import type { CommandView, SessionView } from "./src/context.ts";
import { convertDsmlAssistantMessage } from "./src/dsml.ts";
import { registerEditor, type EditorTool } from "./src/editor.ts";
import { rewriteFirstRequest } from "./src/payload.ts";
import { shouldPromote } from "./src/promotion.ts";
import {
  effectiveEnabled,
  freshState,
  markPromoted,
  setSessionEnabled,
  type SessionState,
} from "./src/state.ts";
import { applyToolSurface } from "./src/tool-surface.ts";

type SessionMap = Map<string, SessionState>;
type ToolSurface = Pick<ExtensionAPI, "getActiveTools" | "getAllTools" | "setActiveTools">;

interface CommandOptions {
  description?: string;
  handler: (args: string, ctx: CommandView) => Promise<void>;
}

type SessionHandler<TEvent> = (event: TEvent, ctx: SessionView) => unknown;

export interface ExtensionHost {
  registerTool: (tool: EditorTool) => void;
  registerCommand: (name: string, options: CommandOptions) => void;
  on: {
    (event: "session_start", handler: SessionHandler<SessionStartEvent>): void;
    (event: "before_agent_start", handler: SessionHandler<BeforeAgentStartEvent>): void;
    (event: "message_end", handler: SessionHandler<MessageEndEvent>): void;
    (event: "before_provider_request", handler: SessionHandler<BeforeProviderRequestEvent>): void;
    (event: "agent_end", handler: SessionHandler<AgentEndEvent>): void;
    (event: "model_select", handler: SessionHandler<ModelSelectEvent>): void;
    (event: "session_shutdown", handler: SessionHandler<SessionShutdownEvent>): void;
  };
  getActiveTools: () => string[];
  getAllTools: () => ToolInfo[];
  setActiveTools: (toolNames: string[]) => void;
}

function sessionId(ctx: SessionView): string {
  return ctx.sessionManager.getSessionId();
}

function current(sessions: SessionMap, ctx: SessionView): SessionState {
  const id = sessionId(ctx);
  const existing = sessions.get(id);
  if (existing) {
    return existing;
  }
  const state = freshState();
  sessions.set(id, state);
  return state;
}

function update(sessions: SessionMap, ctx: SessionView, state: SessionState): void {
  sessions.set(sessionId(ctx), state);
}

function enabledFor(ctx: SessionView, state: SessionState, config: LiteConfig): boolean {
  return (
    effectiveEnabled(state, config.enabled) && matchesModel(ctx.model ?? {}, config.modelPatterns)
  );
}

function refresh(
  pi: ToolSurface,
  ctx: SessionView,
  sessions: SessionMap,
  config: LiteConfig,
): SessionState {
  let state = current(sessions, ctx);
  const enabled = enabledFor(ctx, state, config);
  if (enabled && !state.promoted && shouldPromote(ctx)) {
    state = markPromoted(state);
  }
  state = applyToolSurface(pi, state, enabled);
  update(sessions, ctx, state);
  return state;
}

function convertAssistant(
  pi: ToolSurface,
  message: AssistantMessage,
): AssistantMessage | undefined {
  const active = new Set(pi.getActiveTools());
  const tools = pi
    .getAllTools()
    .filter((tool) => active.has(tool.name))
    .map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }));
  return convertDsmlAssistantMessage(message, tools);
}

function overrideText(value: boolean | undefined): string {
  if (value === undefined) {
    return "default";
  }
  return value ? "on" : "off";
}

function statusText(state: SessionState, enabled: boolean): string {
  const phase = state.promoted ? "released" : "first-turn anchor";
  return `dsh-lite: ${enabled ? "enabled" : "disabled"} (${overrideText(state.sessionEnabled)}), ${phase}`;
}

function handleCommand(
  pi: ToolSurface,
  sessions: SessionMap,
  config: LiteConfig,
  args: string,
  ctx: CommandView,
): void {
  let state = current(sessions, ctx);
  const command = args.trim().toLowerCase();
  if (command === "on" || command === "off") {
    state = setSessionEnabled(state, command === "on");
    state = applyToolSurface(pi, state, command === "on" && enabledFor(ctx, state, config));
  } else if (command !== "" && command !== "status") {
    ctx.ui.notify("Usage: /dsh-lite [on|off|status]", "warning");
    return;
  }
  update(sessions, ctx, state);
  ctx.ui.notify(statusText(state, enabledFor(ctx, state, config)), "info");
}

export function register(pi: ExtensionHost, config: LiteConfig): void {
  const sessions: SessionMap = new Map();
  registerEditor(pi);
  pi.registerCommand(COMMAND_NAME, {
    description: "Show or override the low-overhead DeepSeek first-turn anchor",
    handler: async (args, ctx) => handleCommand(pi, sessions, config, args, ctx),
  });

  pi.on("session_start", async (_event, ctx) => {
    sessions.set(sessionId(ctx), freshState());
    refresh(pi, ctx, sessions, config);
  });

  pi.on("before_agent_start", async (_event, ctx) => {
    refresh(pi, ctx, sessions, config);
  });

  pi.on("message_end", async (event, ctx) => {
    let state = current(sessions, ctx);
    const enabled = enabledFor(ctx, state, config);
    if (!enabled || state.promoted || event.message.role !== "assistant") {
      return;
    }
    const replacement = convertAssistant(pi, event.message);
    state = applyToolSurface(pi, markPromoted(state), false);
    update(sessions, ctx, state);
    return replacement ? { message: replacement } : undefined;
  });

  pi.on("before_provider_request", async (event, ctx) => {
    const state = current(sessions, ctx);
    if (!enabledFor(ctx, state, config) || state.promoted) {
      return;
    }
    return rewriteFirstRequest(event.payload);
  });

  pi.on("agent_end", async (_event, ctx) => {
    refresh(pi, ctx, sessions, config);
  });

  pi.on("model_select", async (event, ctx) => {
    const state = current(sessions, ctx);
    const enabled =
      effectiveEnabled(state, config.enabled) && matchesModel(event.model, config.modelPatterns);
    update(sessions, ctx, applyToolSurface(pi, state, enabled));
  });

  pi.on("session_shutdown", async (_event, ctx) => {
    const state = current(sessions, ctx);
    if (state.previousTools !== undefined) {
      applyToolSurface(pi, state, false);
    }
    sessions.delete(sessionId(ctx));
  });
}

export default function dshLite(pi: ExtensionHost, config: LiteConfig = readConfig()): void {
  register(pi, config);
}
