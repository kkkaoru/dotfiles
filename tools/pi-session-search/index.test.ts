// This TypeScript file is executed with Bun.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import sessionSearch, { registerSessionSearch, type SessionSearchHost } from "./index.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

interface RegisteredToolStub {
  readonly name: string;
  readonly exposure?: string;
  readonly executionMode?: string;
  readonly execute: (
    id: string,
    params: Record<string, unknown>,
    signal: undefined,
    onUpdate: undefined,
    ctx: { sessionManager: { getSessionDir: () => string; getSessionId: () => string } },
  ) => Promise<{ readonly content: readonly { readonly text: string }[] }>;
}

function getTool(tools: ReadonlyMap<string, RegisteredToolStub>, name: string): RegisteredToolStub {
  const tool = tools.get(name);
  if (tool === undefined) {
    throw new Error(`Missing tool ${name}`);
  }
  return tool;
}

it("registers all three deferred parallel tools and executes queries over workspace sessions", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "pi-session-search-ext-"));
  tempDirs.push(dir);
  writeFileSync(
    path.join(dir, "2026-12-10_prev-1.jsonl"),
    `${JSON.stringify({ type: "message", timestamp: "t1", message: { role: "user", content: "Investigate compaction" } })}\n`,
  );

  const tools = new Map<string, RegisteredToolStub>();
  registerSessionSearch({
    registerTool: (tool: RegisteredToolStub) => {
      tools.set(tool.name, tool);
    },
  } as unknown as SessionSearchHost);

  expect([...tools.keys()]).toStrictEqual([
    "session_search",
    "session_event_search",
    "session_event_read",
  ]);
  for (const tool of tools.values()) {
    expect(tool.exposure).toBe("deferred");
    expect(tool.executionMode).toBe("parallel");
  }

  const ctx = {
    sessionManager: {
      getSessionDir: () => dir,
      getSessionId: () => "cur-1",
    },
  };

  const searchRes = await getTool(tools, "session_search").execute(
    "c1",
    { query: "compaction", limit: 5, includeCurrent: true },
    undefined,
    undefined,
    ctx,
  );
  expect(searchRes.content[0]?.text).toContain("[prev-1]");

  const defaultSearchRes = await getTool(tools, "session_search").execute(
    "c1b",
    { query: "compaction" },
    undefined,
    undefined,
    ctx,
  );
  expect(defaultSearchRes.content[0]?.text).toContain("[prev-1]");

  const eventRes = await getTool(tools, "session_event_search").execute(
    "c2",
    { sessionId: "prev-1", query: "compaction" },
    undefined,
    undefined,
    ctx,
  );
  expect(eventRes.content[0]?.text).toContain("line=1");

  const readRes = await getTool(tools, "session_event_read").execute(
    "c3",
    { sessionId: "prev-1", line: 1, before: 0, after: 0 },
    undefined,
    undefined,
    ctx,
  );
  expect(readRes.content[0]?.text).toContain("Investigate compaction");

  const readDefaultRes = await getTool(tools, "session_event_read").execute(
    "c4",
    { sessionId: "prev-1", line: 1 },
    undefined,
    undefined,
    ctx,
  );
  expect(readDefaultRes.content[0]?.text).toContain("Investigate compaction");
});

it("wires the default export cleanly", () => {
  const registerTool = vi.fn();
  sessionSearch({ registerTool } as unknown as Parameters<typeof sessionSearch>[0]);
  expect(registerTool).toHaveBeenCalledTimes(3);
});
