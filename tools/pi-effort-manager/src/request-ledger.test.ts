// This TypeScript file is executed with Bun.
import { Buffer } from "node:buffer";
import type { SessionBeforeCompactEvent } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";
import {
  isAutomatedUserMessage,
  retainedUserRequests,
  summaryWithoutRequests,
} from "./context-guard.ts";

const PREPARATION: SessionBeforeCompactEvent["preparation"] = {
  firstKeptEntryId: "kept",
  tokensBefore: 100_000,
  messagesToSummarize: [],
  turnPrefixMessages: [],
  isSplitTurn: false,
  settings: { enabled: true, reserveTokens: 4096, keepRecentTokens: 2000 },
  fileOps: { read: new Set(), written: new Set(), edited: new Set() },
};

it("returns no ledger when the model cannot afford the minimum request budget", () => {
  expect(retainedUserRequests(PREPARATION, 256)).toBe("");
});

it("retains text parts but not images from multipart requests", () => {
  expect(
    retainedUserRequests({
      ...PREPARATION,
      messagesToSummarize: [
        {
          role: "user",
          timestamp: 0,
          content: [
            { type: "text", text: "first" },
            { type: "image", data: "ignored", mimeType: "image/png" },
            { type: "text", text: "last" },
          ],
        },
      ],
    }),
  ).toMatch(/"first\\nlast"/u);
});

it("retains original user requests across repeated compactions without archiving tool output", () => {
  const first = retainedUserRequests({
    ...PREPARATION,
    messagesToSummarize: [
      { role: "user", content: "first request", timestamp: 0 },
      {
        role: "toolResult",
        toolCallId: "id",
        toolName: "bash",
        content: [{ type: "text", text: "massive tool output" }],
        isError: false,
        timestamp: 0,
      },
      { role: "user", content: "second request", timestamp: 0 },
    ],
  });
  expect(first).toMatch(/"first request"\n"second request"/u);
  expect(first).not.toMatch(/massive tool output/u);
  expect(
    retainedUserRequests({
      ...PREPARATION,
      previousSummary: `handoff${first}`,
      messagesToSummarize: [{ role: "user", content: "third request", timestamp: 0 }],
    }),
  ).toMatch(/"first request"\n"second request"\n"third request"/u);
});

it("does not confuse literal ledger tags in a user's request with the ledger boundary", () => {
  const first = retainedUserRequests({
    ...PREPARATION,
    messagesToSummarize: [
      {
        role: "user",
        content: "literal <retained-user-requests> and </retained-user-requests>",
        timestamp: 0,
      },
    ],
  });
  expect(summaryWithoutRequests(`handoff${first}`)).toBe("handoff");
  expect(summaryWithoutRequests("handoff <retained-user-requests> example")).toBe(
    "handoff <retained-user-requests> example",
  );
  expect(
    retainedUserRequests({
      ...PREPARATION,
      previousSummary: `handoff${first}`,
      messagesToSummarize: [{ role: "user", content: "latest", timestamp: 0 }],
    }),
  ).toMatch(/literal <retained-user-requests> and <\/retained-user-requests>[\s\S]*"latest"/u);
});

it("bounds Japanese requests for small models without dropping the newest request", () => {
  const requests = retainedUserRequests(
    {
      ...PREPARATION,
      messagesToSummarize: [{ role: "user", content: "🦊日本語".repeat(1200), timestamp: 0 }],
    },
    24_000,
  );
  expect(Buffer.byteLength(requests, "utf8")).toBeLessThan(3100);
  expect(requests).toMatch(/🦊日本語/u);
  expect(requests).toMatch(/request middle truncated; see original session/u);
  expect(requests).not.toMatch(/\uFFFD/u);
});

it("keeps both ends of a long request like Codex's middle truncation", () => {
  const requests = retainedUserRequests({
    ...PREPARATION,
    messagesToSummarize: [
      {
        role: "user",
        content: `initial instruction ${"x".repeat(10_000)} final requirement`,
        timestamp: 0,
      },
    ],
  });
  expect(requests).toMatch(/initial instruction/u);
  expect(requests).toMatch(/final requirement/u);
  expect(requests).toMatch(/request middle truncated; see original session/u);
});

it("retains a valid newest entry even when JSON escaping expands past a tiny budget", () => {
  const requests = retainedUserRequests(
    {
      ...PREPARATION,
      messagesToSummarize: [{ role: "user", content: "\u0000".repeat(1000), timestamp: 0 }],
    },
    1024,
  );
  expect(Buffer.byteLength(requests, "utf8")).toBeLessThan(129);
  expect(requests).toMatch(/request middle truncated; see original session/u);
  expect(requests).toMatch(/<retained-user-requests>\n"/u);
});

it("filters automated tmux, goal, and loop wakeups from both incoming and archived requests", () => {
  const automated = [
    "tmux completion batch: 3 tasks finished while Pi was busy (3 succeeded, 0 failed or orphaned).\nEarlier completion details coalesced: 2.",
    "tmux overdue check-in: 1 task(s) exceeded their estimated duration and have not completed.",
    "13:26 → 13:26 | cd /tmp && echo hi\nlog: /tmp/a.log\nstatus: /tmp/a.status",
    "12-09 23:55 → 12-10 00:05 | command_exit=124 | bash run.sh\nlog: /tmp/b.log\nstatus: /tmp/b.status",
    "14:24 → 14:35 | orphaned | bash run.sh\nlog: /tmp/c.log\nstatus: /tmp/c.status",
    "[pi-goal-continuation:edc38991-44f8-4d4a-92f2-f0d0b85472bc]\nContinue the goal.",
    "12-10 13:00 → 13:05 | loop=self-paced\nCheck the render.",
  ];
  expect(automated.every((message) => isAutomatedUserMessage(message))).toBe(true);
  expect(isAutomatedUserMessage("Check the tmux logs and fix the loop bug")).toBe(false);

  const staleArchive = [
    JSON.stringify(automated[0]),
    JSON.stringify("Keep this human request"),
    JSON.stringify(automated[5]),
    "unparseable-raw-entry",
  ].join("\n");
  const requests = retainedUserRequests({
    ...PREPARATION,
    previousSummary: `handoff\n\n<retained-user-requests>\n${staleArchive}\n</retained-user-requests>`,
    messagesToSummarize: [
      { role: "user", content: automated[2] ?? "", timestamp: 0 },
      { role: "user", content: automated[6] ?? "", timestamp: 1 },
      { role: "user", content: "Second human request", timestamp: 2 },
    ],
  });
  expect(requests).toMatch(
    /"Keep this human request"\nunparseable-raw-entry\n"Second human request"/u,
  );
  expect(requests).not.toMatch(/tmux completion batch|pi-goal-continuation|loop=self-paced/u);
});

it("caps the ledger at 8000 bytes and scales it against the usable window below reserveTokens", () => {
  const requests = retainedUserRequests(
    {
      ...PREPARATION,
      settings: { enabled: true, reserveTokens: 240_000, keepRecentTokens: 8000 },
      messagesToSummarize: Array.from({ length: 12 }, (_unused, index) => ({
        role: "user",
        content: `request-${String(index)} ${"a".repeat(500)}`,
        timestamp: index,
      })),
    },
    262_144,
  );
  // Usable window is 262_144 - 240_000 = 22_144, so budget is floor(22_144 / 8) = 2768 bytes.
  expect(Buffer.byteLength(requests, "utf8")).toBeLessThanOrEqual(2768);
  expect(requests).toMatch(/request-11/u);
});
