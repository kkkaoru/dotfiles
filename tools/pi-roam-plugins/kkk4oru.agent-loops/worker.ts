import { agentTool, defineFacet, int, obj, opt, str, unknown } from "@earendil-works/pi-roam/v1";
import { answered, defineTool, switchedTools, switchesTools } from "@earendil-works/pi-roam/v1/worker/harness";
import { chord, defineDoc } from "@earendil-works/pi-roam/v1/worker";
import { AGENT_LOOPS_SWITCHES, AgentLoopsToolsKind } from "./contract.ts";
import { AgentLoopsStore } from "./contract.server.ts";

type HistoryEvent = { id: string; at: number; kind: string; action: string; detail: string };

const GoalDoc = defineDoc<{ objective: string; status: string; reason: string; updatedAt: number }>({
  kind: "kkk4oru.agent-loops.goal",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ objective: "", status: "none", reason: "", updatedAt: 0 }),
  checkpointWhen: () => true,
});

const LoopDoc = defineDoc<{ active: boolean; prompt: string; lastReason: string; wakeups: number; updatedAt: number }>({
  kind: "kkk4oru.agent-loops.loop",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ active: false, prompt: "", lastReason: "", wakeups: 0, updatedAt: 0 }),
  checkpointWhen: () => true,
});

type TimelineTask = { id: string; title: string; status: string; parent: string; priority: string; note: string; done: number; total: number; remaining: number; updatedAt: number };
const TimelineDoc = defineDoc<{ selected: string; tasks: TimelineTask[]; updatedAt: number }>({
  kind: "kkk4oru.agent-loops.timeline",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ selected: "", tasks: [], updatedAt: 0 }),
  checkpointWhen: () => true,
});

const HistoryDoc = defineDoc<{ events: HistoryEvent[] }>({
  kind: "kkk4oru.agent-loops.history",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ events: [] }),
  checkpointWhen: () => true,
});

async function mirror(conversation: string, kind: string, action: string, detail: string, context: any): Promise<void> {
  const event = { id: conversation + ":" + Date.now().toString(36) + ":" + Math.random().toString(36).slice(2), at: Date.now(), conversation, kind, action, detail };
  try {
    await chord(async (ctx) => {
      const store = await ctx.get(AgentLoopsStore, {});
      await store.record(event, ctx);
    }, context);
  } catch {}
}

async function record(api: any, context: any, kind: string, action: string, detail: string): Promise<void> {
  const event: HistoryEvent = { id: Date.now().toString(36) + Math.random().toString(36).slice(2), at: Date.now(), kind, action, detail };
  await api.commit(async (tx: any) => {
    const doc = await tx.doc(HistoryDoc, api.conversationId);
    doc.events = [...doc.events.slice(-199), event];
  }, context);
  await mirror(String(api.conversationId), kind, action, detail, context);
}

export default defineFacet((_host, self) => {
  switchedTools(self, AgentLoopsToolsKind, [
    startGoal(), getGoal(), updateGoal(), goalWait(),
    startLoop(), loopWakeup(), loopComplete(),
    timeline(), piRoamHistory(),
  ]);
  switchesTools(self, AgentLoopsToolsKind, {
    description: "Pi Roam agent loops: goals, loops, timelines backed by pi-durable, and Pi Roam interaction history.",
    names: AGENT_LOOPS_SWITCHES,
    seed: "Pi Roam agent loop tools",
  });
});

function startGoal() {
  return defineTool({
    name: agentTool(AgentLoopsToolsKind.name, "start_goal"),
    description: "Start a durable goal for this Pi Roam conversation. Args: objective. Answers { text }.",
    parameters: obj({ objective: str() }),
    structuredOutputSchema: obj({ text: str() }),
    execute: async ({ objective }, api, context) => {
      await api.commit(async (tx) => {
        const doc = await tx.doc(GoalDoc, api.conversationId);
        doc.objective = objective; doc.status = "active"; doc.reason = ""; doc.updatedAt = Date.now();
      }, context);
      await record(api, context, "goal", "start", objective);
      return answered({ text: "Goal started: " + objective });
    },
  });
}

function getGoal() {
  return defineTool({
    name: agentTool(AgentLoopsToolsKind.name, "get_goal"),
    description: "Read the durable goal of this Pi Roam conversation. Answers { text } as JSON.",
    parameters: obj({}),
    structuredOutputSchema: obj({ text: str() }),
    replay: "safe",
    execute: async (_args, api, context) => {
      const doc = await api.snapshot(GoalDoc, api.conversationId, context);
      return answered({ text: JSON.stringify(doc ?? null) });
    },
  });
}

function updateGoal() {
  return defineTool({
    name: agentTool(AgentLoopsToolsKind.name, "update_goal"),
    description: "Update the durable goal status/reason. Args: status ('active'|'complete'|'blocked'), reason (optional). Answers { text }.",
    parameters: obj({ status: str(), reason: opt(str()) }),
    structuredOutputSchema: obj({ text: str() }),
    execute: async ({ status, reason }, api, context) => {
      await api.commit(async (tx) => {
        const doc = await tx.doc(GoalDoc, api.conversationId);
        doc.status = status; doc.reason = reason ?? ""; doc.updatedAt = Date.now();
      }, context);
      await record(api, context, "goal", "update", status + (reason ? ": " + reason : ""));
      return answered({ text: "Goal updated: " + status });
    },
  });
}

function goalWait() {
  return defineTool({
    name: agentTool(AgentLoopsToolsKind.name, "goal_wait"),
    description: "Record a durable goal wait request. Args: delaySeconds, reason (optional). Answers { text }.",
    parameters: obj({ delaySeconds: int(), reason: opt(str()) }),
    structuredOutputSchema: obj({ text: str() }),
    execute: async ({ delaySeconds, reason }, api, context) => {
      await record(api, context, "goal", "wait", String(delaySeconds) + "s " + (reason ?? ""));
      return answered({ text: "Goal wait recorded: " + delaySeconds + "s" });
    },
  });
}

function startLoop() {
  return defineTool({
    name: agentTool(AgentLoopsToolsKind.name, "start_loop"),
    description: "Start a durable loop for this Pi Roam conversation. Args: prompt. Answers { text }.",
    parameters: obj({ prompt: str() }),
    structuredOutputSchema: obj({ text: str() }),
    execute: async ({ prompt }, api, context) => {
      await api.commit(async (tx) => {
        const doc = await tx.doc(LoopDoc, api.conversationId);
        doc.active = true; doc.prompt = prompt; doc.lastReason = ""; doc.updatedAt = Date.now();
      }, context);
      await record(api, context, "loop", "start", prompt);
      return answered({ text: "Loop started: " + prompt });
    },
  });
}

function loopWakeup() {
  return defineTool({
    name: agentTool(AgentLoopsToolsKind.name, "loop_wakeup"),
    description: "Record a durable loop wakeup. Args: delaySeconds, prompt, reason (optional). Answers { text }.",
    parameters: obj({ delaySeconds: int(), prompt: str(), reason: opt(str()) }),
    structuredOutputSchema: obj({ text: str() }),
    execute: async ({ delaySeconds, prompt, reason }, api, context) => {
      await api.commit(async (tx) => {
        const doc = await tx.doc(LoopDoc, api.conversationId);
        doc.active = true; doc.wakeups = (doc.wakeups ?? 0) + 1; doc.lastReason = reason ?? ""; doc.updatedAt = Date.now();
      }, context);
      await record(api, context, "loop", "wakeup", String(delaySeconds) + "s " + prompt);
      return answered({ text: "Loop wakeup recorded: " + delaySeconds + "s" });
    },
  });
}

function loopComplete() {
  return defineTool({
    name: agentTool(AgentLoopsToolsKind.name, "loop_complete"),
    description: "Complete the durable loop. Args: reason. Answers { text }.",
    parameters: obj({ reason: str() }),
    structuredOutputSchema: obj({ text: str() }),
    execute: async ({ reason }, api, context) => {
      await api.commit(async (tx) => {
        const doc = await tx.doc(LoopDoc, api.conversationId);
        doc.active = false; doc.lastReason = reason; doc.updatedAt = Date.now();
      }, context);
      await record(api, context, "loop", "complete", reason);
      return answered({ text: "Loop complete: " + reason });
    },
  });
}

function timeline() {
  return defineTool({
    name: agentTool(AgentLoopsToolsKind.name, "timeline"),
    description: "Manage the durable timeline. Args: action ('add'|'update'|'list'|'select'), id, title, status, parent, priority, note, done, remaining (all optional except action). Answers { text }.",
    parameters: obj({
      action: str(),
      id: opt(str()), title: opt(str()), status: opt(str()), parent: opt(str()),
      priority: opt(str()), note: opt(str()), done: opt(int()), remaining: opt(int()),
    }),
    structuredOutputSchema: obj({ text: str() }),
    execute: async ({ action, id, title, status, parent, priority, note, done, remaining }, api, context) => {
      let result = "";
      await api.commit(async (tx) => {
        const doc = await tx.doc(TimelineDoc, api.conversationId);
        const now = Date.now();
        if (action === "add") {
          const task: TimelineTask = {
            id: id ?? ("t" + now.toString(36) + Math.random().toString(36).slice(2, 5)),
            title: title ?? "Untitled", status: status ?? "pending", parent: parent ?? "",
            priority: priority ?? "P2", note: note ?? "", done: 0, total: 1, remaining: remaining ?? 0, updatedAt: now,
          };
          doc.tasks.push(task); doc.selected = task.id; doc.updatedAt = now; result = JSON.stringify(task);
        } else if (action === "update") {
          const task = doc.tasks.find((t) => t.id === id);
          if (!task) { result = "ERROR: timeline task not found: " + id; return; }
          if (title !== undefined) task.title = title;
          if (status !== undefined) task.status = status;
          if (parent !== undefined) task.parent = parent;
          if (priority !== undefined) task.priority = priority;
          if (note !== undefined) task.note = note;
          if (done !== undefined) task.done = done;
          if (remaining !== undefined) task.remaining = remaining;
          task.updatedAt = now; doc.updatedAt = now; result = JSON.stringify(task);
        } else if (action === "select") {
          doc.selected = id ?? ""; doc.updatedAt = now; result = JSON.stringify({ selected: doc.selected });
        } else {
          result = JSON.stringify(doc);
        }
      }, context);
      if (action !== "list") await record(api, context, "timeline", action, result);
      return answered({ text: result });
    },
  });
}

function piRoamHistory() {
  return defineTool({
    name: agentTool(AgentLoopsToolsKind.name, "pi_roam_history"),
    description: "Read the durable interaction history of this Pi Roam conversation. Answers { text } as JSON.",
    parameters: obj({}),
    structuredOutputSchema: obj({ text: str() }),
    replay: "safe",
    execute: async (_args, api, context) => {
      const doc = await api.snapshot(HistoryDoc, api.conversationId, context);
      return answered({ text: JSON.stringify(doc?.events ?? []) });
    },
  });
}
