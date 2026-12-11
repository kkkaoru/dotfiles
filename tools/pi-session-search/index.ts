// This TypeScript file is executed with Bun.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  readSessionEventWindow,
  searchSessionEvents,
  searchWorkspaceSessions,
} from "./src/search.ts";

const SessionSearchSchema = Type.Object({
  query: Type.String({ description: "Space-separated keywords that must all match an event." }),
  limit: Type.Optional(
    Type.Integer({ minimum: 1, maximum: 25, description: "Maximum sessions to return." }),
  ),
  includeCurrent: Type.Optional(
    Type.Boolean({ description: "Include the active session in results (default false)." }),
  ),
});

const SessionEventSearchSchema = Type.Object({
  sessionId: Type.String({ description: "Session ID (full or unique prefix)." }),
  query: Type.String({ description: "Space-separated keywords that must all match an event." }),
  limit: Type.Optional(
    Type.Integer({ minimum: 1, maximum: 30, description: "Maximum matching events to return." }),
  ),
});

const SessionEventReadSchema = Type.Object({
  sessionId: Type.String({ description: "Session ID (full or unique prefix)." }),
  line: Type.Integer({ minimum: 1, description: "1-based JSONL line number to read." }),
  before: Type.Optional(
    Type.Integer({ minimum: 0, maximum: 10, description: "Preceding events to include." }),
  ),
  after: Type.Optional(
    Type.Integer({ minimum: 0, maximum: 10, description: "Following events to include." }),
  ),
});

export type SessionSearchHost = Pick<ExtensionAPI, "registerTool">;

/**
 * Registers workspace-scoped cross-session search tools (`session_search`, `session_event_search`,
 * `session_event_read`) ported from deepseek-harness `tool-session-query`, using Pi 1.9.1's native
 * `exposure: "deferred"` and `executionMode: "parallel"` so they add zero schema bloat until needed.
 */
export function registerSessionSearch(pi: SessionSearchHost): void {
  pi.registerTool({
    name: "session_search",
    label: "session_search",
    description:
      "Search prior Pi sessions in this workspace for decisions, errors, paths, or compacted summaries; returns the strongest matching event per session.",
    exposure: "deferred",
    executionMode: "parallel",
    parameters: SessionSearchSchema,
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const sessionDir = ctx.sessionManager.getSessionDir();
      const excludeSessionId =
        params.includeCurrent === true ? undefined : ctx.sessionManager.getSessionId();
      const text = searchWorkspaceSessions(sessionDir, params.query, {
        ...(params.limit === undefined ? {} : { limit: params.limit }),
        ...(excludeSessionId === undefined ? {} : { excludeSessionId }),
      });
      return { content: [{ type: "text", text }], details: { sessionDir } };
    },
  });

  pi.registerTool({
    name: "session_event_search",
    label: "session_event_search",
    description:
      "Search matching message and compaction events inside one specific Pi session in this workspace.",
    exposure: "deferred",
    executionMode: "parallel",
    parameters: SessionEventSearchSchema,
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const sessionDir = ctx.sessionManager.getSessionDir();
      const text = searchSessionEvents(sessionDir, params.sessionId, params.query, params.limit);
      return { content: [{ type: "text", text }], details: { sessionId: params.sessionId } };
    },
  });

  pi.registerTool({
    name: "session_event_read",
    label: "session_event_read",
    description:
      "Read one unabridged event and bounded surrounding events from a Pi session by JSONL line number.",
    exposure: "deferred",
    executionMode: "parallel",
    parameters: SessionEventReadSchema,
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const sessionDir = ctx.sessionManager.getSessionDir();
      const text = readSessionEventWindow(sessionDir, params.sessionId, params.line, {
        ...(params.before === undefined ? {} : { before: params.before }),
        ...(params.after === undefined ? {} : { after: params.after }),
      });
      return {
        content: [{ type: "text", text }],
        details: { sessionId: params.sessionId, line: params.line },
      };
    },
  });
}

export default function sessionSearch(pi: ExtensionAPI): void {
  registerSessionSearch(pi);
}
