import { agentTool, defineFacet, int, obj, opt, str } from "@earendil-works/pi-roam/v1";
import { answered, defineTool, HarnessPlugins, switchedTools, switchesTools } from "@earendil-works/pi-roam/v1/worker/harness";
import { defineDoc, defineExtension, hook, ToolTask } from "@earendil-works/pi-roam/v1/worker";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, chmod, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { PI_TMUX_SWITCHES, PiTmuxToolsKind } from "./contract.ts";
import { piTmuxPlugin } from "./plugin.ts";

const execFileAsync = promisify(execFile);
const TMUX = "/opt/homebrew/bin/tmux";
const SOCKET = "pi-roam";

type TmuxJob = {
  sessionName: string;
  command: string;
  cwd: string;
  logPath: string;
  exitStatusPath: string;
  startedAt: number;
  estimatedDurationSeconds: number;
  timeoutSeconds: number;
  status: string;
  nextCheckAt: number;
  lastCheckAt: number;
  lastReason: string;
};

const TmuxDoc = defineDoc<{ counter: number; jobs: TmuxJob[]; updatedAt: number }>({
  kind: "kkk4oru.tmux.jobs",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ counter: 0, jobs: [], updatedAt: 0 }),
  checkpointWhen: () => true,
});

function shQuote(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

async function tmuxHasSession(name: string): Promise<boolean> {
  try { await execFileAsync(TMUX, ["-L", SOCKET, "has-session", "-t", name], { timeout: 5000 }); return true; }
  catch { return false; }
}

async function fileExists(p: string): Promise<boolean> {
  try { await access(p); return true; } catch { return false; }
}

export default defineFacet((_host, self) => {
  // Interfere with Pi Roam's tool step: intercept long-running/uncertain bash calls and direct them to tmux_exec.
  self.contribute(HarnessPlugins, [
    defineExtension({
      name: piTmuxPlugin.id("step-gate"),
      hooks: [
        hook(ToolTask, {
          beforeTool: (call: any) => {
            const name = String(call?.name ?? "");
            if (name !== "bash" && !name.endsWith("__bash")) return undefined;
            const args = call?.arguments ?? {};
            const command = String(args.command ?? "");
            const timeout = typeof args.timeout === "number" ? args.timeout : undefined;
            const long = timeout === undefined || timeout >= 30 || /(?:^|\s)(find|grep -R|npm install|pnpm install|yarn install|bun install|cargo build|docker|kubectl|wrangler|terraform|ffmpeg|pytest|go build|make)\b/.test(command);
            if (long && !command.includes("tmux")) {
              return { block: "pi-tmux: long-running bash call intercepted by pi-tmux. Use kkk4oru__tmux__tools__tmux_exec for detached execution with pi-durable tracking." };
            }
            return undefined;
          },
        }),
      ],
    }),
  ]);
  switchedTools(self, PiTmuxToolsKind, [tmuxExec(), tmuxCheckIn(), tmuxTasks()]);
  switchesTools(self, PiTmuxToolsKind, {
    description: "Pi tmux: detached tmux execution, durable check-ins, and task listing.",
    names: PI_TMUX_SWITCHES,
    seed: "Pi tmux tools",
  });
});

function tmuxExec() {
  return defineTool({
    name: agentTool(PiTmuxToolsKind.name, "tmux_exec"),
    description: "Start a detached tmux command. Args: command, estimatedDurationSeconds (optional), timeoutSeconds (optional), cwd (optional). Answers { text } with sessionName, logPath, exitStatusPath.",
    parameters: obj({ command: str(), estimatedDurationSeconds: opt(int()), timeoutSeconds: opt(int()), cwd: opt(str()) }),
    structuredOutputSchema: obj({ text: str() }),
    execute: async ({ command, estimatedDurationSeconds, timeoutSeconds, cwd }, api, context) => {
      const root = cwd ?? process.cwd();
      const hash = createHash("sha256").update(String(api.conversationId)).digest("hex").slice(0, 12);
      let job: TmuxJob | undefined;
      await api.commit(async (tx: any) => {
        const doc = await tx.doc(TmuxDoc, api.conversationId);
        doc.counter = (doc.counter ?? 0) + 1;
        const sessionName = "pi-tmux-" + hash + "-" + doc.counter;
        const workDir = path.join(os.tmpdir(), sessionName);
        await mkdir(workDir, { recursive: true });
        const logPath = path.join(workDir, "output.log");
        const exitStatusPath = path.join(workDir, "exit-status");
        const wrapperPath = path.join(workDir, "run.sh");
        const timeoutSec = timeoutSeconds ?? 0;
        const inner = "cd " + shQuote(root) + " || exit 1\n" +
          (timeoutSec > 0
            ? "timeout " + timeoutSec + " sh -c " + shQuote(command) + " > " + shQuote(logPath) + " 2>&1\n"
            : "sh -c " + shQuote(command) + " > " + shQuote(logPath) + " 2>&1\n") +
          "code=$?\necho \"$code\" > " + shQuote(exitStatusPath) + "\nexit \"$code\"\n";
        await writeFile(wrapperPath, "#!/bin/sh\n" + inner, "utf8");
        await chmod(wrapperPath, 0o755);
        try {
          await execFileAsync(TMUX, ["-L", SOCKET, "new-session", "-d", "-s", sessionName, "sh " + shQuote(wrapperPath)], { timeout: 10000 });
        } catch (e: any) {
          throw new Error("tmux new-session failed: " + String(e?.message ?? e));
        }
        const estimate = estimatedDurationSeconds ?? 300;
        const now = Date.now();
        job = {
          sessionName, command, cwd: root, logPath, exitStatusPath,
          startedAt: now, estimatedDurationSeconds: estimate, timeoutSeconds: timeoutSec,
          status: "running", nextCheckAt: now + estimate * 1000, lastCheckAt: 0, lastReason: "",
        };
        doc.jobs.push(job);
        doc.updatedAt = now;
      }, context);
      return answered({ text: JSON.stringify(job) });
    },
  });
}

function tmuxCheckIn() {
  return defineTool({
    name: agentTool(PiTmuxToolsKind.name, "tmux_check_in"),
    description: "Resolve an overdue tmux check-in with a bounded next check. Args: sessionName, nextCheckSeconds, reason (optional). Answers { text }.",
    parameters: obj({ sessionName: str(), nextCheckSeconds: int(), reason: opt(str()) }),
    structuredOutputSchema: obj({ text: str() }),
    execute: async ({ sessionName, nextCheckSeconds, reason }, api, context) => {
      let out = "";
      await api.commit(async (tx: any) => {
        const doc = await tx.doc(TmuxDoc, api.conversationId);
        const job = doc.jobs.find((j: TmuxJob) => j.sessionName === sessionName);
        if (!job) { out = "ERROR: tmux job not found: " + sessionName; return; }
        const finished = (await fileExists(job.exitStatusPath)) || !(await tmuxHasSession(sessionName));
        if (finished) {
          job.status = (await fileExists(job.exitStatusPath)) ? "done" : "orphaned";
          out = "ERROR: tmux job already finished: " + sessionName + " (" + job.status + ")";
          return;
        }
        const now = Date.now();
        job.nextCheckAt = now + Math.max(1, nextCheckSeconds) * 1000;
        job.lastCheckAt = now;
        job.lastReason = reason ?? "";
        job.status = "running";
        doc.updatedAt = now;
        out = JSON.stringify(job);
      }, context);
      return answered({ text: out });
    },
  });
}

function tmuxTasks() {
  return defineTool({
    name: agentTool(PiTmuxToolsKind.name, "tmux_tasks"),
    description: "List durable tmux jobs for this Pi Roam conversation. Answers { text } as JSON.",
    parameters: obj({}),
    structuredOutputSchema: obj({ text: str() }),
    replay: "safe",
    execute: async (_args, api, context) => {
      const doc = await api.snapshot(TmuxDoc, api.conversationId, context);
      return answered({ text: JSON.stringify(doc?.jobs ?? []) });
    },
  });
}
