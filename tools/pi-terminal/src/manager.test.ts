// This TypeScript file is executed with Bun.
import { expect, it } from "vitest";
import { createTerminalManager } from "./manager.ts";
import type { PaneState, TerminalBackend, TerminalSignal } from "./tmux-backend.ts";

interface FakeSession {
  output: string;
  state: PaneState;
  onCapture?: (() => void) | undefined;
}

function createFakeBackend(): {
  backend: TerminalBackend;
  sessions: Map<string, FakeSession>;
  signals: { name: string; signal: TerminalSignal }[];
} {
  const sessions = new Map<string, FakeSession>();
  const signals: { name: string; signal: TerminalSignal }[] = [];
  const backend: TerminalBackend = {
    spawn(options) {
      const state: PaneState = { alive: true, dead: false, exitCode: null, pid: 1001 };
      sessions.set(options.sessionName, { output: "Welcome\n$ ", state });
      return state;
    },
    send(sessionName, text, submit) {
      const session = sessions.get(sessionName);
      if (session !== undefined) {
        session.output += `${text}${submit ? "\n" : ""}`;
      }
    },
    capture(sessionName) {
      const session = sessions.get(sessionName);
      session?.onCapture?.();
      return session?.output ?? "";
    },
    inspect(sessionName) {
      return (
        sessions.get(sessionName)?.state ?? { alive: false, dead: true, exitCode: null, pid: null }
      );
    },
    signal(sessionName, signal) {
      signals.push({ name: sessionName, signal });
      return { targetPid: sessions.get(sessionName)?.state.pid ?? null };
    },
    kill(sessionName) {
      return sessions.delete(sessionName);
    },
  };
  return { backend, sessions, signals };
}

function makeTestManager(fake: ReturnType<typeof createFakeBackend>) {
  let clock = 0;
  return createTerminalManager({
    backend: fake.backend,
    pollIntervalMs: 50,
    now: () => clock,
    sleep: (ms) => {
      clock += ms;
      return Promise.resolve();
    },
  });
}

it("opens, sends until idle, reads pages, signals, lists, and closes", async () => {
  const fake = createFakeBackend();
  const manager = makeTestManager(fake);

  const opened = await manager.open({ baseCwd: "/work", cwd: "sub", name: "shell" });
  expect(opened.cwd).toBe("/work/sub");
  expect(opened.status).toEqual({ kind: "running" });
  expect(opened.motd).toContain("Welcome");

  const idle = await manager.send({
    sessionId: opened.sessionId,
    text: "echo hi",
    quietMs: 100,
    waitMs: 500,
  });
  expect(idle.waitReason).toBe("inferred_idle");
  expect(idle.viewport).toContain("echo hi");

  const page = manager.read({ sessionId: opened.sessionId, offset: 0, count: 2 });
  expect(page.totalLines).toBeGreaterThanOrEqual(2);

  expect(manager.signal(opened.sessionId, "SIGINT").targetPid).toBe(1001);
  expect(manager.list()).toHaveLength(1);
  expect(manager.close(opened.sessionId)).toEqual({ sessionId: opened.sessionId, closed: true });
  expect(() => manager.read({ sessionId: opened.sessionId })).toThrow(/Unknown terminal session/u);
});

it("handles send timeout, session_exit, and closeAll", async () => {
  const fake = createFakeBackend();
  const manager = makeTestManager(fake);
  const opened = await manager.open({ baseCwd: "/work" });
  const live = fake.sessions.get(`pi-${opened.sessionId}`);
  expect(live).toBeDefined();
  if (live === undefined) {
    return;
  }

  let tick = 0;
  live.onCapture = () => {
    tick += 1;
    live.output += `tick ${tick}\n`;
  };
  const timedOut = await manager.send({
    sessionId: opened.sessionId,
    text: "watch",
    quietMs: 100,
    waitMs: 150,
  });
  expect(timedOut.waitReason).toBe("timeout");

  live.onCapture = undefined;
  live.state = { alive: true, dead: true, exitCode: 7, pid: 1001 };
  const exited = await manager.send({ sessionId: opened.sessionId, text: "exit 7" });
  expect(exited.waitReason).toBe("session_exit");
  expect(exited.status).toEqual({ kind: "exited", exitCode: 7 });

  await manager.open({ baseCwd: "/work" });
  manager.closeAll();
  expect(manager.list()).toHaveLength(0);
});

it("uses default clock and sleep when omitted and handles immediate exit on open", async () => {
  const fake = createFakeBackend();
  const baseSpawn = fake.backend.spawn;
  fake.backend.spawn = (opts) => {
    baseSpawn(opts);
    const live = fake.sessions.get(opts.sessionName);
    if (live !== undefined) {
      live.state = { alive: false, dead: true, exitCode: null, pid: null };
    }
    return { alive: false, dead: true, exitCode: null, pid: null };
  };
  const manager = createTerminalManager({ backend: fake.backend, pollIntervalMs: 5 });
  const opened = await manager.open({ baseCwd: "/work" });
  expect(opened.status).toEqual({ kind: "exited", exitCode: null });
  expect(opened.motd).toBe("");

  const controller = new globalThis.AbortController();
  const sent = await manager.send({
    sessionId: opened.sessionId,
    text: "",
    submit: false,
    signal: controller.signal,
  });
  expect(sent.waitReason).toBe("session_exit");
});
