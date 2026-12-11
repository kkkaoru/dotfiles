// This TypeScript file is executed with Bun.
import { expect, it } from "vitest";
import { createTmuxBackend } from "./tmux-backend.ts";

it("invokes tmux spawn, send, capture, inspect, and kill commands cleanly", () => {
  const calls: { cmd: string; args: readonly string[] }[] = [];
  let killed = false;
  const backend = createTmuxBackend((cmd, args) => {
    calls.push({ cmd, args });
    if (args[0] === "list-panes") {
      return killed ? "1\t0\t4242\n" : "0\t\t4242\n";
    }
    if (args[0] === "capture-pane") {
      return "prompt$ hi\n";
    }
    if (args[0] === "kill-session") {
      if (killed) {
        throw new Error("no such session");
      }
      killed = true;
      return "";
    }
    return "";
  });

  const spawned = backend.spawn({
    sessionName: "pi-term-1",
    cwd: "/tmp",
    command: "python3",
    cols: 100,
    rows: 30,
  });
  expect(spawned).toEqual({ alive: true, dead: false, exitCode: null, pid: 4242 });

  backend.send("pi-term-1", "print(1)", true);
  backend.send("pi-term-1", "", false);
  expect(backend.capture("pi-term-1", 500)).toBe("prompt$ hi\n");
  expect(backend.kill("pi-term-1")).toBe(true);
  expect(backend.inspect("pi-term-1")).toEqual({ alive: true, dead: true, exitCode: 0, pid: 4242 });
  expect(backend.kill("pi-term-1")).toBe(false);
  expect(calls.some((call) => call.args.includes("python3"))).toBe(true);
  expect(calls.some((call) => call.args.includes("Enter"))).toBe(true);
});

it("handles signals via tmux send-keys and foreground child process lookup", () => {
  const sentSignals: { pid: number; sig: NodeJS.Signals }[] = [];
  let childOut: string | Error = "5001 5002\n";
  let paneLine = "0\t\t4000\n";

  const backend = createTmuxBackend(
    (cmd, args) => {
      if (cmd === "pgrep") {
        if (childOut instanceof Error) {
          throw childOut;
        }
        return childOut;
      }
      if (args[0] === "list-panes") {
        if (paneLine === "MISSING") {
          throw new Error("missing");
        }
        return paneLine;
      }
      return "";
    },
    (pid, sig) => {
      sentSignals.push({ pid, sig });
    },
  );

  expect(backend.signal("s1", "SIGINT")).toEqual({ targetPid: 4000 });
  expect(backend.signal("s1", "SIGTSTP")).toEqual({ targetPid: 4000 });
  expect(backend.signal("s1", "SIGTERM")).toEqual({ targetPid: 5002 });
  expect(backend.signal("s1", "SIGKILL")).toEqual({ targetPid: 5002 });
  expect(sentSignals).toEqual([
    { pid: 5002, sig: "SIGTERM" },
    { pid: 5002, sig: "SIGKILL" },
  ]);

  // No child process: SIGKILL rejected, SIGHUP falls back to shell pid.
  childOut = new Error("no children");
  expect(() => backend.signal("s1", "SIGKILL")).toThrow(/Shell-targeted SIGKILL is rejected/u);
  expect(backend.signal("s1", "SIGHUP")).toEqual({ targetPid: 4000 });

  // Missing pid or dead/missing session throws cleanly.
  paneLine = "0\t\t\n";
  expect(() => backend.signal("s1", "SIGTERM")).toThrow(/Unable to determine foreground PID/u);
  paneLine = "MISSING";
  expect(backend.inspect("s1")).toEqual({ alive: false, dead: true, exitCode: null, pid: null });
  expect(() => backend.signal("s1", "SIGINT")).toThrow(/is not running/u);
});

it("handles default tmux backend inspect safely for missing session and invalid numbers", () => {
  const realBackend = createTmuxBackend();
  expect(realBackend.inspect("pi-nonexistent-unit-test-session-xyz")).toEqual({
    alive: false,
    dead: true,
    exitCode: null,
    pid: null,
  });

  const nonNumeric = createTmuxBackend(() => "1\tnotanumber\tbadpid\n");
  expect(nonNumeric.inspect("s")).toEqual({ alive: true, dead: true, exitCode: null, pid: null });

  const defaultKillBackend = createTmuxBackend((cmd) => (cmd === "pgrep" ? "" : "0\t\t99999999\n"));
  expect(() => defaultKillBackend.signal("s", "SIGHUP")).toThrow();
});
