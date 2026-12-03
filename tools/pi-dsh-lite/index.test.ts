/** Runs with bun. Lifecycle tests for the dsh-lite extension orchestration. */

import type {
  AgentEndEvent,
  BeforeAgentStartEvent,
  BeforeProviderRequestEvent,
  MessageEndEvent,
  ModelSelectEvent,
  SessionShutdownEvent,
  SessionStartEvent,
  ToolInfo,
} from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { Type } from "typebox";
import dshLite, {
  type CommandOptions,
  type ExtensionHost,
  type SessionHandler,
  register,
} from "./index.ts";
import { DSH_TOOLS, MINIMAL_SYSTEM_PROMPT } from "./src/constants.ts";
import type { CommandView, SessionView } from "./src/context.ts";
import type { EditorTool } from "./src/editor.ts";

type AnyHandler = (event: unknown, ctx: SessionView) => unknown;

function toolInfo(name: string): ToolInfo {
  return {
    name,
    description: name,
    parameters: Type.Object({}),
    exposure: "direct",
    sourceInfo: {
      path: `builtin:${name}`,
      source: "builtin",
      scope: "temporary",
      origin: "top-level",
    },
  };
}

class FakeHost implements ExtensionHost {
  readonly handlers = new Map<string, AnyHandler>();
  readonly commands = new Map<string, CommandOptions>();
  readonly tools: EditorTool[] = [];
  readonly setCalls: string[][] = [];
  readonly notifications: string[] = [];
  private active: string[];
  private readonly all: string[];

  constructor(active: string[], all: string[] = active) {
    this.active = [...active];
    this.all = all;
  }

  registerTool(tool: EditorTool): void {
    this.tools.push(tool);
  }

  registerCommand(name: string, options: CommandOptions): void {
    this.commands.set(name, options);
  }

  getActiveTools(): string[] {
    return [...this.active];
  }

  getAllTools(): ToolInfo[] {
    return this.all.map((name) => toolInfo(name));
  }

  setActiveTools(names: string[]): void {
    this.setCalls.push([...names]);
    this.active = [...names];
  }

  on(event: "session_start", handler: SessionHandler<SessionStartEvent>): void;
  on(event: "before_agent_start", handler: SessionHandler<BeforeAgentStartEvent>): void;
  on(event: "message_end", handler: SessionHandler<MessageEndEvent>): void;
  on(event: "before_provider_request", handler: SessionHandler<BeforeProviderRequestEvent>): void;
  on(event: "agent_end", handler: SessionHandler<AgentEndEvent>): void;
  on(event: "model_select", handler: SessionHandler<ModelSelectEvent>): void;
  on(event: "session_shutdown", handler: SessionHandler<SessionShutdownEvent>): void;
  on(event: string, handler: AnyHandler): void {
    this.handlers.set(event, handler);
  }

  fire(event: string, payload: unknown, ctx: SessionView): unknown {
    const handler = this.handlers.get(event);
    if (!handler) {
      throw new Error(`missing handler: ${event}`);
    }
    return handler(payload, ctx);
  }

  notify(message: string): void {
    this.notifications.push(message);
  }
}

function view(entries: unknown[] = []): SessionView & CommandView {
  return {
    sessionManager: {
      getSessionId: () => "session-1",
      getBranch: () => entries as never,
    },
    model: { id: "deepseek-v4", name: "DeepSeek", provider: "test" },
    ui: { notify: () => undefined },
  };
}

function assistant(text: string): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "openai-completions",
    provider: "test",
    model: "deepseek-v4",
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "toolUse",
    timestamp: 1,
    responseId: "response-1",
  };
}

const DSML = '<invoke name="bash"><parameter name="command">ls</parameter></invoke>';

const LOADOUT = ["read", "bash", "edit", "write", "str_replace_editor"];
// The adapter owns str_replace_editor, so a release restores the rest.
const RELEASED = ["read", "bash", "edit", "write"];
const ASSISTANT_BRANCH = [{ type: "message", message: { role: "assistant" } }];

function setup(active: string[] = LOADOUT, enabled = true): FakeHost {
  const host = new FakeHost(active);
  register(host, { enabled, modelPatterns: ["deepseek"] });
  return host;
}

function commandHost(): { host: FakeHost; ctx: CommandView } {
  const host = setup();
  return {
    host,
    ctx: { ...view(), ui: { notify: (message) => host.notify(message) } },
  };
}

describe("register", () => {
  it("registers the editor tool and the command", () => {
    const host = setup();
    expect(host.tools).toHaveLength(1);
    expect(host.commands.has("dsh-lite")).toBe(true);
    expect(host.handlers.size).toBe(7);
  });
});

describe("session_start", () => {
  it("applies the bootstrap surface and saves the loadout", async () => {
    const host = setup();
    await host.fire("session_start", { reason: "startup" }, view());
    expect(host.setCalls).toStrictEqual([["bash", "str_replace_editor"]]);
  });

  it("does nothing when the extension is disabled", async () => {
    const host = setup(LOADOUT, false);
    await host.fire("session_start", { reason: "startup" }, view());
    expect(host.setCalls).toStrictEqual([]);
  });

  it("does nothing for a non-matching model", async () => {
    const host = setup();
    const ctx = { ...view(), model: { id: "gpt-5", provider: "openai" } };
    await host.fire("session_start", { reason: "startup" }, ctx);
    expect(host.setCalls).toStrictEqual([]);
  });

  it("keeps only available bootstrap tools", async () => {
    const host = setup(["read", "bash"]);
    await host.fire("session_start", { reason: "startup" }, view());
    expect(host.setCalls).toStrictEqual([["bash"]]);
  });

  it("releases immediately when the branch already has an assistant turn", async () => {
    const host = setup();
    const ctx = view([{ type: "message", message: { role: "assistant" } }]);
    await host.fire("session_start", { reason: "resume" }, ctx);
    expect(host.setCalls).toStrictEqual([]);
  });
});

describe("before_provider_request", () => {
  it("rewrites the first request only", async () => {
    const host = setup();
    const ctx = view();
    await host.fire("session_start", { reason: "startup" }, ctx);
    const payload = {
      messages: [{ role: "system", content: "long prompt" }],
      tools: [{ type: "function", function: { name: "read" } }],
    };
    const rewritten = await host.fire("before_provider_request", { payload }, ctx);
    expect(rewritten).toStrictEqual({
      messages: [{ role: "system", content: MINIMAL_SYSTEM_PROMPT }],
      tools: DSH_TOOLS.map((tool) => ({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        },
      })),
    });
  });

  it("leaves later requests untouched after promotion", async () => {
    const host = setup();
    const ctx = view();
    await host.fire("session_start", { reason: "startup" }, ctx);
    await host.fire("message_end", { message: assistant("done") }, ctx);
    expect(await host.fire("before_provider_request", { payload: {} }, ctx)).toBeUndefined();
  });

  it("does not rewrite when disabled", async () => {
    const host = setup(LOADOUT, false);
    const ctx = view();
    expect(await host.fire("before_provider_request", { payload: {} }, ctx)).toBeUndefined();
  });
});

describe("message_end", () => {
  it("converts DSML text, promotes, and restores the loadout", async () => {
    const host = setup();
    const ctx = view();
    await host.fire("session_start", { reason: "startup" }, ctx);
    host.setCalls.length = 0;

    const result = await host.fire("message_end", { message: assistant(DSML) }, ctx);
    expect(result).toStrictEqual({
      message: {
        ...assistant(DSML),
        content: [
          {
            type: "toolCall",
            id: "dsml-response-1-0",
            name: "bash",
            arguments: { command: "ls" },
          },
        ],
      },
    });
    expect(host.setCalls).toStrictEqual([RELEASED]);
  });

  it("returns no replacement when the text holds no call", async () => {
    const host = setup();
    const ctx = view();
    await host.fire("session_start", { reason: "startup" }, ctx);
    expect(await host.fire("message_end", { message: assistant("plain") }, ctx)).toBeUndefined();
  });

  it("ignores non-assistant messages", async () => {
    const host = setup();
    const ctx = view();
    await host.fire("session_start", { reason: "startup" }, ctx);
    host.setCalls.length = 0;
    const result = await host.fire("message_end", { message: { role: "user" } }, ctx);
    expect(result).toBeUndefined();
    expect(host.setCalls).toStrictEqual([]);
  });

  it("ignores messages once promoted", async () => {
    const host = setup();
    const ctx = view();
    await host.fire("session_start", { reason: "startup" }, ctx);
    await host.fire("message_end", { message: assistant("plain") }, ctx);
    expect(await host.fire("message_end", { message: assistant(DSML) }, ctx)).toBeUndefined();
  });
});

describe("agent_end", () => {
  it("releases the anchor after assistant activity", async () => {
    const host = setup();
    await host.fire("session_start", { reason: "startup" }, view());
    host.setCalls.length = 0;
    await host.fire("agent_end", { message: assistant("done") }, view(ASSISTANT_BRANCH));
    expect(host.setCalls).toStrictEqual([RELEASED]);
  });

  it("keeps the anchor before any assistant turn", async () => {
    const host = setup();
    const ctx = view();
    await host.fire("agent_end", { message: assistant("done") }, ctx);
    expect(host.setCalls).toStrictEqual([["bash", "str_replace_editor"]]);
  });
});

describe("model_select", () => {
  it("restores the loadout when switching to an unsupported model", async () => {
    const host = setup();
    const ctx = view();
    await host.fire("session_start", { reason: "startup" }, ctx);
    host.setCalls.length = 0;
    await host.fire("model_select", { model: { id: "gpt-5" } }, ctx);
    expect(host.setCalls).toStrictEqual([RELEASED]);
  });

  it("applies the anchor when switching to a supported model", async () => {
    const host = setup();
    const ctx = view();
    await host.fire("model_select", { model: { id: "deepseek-v4" } }, ctx);
    expect(host.setCalls).toStrictEqual([["bash", "str_replace_editor"]]);
  });
});

describe("session_shutdown", () => {
  it("restores a live anchor before dropping session state", async () => {
    const host = setup();
    const ctx = view();
    await host.fire("session_start", { reason: "startup" }, ctx);
    host.setCalls.length = 0;
    await host.fire("session_shutdown", { reason: "quit" }, ctx);
    expect(host.setCalls).toStrictEqual([RELEASED]);
  });

  it("leaves an already released surface alone", async () => {
    const host = setup();
    const ctx = view();
    await host.fire("session_shutdown", { reason: "quit" }, ctx);
    expect(host.setCalls).toStrictEqual([]);
  });
});

describe("command", () => {
  it("reports status", async () => {
    const { host, ctx } = commandHost();
    await host.fire("session_start", { reason: "startup" }, ctx);
    await host.commands.get("dsh-lite")?.handler("", ctx);
    expect(host.notifications).toStrictEqual(["dsh-lite: enabled (default), first-turn anchor"]);
  });

  it("reports status with an explicit argument", async () => {
    const { host, ctx } = commandHost();
    await host.commands.get("dsh-lite")?.handler("status", ctx);
    expect(host.notifications[0]).toContain("enabled");
  });

  it("turns the anchor off for the session", async () => {
    const { host, ctx } = commandHost();
    await host.fire("session_start", { reason: "startup" }, ctx);
    host.setCalls.length = 0;
    await host.commands.get("dsh-lite")?.handler("off", ctx);
    expect(host.setCalls).toStrictEqual([RELEASED]);
    expect(host.notifications[0]).toBe("dsh-lite: disabled (off), first-turn anchor");
  });

  it("turns the anchor back on for the session", async () => {
    const { host, ctx } = commandHost();
    await host.fire("session_start", { reason: "startup" }, ctx);
    await host.commands.get("dsh-lite")?.handler("off", ctx);
    host.setCalls.length = 0;
    host.notifications.length = 0;
    await host.commands.get("dsh-lite")?.handler("on", ctx);
    expect(host.setCalls).toStrictEqual([["bash", "str_replace_editor"]]);
    expect(host.notifications[0]).toBe("dsh-lite: enabled (on), first-turn anchor");
  });

  it("rejects unknown arguments with usage", async () => {
    const { host, ctx } = commandHost();
    await host.commands.get("dsh-lite")?.handler("bogus", ctx);
    expect(host.notifications).toStrictEqual(["Usage: /dsh-lite [on|off|status]"]);
  });

  it("reports a released session", async () => {
    const { host, ctx } = commandHost();
    await host.fire("session_start", { reason: "startup" }, ctx);
    await host.fire("message_end", { message: assistant("plain") }, ctx);
    await host.commands.get("dsh-lite")?.handler("status", ctx);
    expect(host.notifications[0]).toBe("dsh-lite: enabled (default), released");
  });

  it("keeps the anchor off when the model does not match", async () => {
    const { host, ctx } = commandHost();
    const unsupported: CommandView = { ...ctx, model: { id: "gpt-5" } };
    await host.commands.get("dsh-lite")?.handler("on", unsupported);
    expect(host.setCalls).toStrictEqual([]);
    expect(host.notifications[0]).toBe("dsh-lite: disabled (on), first-turn anchor");
  });
});

describe("before_agent_start", () => {
  it("re-applies the surface for the current phase", async () => {
    const host = setup();
    const ctx = view();
    await host.fire("before_agent_start", { prompt: "hi" }, ctx);
    expect(host.setCalls).toStrictEqual([["bash", "str_replace_editor"]]);
  });
});

describe("default export", () => {
  it("registers through the injected host and config", () => {
    const host = new FakeHost(LOADOUT);
    dshLite(host, { enabled: true, modelPatterns: ["deepseek"] });
    expect(host.commands.has("dsh-lite")).toBe(true);
    expect(host.tools).toHaveLength(1);
  });
});
