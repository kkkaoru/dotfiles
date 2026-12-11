// This TypeScript file is executed with Bun.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { listSessionFiles, parseSessionFile } from "./corpus.ts";
import { readSessionEventWindow, searchSessionEvents, searchWorkspaceSessions } from "./search.ts";

const tempDirs: string[] = [];

function makeSessionDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "pi-session-search-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function writeJsonl(dir: string, filename: string, entries: readonly unknown[]): string {
  const filePath = path.join(dir, filename);
  const lines = entries.map((entry) => (typeof entry === "string" ? entry : JSON.stringify(entry)));
  writeFileSync(filePath, `${lines.join("\n")}\n`);
  return filePath;
}

it("lists session files, parses messages/compactions/toolCalls, and ignores malformed JSONL", () => {
  const dir = makeSessionDir();
  expect(listSessionFiles(path.join(dir, "missing"))).toStrictEqual([]);

  const filePath = writeJsonl(dir, "2026-12-11T00-00-00Z_abc12345.jsonl", [
    { type: "session", id: "abc12345" },
    { type: "message", timestamp: "t1", message: { role: "user", content: "Fix auth bug" } },
    {
      type: "message",
      timestamp: "t2",
      message: {
        role: "assistant",
        content: [
          { type: "text", text: "Checking login." },
          { type: "toolCall", name: "read" },
          { type: "image", data: "abc" },
          null,
        ],
      },
    },
    {
      type: "message",
      timestamp: "t3",
      message: { role: "toolResult", toolName: "read", content: [{ type: "text", text: "token" }] },
    },
    { type: "message", message: { content: 123 } },
    { type: "compaction", timestamp: "t4", summary: "Compacted auth summary." },
    "{truncated-json",
  ]);
  writeFileSync(path.join(dir, "plain.jsonl"), '{"type":"message","message":{"content":"bare"}}\n');
  mkdirSync(path.join(dir, "dir.jsonl"));
  symlinkSync(path.join(dir, "does-not-exist"), path.join(dir, "broken.jsonl"));
  writeFileSync(path.join(dir, "notes.txt"), "ignored");

  const files = listSessionFiles(dir);
  expect(files).toHaveLength(2);
  expect(files.map((file) => file.sessionId).toSorted()).toStrictEqual(["abc12345", "plain"]);

  const events = parseSessionFile(filePath);
  expect(events).toHaveLength(4);
  expect(events[1]?.text).toContain("[tool:read]");
  expect(events[2]?.kind).toBe("toolResult:read");
  expect(events[3]?.kind).toBe("compaction");
});

it("searches across workspace sessions, inside one session, and reads bounded event windows", () => {
  const dir = makeSessionDir();
  writeJsonl(dir, "2026-12-10_sess-old.jsonl", [
    {
      type: "message",
      timestamp: "2026-12-10",
      message: { role: "user", content: "Deploy redis cache" },
    },
    {
      type: "message",
      timestamp: "2026-12-10",
      message: {
        role: "assistant",
        content: [
          {
            type: "text",
            text: `${"prefix ".repeat(30)}redis cache timeout fixed redis cache${" suffix".repeat(30)}`,
          },
        ],
      },
    },
    { type: "compaction", summary: "Redis cache migration completed." },
  ]);
  writeJsonl(dir, "2026-12-09_sess-two.jsonl", [
    {
      type: "message",
      message: {
        role: "user",
        content: `redis cache ${"trailing ".repeat(40)}`,
      },
    },
  ]);
  writeJsonl(dir, "2026-12-11_sess-cur.jsonl", [
    { type: "message", message: { role: "user", content: "Current redis task" } },
  ]);

  expect(searchWorkspaceSessions(dir, "   ")).toContain("at least one search term");
  expect(searchWorkspaceSessions(dir, "nonexistent-keyword")).toContain("No matching sessions");

  const cross = searchWorkspaceSessions(dir, "redis cache", { excludeSessionId: "sess-cur" });
  expect(cross).toContain("[sess-old]");
  expect(cross).toContain("[sess-two]");
  expect(cross).toContain("line=2");
  expect(cross).not.toContain("sess-cur");

  expect(searchSessionEvents(dir, "sess-old", "  ")).toContain("at least one search term");
  expect(searchSessionEvents(dir, "unknown-id", "redis")).toContain("not found");
  expect(searchSessionEvents(dir, "sess-old", "nomatch")).toContain("No matching events");

  const within = searchSessionEvents(dir, "sess-o", "redis cache", 5);
  expect(within).toContain("line=2");
  expect(within).toContain("line=3");
});

it("reads bounded event windows and truncates oversized windows safely", () => {
  const dir = makeSessionDir();
  writeJsonl(dir, "2026-12-10_sess-old.jsonl", [
    { type: "message", timestamp: "t1", message: { role: "user", content: "First" } },
    { type: "message", timestamp: "t2", message: { role: "assistant", content: "Second" } },
    { type: "compaction", summary: "Third" },
  ]);
  expect(readSessionEventWindow(dir, "unknown", 1)).toContain("not found");
  expect(readSessionEventWindow(dir, "sess-old", 99)).toContain("was not found");
  const windowText = readSessionEventWindow(dir, "sess-old", 2, { before: 1, after: 1 });
  expect(windowText).toContain("=== line 1");
  expect(windowText).toContain("=== line 2");
  expect(windowText).toContain("=== line 3");

  writeJsonl(dir, "2026-12-11_sess-big.jsonl", [
    { type: "message", message: { role: "user", content: "x".repeat(20_000) } },
  ]);
  expect(readSessionEventWindow(dir, "sess-big", 1)).toContain("truncated to 16000 chars");
});
