import { afterEach, expect, test, vi } from "vitest";

import { host, reset } from "./mocks/herdr.js";
import AgentLimits, {
  formatResetRemaining,
  parseAntigravity,
  parseAwsCost,
  parseColabUsage,
  parseFireworksUsage,
  parseGatewayCost,
  parseLimits,
  parseNexusUsage,
  parseOllamaBalance,
  shownWindows,
} from "../../.config/herdr-app/mods/agent-limits/main.js";

// Trimmed from real `codexbar usage --provider <p> --json` answers, account fields left out.
const CLAUDE = JSON.stringify([
  {
    provider: "claude",
    usage: {
      primary: { windowMinutes: 300, isSyntheticPlaceholder: true, usedPercent: 0 },
      secondary: { windowMinutes: 10080, usedPercent: 24, resetsAt: "2026-11-17T12:59:59Z" },
      tertiary: null,
    },
  },
]);
const GROK = JSON.stringify([
  {
    provider: "grok",
    usage: { primary: { windowMinutes: 10080, usedPercent: 0 }, secondary: null, tertiary: null },
  },
]);
// Ollama's /api/balance as it answers today.
const OLLAMA = JSON.stringify({
  included: {
    session: { remaining_percent: 87.6, resets_at: "2026-11-14T11:00:00Z" },
    weekly: { remaining_percent: 15, resets_at: "2026-11-16T00:00:00Z" },
  },
  purchased: { balance_usd: 0 },
});
// Trimmed from real `codexbar usage --provider codex --json`: the ChatGPT/Codex plan's monthly window.
const CODEX = JSON.stringify([
  {
    provider: "codex",
    usage: {
      primary: { windowMinutes: 43200, usedPercent: 61, resetsAt: "2026-11-25T12:25:27Z" },
      secondary: null,
      tertiary: null,
    },
  },
]);
const GO_ERROR = JSON.stringify([
  {
    provider: "opencodego",
    error: { code: 1, kind: "provider", message: "OpenCode Go API error: HTTP 500" },
  },
]);
// Grok's CLI proxy reports a percent and a reset without the window's length.
const GROK_NO_WINDOW = JSON.stringify([
  {
    provider: "grok",
    usage: { primary: { usedPercent: 100, resetsAt: "2026-11-17T07:35:47Z" }, secondary: null },
  },
]);
// Antigravity's quota pools, trimmed from real `codexbar usage --provider antigravity --json`:
// Gemini and Claude/GPT each have a 5h and a weekly window, Argon only a weekly one.
const antigravityWindow = (title, windowMinutes, usedPercent) => ({
  title,
  id: `antigravity-quota-summary-${title}`,
  window: { windowMinutes, usedPercent, resetsAt: "2026-11-21T14:59:37Z" },
});
const ANTIGRAVITY = JSON.stringify([
  {
    provider: "antigravity",
    usage: {
      primary: { windowMinutes: 300, usedPercent: 12.4 },
      secondary: { windowMinutes: 300, usedPercent: 0 },
      tertiary: null,
      extraRateWindows: [
        antigravityWindow("gemini-5h", 300, 12.4),
        antigravityWindow("gemini-weekly", 10080, 87.6),
        antigravityWindow("3p-5h", 300, 0),
        antigravityWindow("3p-weekly", 10080, 40.2),
        antigravityWindow("gemini-argon-wtu-weekly", 10080, 60),
      ],
    },
  },
]);

// `colab usage` as the CLI prints it for an account with compute units left.
const COLAB = "Current balance: 194.09 compute units\nUsage rate: 5.38/hr";

// Trimmed from real `codexbar usage --provider muse --json`.
const MUSE = JSON.stringify([
  {
    provider: "muse",
    usage: { primary: { windowMinutes: 300, usedPercent: 5 }, secondary: null, tertiary: null },
  },
]);
// `scripts/nexus-usage.sh` prints the monthly Nexus plan usage.
const NEXUS = JSON.stringify({
  monthly: { usedPercent: 42.4, endTime: "2026-12-01T00:00:00Z" },
});
// `scripts/fireworks-usage.sh` prints the remaining Fireworks account balance.
const FIREWORKS = "$12.34\n";
// `scripts/gateway-usage.sh` prints the gateway's own dollars for a window.
const GATEWAY = "$18.20/24h\n";
// `scripts/bedrock-cost.sh` prints Amazon Bedrock's dollars for the last complete UTC day.
const BEDROCK = "2.1932\n";

const ANSWERS = {
  nexus: NEXUS,
  fireworks: FIREWORKS,
  codex: CODEX,
  muse: MUSE,
  grok: GROK,
  antigravity: ANTIGRAVITY,
  colab: COLAB,
  gateway: GATEWAY,
  bedrock: BEDROCK,
};

// Answers exec by the provider asked for; a cx whose spawned tasks and timer a test runs by hand.
function newLimits(answers) {
  host.exec = async (command, args) => {
    if (command !== "sh") {
      return { code: 0, stdout: answers[args[2]], stderr: "" };
    }
    const scripted =
      [
        ["nexus-usage", "nexus"],
        ["fireworks-usage", "fireworks"],
        ["colab", "colab"],
        ["gateway-usage", "gateway"],
        ["bedrock-cost", "bedrock"],
      ].find(([needle]) => args[1].includes(needle))?.[1] ?? "nexus";
    return { code: 0, stdout: answers[scripted], stderr: "" };
  };
  host.theme = { dim: "#d", foreground: "#f", blocked: "#r", chrome: "#c", border: "#b" };
  const tasks = [];
  const timers = [];
  const cx = {
    notify: vi.fn(),
    spawn: (fn) => tasks.push(fn(cx)),
    timer: { every: (ms, fn) => timers.push([ms, fn]) },
  };
  const view = new AgentLimits();
  view.init({}, cx);
  return { view, cx, tasks, timers };
}

// Each provider group as drawn: its icon's path, then each window's text or a dash.
const drawn = (view) =>
  view
    .render({})
    .kids.map(({ kids }) => kids.map((part, index) => (index === 0 ? part.path : part.kids[0])));

afterEach(() => {
  vi.useRealTimers();
  reset();
});

test("parseLimits reads each reported window and leaves out a placeholder", () => {
  expect(parseLimits(CLAUDE)).toStrictEqual([
    { label: "7d", used: 24, resetsAt: "2026-11-17T12:59:59Z" },
  ]);
});

test("parseLimits leaves the label out when the provider reports no window length", () => {
  expect(parseLimits(GROK_NO_WINDOW)).toStrictEqual([
    { label: null, used: 100, resetsAt: "2026-11-17T07:35:47Z" },
  ]);
});

test("parseOllamaBalance turns the remaining session and weekly shares into used percents", () => {
  expect(parseOllamaBalance(OLLAMA)).toStrictEqual([
    { label: "5h", used: 12, resetsAt: "2026-11-14T11:00:00Z" },
    { label: "7d", used: 85, resetsAt: "2026-11-16T00:00:00Z" },
  ]);
  expect(
    parseOllamaBalance(JSON.stringify({ included: { weekly: { remaining_percent: 0 } } })),
  ).toStrictEqual([{ label: "7d", used: 100 }]);
});

test("parseOllamaBalance is null when curl got no answer", () => {
  expect(parseOllamaBalance("")).toBe(null);
});

test("parseLimits is null when the provider answered with an error", () => {
  expect(parseLimits(GO_ERROR)).toBe(null);
});

test("parseAntigravity reads one window per quota pool (Gemini, Claude/GPT, Argon)", () => {
  expect(parseAntigravity(ANTIGRAVITY)).toStrictEqual([
    { label: "💧7d", used: 88, resetsAt: "2026-11-21T14:59:37Z", keep: true },
    { label: "🤖7d", used: 40, resetsAt: "2026-11-21T14:59:37Z", keep: true },
    { label: "🅰️7d", used: 60, resetsAt: "2026-11-21T14:59:37Z", keep: true },
  ]);
});

test("parseAntigravity leaves a placeholder window out and is null on an error", () => {
  const placeholder = JSON.stringify([
    {
      usage: {
        extraRateWindows: [
          { title: "gemini-5h", window: { windowMinutes: 300, isSyntheticPlaceholder: true } },
          { title: "gemini-weekly", window: { windowMinutes: 10080, usedPercent: 30 } },
        ],
      },
    },
  ]);
  expect(parseAntigravity(placeholder)).toStrictEqual([{ label: "💧7d", used: 30, keep: true }]);
  expect(parseAntigravity(GO_ERROR)).toBe(null);
});

test("parseAntigravity has no windows when the account reported no pools", () => {
  expect(parseAntigravity(JSON.stringify([{ usage: {} }]))).toStrictEqual([]);
});

test("parseLimits throws on output that is not CodexBar's JSON", () => {
  expect(() => parseLimits("Segmentation fault")).toThrow();
});

test("init asks each provider once, Nexus and Fireworks from their usage scripts, and polls every five minutes", async () => {
  const { cx, tasks, timers } = newLimits(ANSWERS);
  await Promise.all(tasks);
  expect(host.calls).toStrictEqual([
    [
      "exec",
      "sh",
      ["-c", '"$HOME/ghq/github.com/kkkaoru/dotfiles/scripts/nexus-usage.sh" 2>/dev/null'],
    ],
    [
      "exec",
      "sh",
      ["-c", '"$HOME/ghq/github.com/kkkaoru/dotfiles/scripts/fireworks-usage.sh" 2>/dev/null'],
    ],
    ["exec", "codexbar", ["usage", "--provider", "codex", "--source", "auto", "--json"]],
    ["exec", "codexbar", ["usage", "--provider", "muse", "--source", "auto", "--json"]],
    ["exec", "codexbar", ["usage", "--provider", "grok", "--source", "auto", "--json"]],
    ["exec", "codexbar", ["usage", "--provider", "antigravity", "--source", "auto", "--json"]],
    ["exec", "sh", ["-c", '"${COLAB_CLI:-$HOME/.local/bin/colab}" usage']],
    [
      "exec",
      "sh",
      ["-c", '"$HOME/ghq/github.com/kkkaoru/dotfiles/scripts/gateway-usage.sh" 2>/dev/null'],
    ],
    [
      "exec",
      "sh",
      ["-c", '"$HOME/ghq/github.com/kkkaoru/dotfiles/scripts/bedrock-cost.sh" 2>/dev/null'],
    ],
  ]);
  expect(cx.notify).toHaveBeenCalledTimes(9);
  expect(timers.map(([ms]) => ms)).toStrictEqual([300000, 60000, 3600000]);
  timers[0][1](cx);
  await Promise.all(tasks);
  expect(host.calls.length).toBe(16);
});

test("the gateway row keeps up with pi's footer, asking only itself every minute", async () => {
  const { cx, tasks, timers } = newLimits(ANSWERS);
  await Promise.all(tasks);
  const before = host.calls.length;
  timers[1][1](cx);
  await Promise.all(tasks);
  expect(host.calls.slice(before)).toStrictEqual([
    [
      "exec",
      "sh",
      ["-c", '"$HOME/ghq/github.com/kkkaoru/dotfiles/scripts/gateway-usage.sh" 2>/dev/null'],
    ],
  ]);
});

test("the Bedrock row asks only itself every hour", async () => {
  const { cx, tasks, timers } = newLimits(ANSWERS);
  await Promise.all(tasks);
  const before = host.calls.length;
  timers[2][1](cx);
  await Promise.all(tasks);
  expect(host.calls.slice(before)).toStrictEqual([
    [
      "exec",
      "sh",
      ["-c", '"$HOME/ghq/github.com/kkkaoru/dotfiles/scripts/bedrock-cost.sh" 2>/dev/null'],
    ],
  ]);
});

test("render shows each provider's windows, a dash for one that failed or has not answered", async () => {
  const { view, tasks } = newLimits(ANSWERS);
  expect(drawn(view)).toStrictEqual([
    ["mods/agent-limits/nexus.svg", "—"],
    ["mods/agent-limits/fireworks.svg", "—"],
    ["icons/codex.svg", "—"],
    ["icons/muse.svg", "—"],
    ["icons/grok.svg", "—"],
    ["icons/antigravity.svg", "—"],
    ["mods/agent-limits/colab.svg", "—"],
    ["mods/agent-limits/cloudflare.svg", "—"],
    ["mods/agent-limits/bedrock.svg", "—"],
  ]);
  await Promise.all(tasks);
  expect(drawn(view)).toStrictEqual([
    ["mods/agent-limits/nexus.svg", "30d42%"],
    ["mods/agent-limits/fireworks.svg", "$12.34"],
    ["icons/codex.svg", "61%"],
    ["icons/muse.svg", "5h5%"],
    ["icons/grok.svg", "7d0%"],
    ["icons/antigravity.svg", "💧7d88%", "🤖7d40%", "🅰️7d60%"],
    ["mods/agent-limits/colab.svg", "194CU"],
    ["mods/agent-limits/cloudflare.svg", "$18.20/24h"],
    ["mods/agent-limits/bedrock.svg", "$2.19/day"],
  ]);
});

test("render shows a window without a length as its percent alone, and shows the reset countdown without the window's length from 95%", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-16T05:10:00Z"));
  const { view, tasks } = newLimits({ ...ANSWERS, grok: GROK_NO_WINDOW });
  await Promise.all(tasks);
  expect(drawn(view)[4]).toStrictEqual(["icons/grok.svg", "1d"]);

  const fullCodex = JSON.stringify([
    {
      provider: "codex",
      usage: {
        primary: { windowMinutes: 300, usedPercent: 100, resetsAt: "2026-11-16T08:15:00Z" },
      },
    },
  ]);
  const fullView = newLimits({ ...ANSWERS, codex: fullCodex });
  await Promise.all(fullView.tasks);
  expect(drawn(fullView.view)[2]).toStrictEqual(["icons/codex.svg", "3h"]);

  const nearlyFullCodex = JSON.stringify([
    {
      provider: "codex",
      usage: {
        primary: { windowMinutes: 10080, usedPercent: 96, resetsAt: "2026-11-18T08:15:00Z" },
      },
    },
  ]);
  const nearlyFullView = newLimits({ ...ANSWERS, codex: nearlyFullCodex });
  await Promise.all(nearlyFullView.tasks);
  expect(drawn(nearlyFullView.view)[2]).toStrictEqual(["icons/codex.svg", "2d"]);
});

test("formatResetRemaining formats days, hours, or minutes (coarsest unit) or returns null when missing/expired", () => {
  const now = Date.parse("2026-11-16T00:00:00Z");
  expect(formatResetRemaining(undefined, now)).toBe(null);
  expect(formatResetRemaining("not-a-date", now)).toBe(null);
  expect(formatResetRemaining("2026-11-15T23:59:00Z", now)).toBe(null);
  expect(formatResetRemaining("2026-11-16T00:45:00Z", now)).toBe("45m");
  expect(formatResetRemaining("2026-11-16T03:20:00Z", now)).toBe("3h");
  expect(formatResetRemaining("2026-11-18T02:05:00Z", now)).toBe("2d");
});

test("a window at 80% or more is drawn in the warning color", async () => {
  const hot = JSON.stringify([
    {
      provider: "grok",
      usage: { primary: { windowMinutes: 10080, usedPercent: 85 }, secondary: null },
    },
  ]);
  const { view, tasks } = newLimits({ ...ANSWERS, grok: hot });
  await Promise.all(tasks);
  const [codex, grok] = [view.render({}).kids[2], view.render({}).kids[4]].map(
    (group) => group.kids[1],
  );
  expect([codex.calls, grok.calls]).toStrictEqual([
    [["flex_none"], ["text_color", "#f"]],
    [["flex_none"], ["text_color", "#r"]],
  ]);
});

test("a hundred-hour window is labelled in hours", () => {
  const answer = JSON.stringify([{ usage: { primary: { windowMinutes: 6000, usedPercent: 1 } } }]);
  expect(parseLimits(answer)).toStrictEqual([{ label: "100h", used: 1 }]);
});

test("parseColabUsage reads the compute-unit balance, or is null when it could not be read", () => {
  expect(parseColabUsage(COLAB)).toStrictEqual([{ text: "194CU" }]);
  expect(parseColabUsage("[colab] Warning: failed to fetch compute-unit info")).toBe(null);
});

test("the three cloud rows use their own brand icon", () => {
  const { view } = newLimits(ANSWERS);
  const icons = view
    .render({})
    .kids.slice(-3)
    .map((group) => {
      const { kind, path } = group.kids[0];
      return [kind, path];
    });
  expect(icons).toStrictEqual([
    ["svg", "mods/agent-limits/colab.svg"],
    ["svg", "mods/agent-limits/cloudflare.svg"],
    ["svg", "mods/agent-limits/bedrock.svg"],
  ]);
});

test("parseGatewayCost reads a labelled window, or is null when the script printed none", () => {
  expect(parseGatewayCost(GATEWAY)).toStrictEqual([{ text: "$18.20/24h" }]);
  expect(parseGatewayCost("$334.26/30d\n")).toStrictEqual([{ text: "$334.26/30d" }]);
  expect(parseGatewayCost("18.225\n")).toStrictEqual([{ text: "$18.225/24h" }]);
  expect(parseGatewayCost("")).toBe(null);
});

test("parseFireworksUsage reads the balance, or is null when empty", () => {
  expect(parseFireworksUsage(FIREWORKS)).toStrictEqual([{ text: "$12.34" }]);
  expect(parseFireworksUsage("")).toBe(null);
});

test("parseNexusUsage reads the monthly window, or is null when unavailable", () => {
  expect(parseNexusUsage(NEXUS)).toStrictEqual([
    { label: "30d", used: 42, resetsAt: "2026-12-01T00:00:00Z" },
  ]);
  expect(parseNexusUsage(JSON.stringify({ monthly: { usedPercent: 10 } }))).toStrictEqual([
    { label: "30d", used: 10 },
  ]);
  expect(parseNexusUsage("not json")).toBe(null);
  expect(parseNexusUsage(JSON.stringify({}))).toBe(null);
});

test("parseAwsCost reads the day's dollars, or is null when the script printed none", () => {
  expect(parseAwsCost(BEDROCK)).toStrictEqual([{ text: "$2.19/day" }]);
  expect(parseAwsCost("0\n")).toStrictEqual([{ text: "$0.00/day" }]);
  expect(parseAwsCost("")).toBe(null);
});

test("the monthly window omits its 30d label", () => {
  const answer = JSON.stringify([
    { usage: { primary: { windowMinutes: 43200, usedPercent: 61 }, secondary: null } },
  ]);
  expect(parseLimits(answer)).toStrictEqual([{ label: null, used: 61 }]);
});

test("one-color glyphs take the text color, image icons keep their own colors", () => {
  const { view } = newLimits(ANSWERS);
  const [nexus, , codex] = view.render({}).kids.map((group) => group.kids[0]);
  expect([nexus.kind, nexus.calls]).toStrictEqual([
    "svg",
    [["size", 13], ["flex_none"], ["text_color", "#f"]],
  ]);
  expect([codex.kind, codex.calls]).toStrictEqual(["image", [["w", 13], ["h", 13], ["flex_none"]]]);
});

test("shownWindows shows only the shortest window while none is used up", () => {
  expect(
    shownWindows([
      { label: "5h", used: 0 },
      { label: "7d", used: 22 },
      { label: "30d", used: 61 },
    ]),
  ).toStrictEqual([{ label: "5h", used: 0 }]);
});

test("shownWindows shows only a used-up weekly window, not the hours", () => {
  expect(
    shownWindows([
      { label: "5h", used: 40 },
      { label: "7d", used: 100 },
      { label: "30d", used: 61 },
    ]),
  ).toStrictEqual([{ label: "7d", used: 100 }]);
});

test("shownWindows shows only the longest used-up window", () => {
  expect(
    shownWindows([
      { label: "5h", used: 100 },
      { label: "7d", used: 100 },
      { label: "30d", used: 100 },
    ]),
  ).toStrictEqual([{ label: "30d", used: 100 }]);
});

test("shownWindows keeps a lone window and an empty list as they are", () => {
  expect(shownWindows([{ label: "7d", used: 24 }])).toStrictEqual([{ label: "7d", used: 24 }]);
  expect(shownWindows([])).toStrictEqual([]);
});

test("a provider's windows are drawn as shownWindows leaves them", async () => {
  const codexMonthly = JSON.stringify([
    {
      provider: "codex",
      usage: {
        primary: { windowMinutes: 300, usedPercent: 0 },
        secondary: { windowMinutes: 10080, usedPercent: 22 },
        tertiary: { windowMinutes: 43200, usedPercent: 61 },
      },
    },
  ]);
  const { view, tasks } = newLimits({ ...ANSWERS, codex: codexMonthly });
  await Promise.all(tasks);
  expect(drawn(view)[2]).toStrictEqual(["icons/codex.svg", "5h0%"]);
});
