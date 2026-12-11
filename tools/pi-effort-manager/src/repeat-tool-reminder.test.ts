// This TypeScript file is executed with Bun.
import { expect, it } from "vitest";
import { canonicalizeToolArguments, RepeatToolReminder } from "./repeat-tool-reminder.ts";

it("canonicalizes nested JSON arguments regardless of key order", () => {
  expect(canonicalizeToolArguments({ second: 2, first: [{ zeta: 1, eta: 2 }] })).toBe(
    canonicalizeToolArguments({ first: [{ eta: 2, zeta: 1 }], second: 2 }),
  );
  expect(canonicalizeToolArguments(undefined)).toBe("null");
});

it("escalates from gentle to detailed reminders at configured thresholds and truncates long argument previews", () => {
  const reminder = new RepeatToolReminder({ thresholds: [3, 5], argumentsPreviewChars: 24 });
  const args = { path: "src/very/long/path/to/some/module.ts", limit: 200 };

  expect(reminder.observe("read", args, false)).toBeUndefined();
  expect(reminder.observe("read", { limit: 200, path: args.path }, false)).toBeUndefined();

  const gentle = reminder.observe("read", args, false);
  expect(gentle).toContain("repeating the exact same tool call");
  expect(gentle).not.toContain("consecutive_calls");

  expect(reminder.observe("read", args, false)).toBeUndefined();

  const detailed = reminder.observe("read", args, false);
  expect(detailed).toContain("- tool: read");
  expect(detailed).toContain("- consecutive_calls: 5");
  expect(detailed).toContain("… (+");
});

it("keeps excluded bookkeeping tools transparent and resets chain after succeeding polling tools", () => {
  const reminder = new RepeatToolReminder();
  const grepArgs = { pattern: "TODO" };

  expect(reminder.observe("grep", grepArgs, false)).toBeUndefined();
  expect(reminder.observe("grep", grepArgs, false)).toBeUndefined();
  // Excluded bookkeeping tools neither count nor reset the chain.
  expect(reminder.observe("update_goal", { status: "active" }, false)).toBeUndefined();
  expect(reminder.observe("timeline", { action: "list" }, false)).toBeUndefined();
  // Third grep still triggers threshold 3.
  expect(reminder.observe("grep", grepArgs, false)).toContain("repeating the exact same tool call");

  // Successful restartCountAfter polling tool resets the chain.
  expect(reminder.observe("tmux_check_in", { id: "job-1" }, false)).toBeUndefined();
  expect(reminder.observe("grep", grepArgs, false)).toBeUndefined();
  expect(reminder.observe("grep", grepArgs, false)).toBeUndefined();

  // Failed polling tool DOES count rather than resetting.
  expect(reminder.observe("tmux_check_in", { id: "missing" }, true)).toBeUndefined();
  expect(reminder.observe("tmux_check_in", { id: "missing" }, true)).toBeUndefined();
  expect(reminder.observe("tmux_check_in", { id: "missing" }, true)).toContain(
    "repeating the exact same tool call",
  );
});

it("validates configuration strictly and supports wildcards and manual reset", () => {
  expect(() => new RepeatToolReminder({ thresholds: [] })).toThrow(/must not be empty/u);
  expect(() => new RepeatToolReminder({ thresholds: [1] })).toThrow(/integer >= 2/u);
  expect(() => new RepeatToolReminder({ thresholds: [3, 3] })).toThrow(/duplicates/u);
  expect(() => new RepeatToolReminder({ argumentsPreviewChars: 0 })).toThrow(/integer >= 1/u);

  const custom = new RepeatToolReminder({
    thresholds: [4, 2],
    exclude: ["mcp_*"],
    argumentsPreviewChars: 100,
  });
  expect(custom.observe("mcp_list", { query: 1 }, false)).toBeUndefined();
  expect(custom.observe("bash", { command: "ls" }, false)).toBeUndefined();
  expect(custom.observe("bash", { command: "ls" }, false)).toContain("repeating the exact same");
  expect(custom.observe("bash", { command: "ls" }, false)).toBeUndefined();
  expect(custom.observe("bash", { command: "ls" }, false)).toContain('{"command":"ls"}');

  custom.reset();
  expect(custom.observe("bash", { command: "ls" }, false)).toBeUndefined();
});
