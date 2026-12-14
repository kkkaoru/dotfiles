// Runs with Bun.
import { randomUUID } from "node:crypto";
import {
  type ActivityBus,
  type ActivitySnapshot,
  pendingOwnedTasks,
  queryActivity,
  subscribeStreamLoopRecovery,
  subscribeTasks,
  type TaskNotice,
} from "./activity.ts";
import {
  accountUsage,
  createGoal,
  GOAL_ENTRY,
  type GoalState,
  pauseGoal,
  restoreGoal,
  resumeGoal,
  updateGoal,
} from "./state.ts";

export interface GoalHost {
  readonly bus: ActivityBus;
  readonly sessionId: string;
  isReady(): boolean;
  send(text: string): void;
  persist(type: string, data: unknown): void;
  display(goal: GoalState | null): void;
}
export interface StartInput {
  readonly objective: string;
  readonly tokenBudget: number | null;
}
export interface WaitInput {
  readonly delaySeconds: number;
  readonly reason: string;
}
interface Ticket {
  readonly text: string;
  readonly revision: number;
  readonly createdAt: number;
}

export const GOAL_MESSAGE_PREFIX: string = "[pi-goal-continuation:";
const POLL_MS: number = 5000;
const ACCEPT_TIMEOUT_MS: number = 30000;
const SECOND_MS: number = 1000;
const MIN_WAIT_SECONDS: number = 60;
const MAX_WAIT_SECONDS: number = 3600;
const BUSY_ERROR: string = "Agent is already processing a prompt";
const MAX_STALLED_TURNS: number = 3;
const CONTROL_TOOLS: ReadonlySet<string> = new Set([
  "get_goal",
  "start_goal",
  "start_loop",
  "update_goal",
  "goal_wait",
  "loop_wakeup",
  "loop_complete",
]);
const CONTINUATION: string =
  "Continue the goal. Verify against current artifacts and external evidence, and finish immediately actionable work. Call update_goal only when verified complete; repeat a persistent blocker as one concise reason per turn. Use goal_wait for a later check: an observation timeout is not completion, so inspect the live job instead of duplicating it. Loop tools keep loop pacing.";

export class GoalRuntime {
  readonly #host: GoalHost;
  #goal: GoalState | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #removeTasks: (() => void) | undefined;
  #removeStreamRecovery: (() => void) | undefined;
  #ticket: Ticket | null = null;
  #runId: string | null = null;
  #inRun: boolean = false;
  #recoveringStreamLoop: boolean = false;
  #startedAt: number = 0;
  #tokens: number = 0;
  #lastError: string | null = null;
  #observedWork: boolean = false;

  constructor(host: GoalHost) {
    this.#host = host;
  }

  get state(): GoalState | null {
    return this.#goal;
  }

  restore(entries: readonly unknown[]): void {
    this.shutdown();
    this.#goal = restoreGoal({
      entries,
      sessionId: this.#host.sessionId,
      now: Date.now(),
    });
    this.#removeTasks = subscribeTasks(this.#host.bus, (notice) =>
      this.#track(notice),
    );
    this.#removeStreamRecovery = subscribeStreamLoopRecovery(
      this.#host.bus,
      (sessionId) => {
        if (sessionId === this.#host.sessionId) {
          this.markStreamLoopRecovery();
        }
      },
    );
    this.#host.display(this.#goal);
    this.#schedule();
  }

  start(input: StartInput): void {
    if (this.#goal !== null && this.#goal.status !== "complete")
      throw new Error("Clear or edit the existing unfinished goal first.");
    this.#create(input);
  }

  startFromAgent(objective: string): void {
    // An agent start is always grounded in the user's established task, so a stopped goal
    // (paused, blocked or budget-limited) is replaced with a fresh objective and fresh
    // accounting instead of deadlocking the agent. Only an active goal is protected: its
    // continuation ticket may still be in flight, so reuse it instead of replacing it.
    if (this.#goal !== null && this.#goal.status === "active")
      throw new Error("Reuse the active goal instead of replacing it.");
    this.#create({ objective, tokenBudget: null });
    // Adopt the current run so its work, audits and subsequent tokens count toward the new goal.
    if (this.#inRun) this.begin();
  }

  #create(input: StartInput): void {
    this.#save(
      createGoal({
        ...input,
        id: randomUUID(),
        sessionId: this.#host.sessionId,
        now: Date.now(),
      }),
    );
    this.#lastError = null;
    this.#schedule();
  }

  pause(): void {
    this.#save(pauseGoal(this.#require(), Date.now()));
  }

  resume(): void {
    this.#lastError = null;
    this.#save(resumeGoal(this.#require(), Date.now()));
    this.#schedule();
  }

  clear(): void {
    this.#save(null);
  }

  edit(objective: string): void {
    if (objective.trim().length === 0)
      throw new Error("Objective must not be empty.");
    const goal: GoalState = this.#require();
    this.#save({
      ...pauseGoal(goal, Date.now()),
      objective: objective.trim(),
      blocker: null,
      reason: "Objective edited; explicitly resume when ready.",
    });
  }

  budget(tokens: number | null): void {
    if (tokens !== null && (!Number.isSafeInteger(tokens) || tokens <= 0))
      throw new Error("Budget must be a positive safe integer or null.");
    const goal: GoalState = this.#require();
    this.#save({
      ...pauseGoal(goal, Date.now()),
      tokenBudget: tokens,
      reason: "Budget edited; explicitly resume when ready.",
    });
  }

  wait(input: WaitInput): void {
    if (
      !Number.isInteger(input.delaySeconds) ||
      input.delaySeconds < MIN_WAIT_SECONDS ||
      input.delaySeconds > MAX_WAIT_SECONDS ||
      input.reason.trim().length === 0
    )
      throw new Error("Wait requires a reason and 60–3,600 integer seconds.");
    const goal: GoalState = this.#active();
    this.#save({
      ...goal,
      revision: goal.revision + 1,
      wait: {
        until: Date.now() + input.delaySeconds * SECOND_MS,
        reason: input.reason.trim(),
      },
      updatedAt: Date.now(),
    });
    this.#schedule();
  }

  update(status: "complete" | "blocked", reason: string): void {
    const goal: GoalState = this.#require();
    if (goal.status === "complete")
      throw new Error("Goal is already complete.");
    // A verified completion closes the goal: bookkeeping, not resumption. Record it even when the
    // goal stopped (manual pause, provider error, safe mode or exhausted budget). Blocker reports
    // still need an active goal, because only an active goal keeps pacing work.
    if (status === "blocked" && goal.status !== "active")
      throw new Error("Goal is not active; only the user can resume it.");
    if (status === "complete") {
      const blocking: readonly string[] = this.#blockingTasks(goal);
      if (blocking.length > 0)
        throw new Error(
          `${String(blocking.length)} owned tmux task(s) still running; wait for their completion notice or stop them before claiming completion.`,
        );
    }
    this.#save(updateGoal({ goal, status, reason, now: Date.now() }));
  }

  accept(text: string): boolean {
    const valid: boolean =
      this.#goal?.status === "active" &&
      this.#ticket?.text === text &&
      this.#ticket.revision === this.#goal.revision;
    if (valid) this.#ticket = null;
    return valid;
  }

  invalidateTicket(): void {
    this.#ticket = null;
  }

  begin(): void {
    this.#inRun = true;
    this.#observedWork = false;
    this.#recoveringStreamLoop = false;
    this.#lastError = null;
    this.#tokens = 0;
    this.#runId = this.#goal?.status === "active" ? this.#goal.id : null;
    this.#startedAt = Date.now();
    if (this.#goal?.status === "active")
      this.#save({
        ...this.#goal,
        turn: this.#goal.turn + 1,
        updatedAt: Date.now(),
      });
  }

  recordTool(name: string, isError?: boolean): void {
    if (isError !== true && !CONTROL_TOOLS.has(name)) this.#observedWork = true;
  }

  recordTokens(tokens: number): void {
    if (!Number.isSafeInteger(tokens) || tokens <= 0) return;
    if (this.#inRun) {
      this.#tokens += tokens;
      return;
    }
    if (this.#goal?.status === "active") {
      this.#save(
        accountUsage({
          goal: this.#goal,
          tokens,
          elapsedMs: 0,
          now: Date.now(),
        }),
      );
    }
  }

  markStreamLoopRecovery(): void {
    if (this.#inRun && this.#goal?.status === "active") {
      this.#recoveringStreamLoop = true;
    }
  }

  end(error: string | null): void {
    if (this.#goal === null || this.#runId !== this.#goal.id) {
      this.#resetRun();
      this.#recoveringStreamLoop = false;
      return;
    }
    const recoveredAbort: boolean =
      this.#recoveringStreamLoop && error?.startsWith("Run aborted;") === true;
    this.#lastError = recoveredAbort ? null : error;
    this.#save(
      accountUsage({
        goal: this.#goal,
        tokens: this.#tokens,
        elapsedMs: Math.max(0, Date.now() - this.#startedAt),
        now: Date.now(),
      }),
    );
    this.#resetRun();
    if (!recoveredAbort) {
      this.#recoveringStreamLoop = false;
      if (error === null) this.#auditProgress();
    }
  }

  #resetRun(): void {
    this.#inRun = false;
    this.#tokens = 0;
    this.#runId = null;
  }

  #auditProgress(): void {
    const active: GoalState | null = this.#goal;
    if (active?.status !== "active") return;
    const activity = queryActivity(this.#host.bus, this.#host.sessionId);
    // A finished job never blocks again. Keeping its name forever grew each saved goal state to
    // tens of kilobytes in a long session, because every turn rewrote the whole list.
    const goal: GoalState = this.#pruneFinishedTasks(active, activity);
    const waiting: boolean =
      (goal.wait !== null && goal.wait.until > Date.now()) ||
      activity.some(
        (snapshot) => pendingOwnedTasks(snapshot, goal.tasks).length > 0,
      );
    const reportedBlocker: boolean = goal.blocker?.turn === goal.turn;
    const noProgressTurns: number =
      this.#observedWork || waiting || reportedBlocker
        ? 0
        : goal.noProgressTurns + 1;
    const blocked: boolean = noProgressTurns >= MAX_STALLED_TURNS;
    this.#save({
      ...goal,
      noProgressTurns,
      status: blocked ? "blocked" : goal.status,
      revision: blocked ? goal.revision + 1 : goal.revision,
      reason: blocked
        ? "Three consecutive goal turns ended without tool evidence or a verified wait."
        : goal.reason,
    });
  }

  #pruneFinishedTasks(
    goal: GoalState,
    activity: readonly ActivitySnapshot[],
  ): GoalState {
    // Without a tmux snapshot there is no evidence either way; keep the names so the completion
    // guard in #blockingTasks still refuses to close a goal whose owned work is unaccounted for.
    if (
      goal.tasks.length === 0 ||
      !activity.some((snapshot) => snapshot.source === "tmux")
    )
      return goal;
    const running = new Set(
      activity.flatMap((snapshot) => pendingOwnedTasks(snapshot, goal.tasks)),
    );
    const tasks = goal.tasks.filter((name) => running.has(name));
    return tasks.length === goal.tasks.length ? goal : { ...goal, tasks };
  }

  compactionFinished(succeeded: boolean): void {
    if (this.#goal?.status !== "active") return;
    if (!succeeded) {
      this.#stopWithReason(
        "Context recovery failed or was cancelled; safe mode requires explicit resume.",
      );
      return;
    }
    // Successful compaction recovers a provider error, but not an explicit user abort.
    if (this.#lastError?.startsWith("Provider error;") === true)
      this.#lastError = null;
  }

  settled(): void {
    if (this.#recoveringStreamLoop) {
      this.#recoveringStreamLoop = false;
      this.#cancelTimer();
      return;
    }
    if (this.#goal?.status === "active" && this.#lastError !== null)
      this.#stopWithReason(this.#lastError);
    this.#schedule();
  }

  shutdown(): void {
    this.#cancelTimer();
    this.#removeTasks?.();
    this.#removeTasks = undefined;
    this.#removeStreamRecovery?.();
    this.#removeStreamRecovery = undefined;
    this.#ticket = null;
    this.#resetRun();
    this.#recoveringStreamLoop = false;
    this.#lastError = null;
  }

  #require(): GoalState {
    if (this.#goal === null)
      throw new Error("No goal is configured. Use /goal <objective>.");
    return this.#goal;
  }

  #active(): GoalState {
    const goal: GoalState = this.#require();
    if (goal.status !== "active")
      throw new Error("Goal is not active; only the user can resume it.");
    return goal;
  }

  #save(goal: GoalState | null): void {
    this.#host.persist(GOAL_ENTRY, goal);
    this.#goal = goal;
    if (this.#ticket !== null && this.#ticket.revision !== goal?.revision)
      this.#ticket = null;
    if (goal?.status !== "active") {
      this.#ticket = null;
      this.#cancelTimer();
    }
    this.#host.display(goal);
  }

  #stopWithReason(reason: string): void {
    this.#save({ ...pauseGoal(this.#require(), Date.now()), reason });
  }

  #track(notice: TaskNotice): void {
    if (
      notice.sessionId !== this.#host.sessionId ||
      this.#goal?.status !== "active" ||
      this.#goal.tasks.includes(notice.name)
    )
      return;
    this.#save({
      ...this.#goal,
      tasks: [...this.#goal.tasks, notice.name],
      updatedAt: Date.now(),
    });
  }

  #blockingTasks(goal: GoalState): readonly string[] {
    const tmux = queryActivity(this.#host.bus, this.#host.sessionId).find(
      (snapshot) => snapshot.source === "tmux",
    );
    if (goal.tasks.length > 0 && tmux === undefined)
      throw new Error(
        "Owned task monitoring is unavailable; enable the tmux extension before continuing.",
      );
    if (tmux === undefined) return [];
    return pendingOwnedTasks(tmux, goal.tasks);
  }

  #cancelTimer(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #schedule(): void {
    this.#cancelTimer();
    if (this.#goal?.status !== "active") return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#poll();
    }, POLL_MS);
    this.#timer.unref();
  }

  #poll(): void {
    try {
      this.#deliver();
    } catch (error: unknown) {
      this.#stopWithReason(
        error instanceof Error ? error.message : "Goal continuation failed.",
      );
    }
    this.#schedule();
  }

  #deliver(): void {
    const goal: GoalState | null = this.#goal;
    if (goal?.status !== "active" || !this.#host.isReady()) return;
    if (this.#ticket !== null) {
      if (Date.now() - this.#ticket.createdAt >= ACCEPT_TIMEOUT_MS)
        this.#stopWithReason(
          "Goal continuation was not accepted; inspect the error and explicitly resume.",
        );
      return;
    }
    const activity = queryActivity(this.#host.bus, this.#host.sessionId);
    if (
      activity.some(
        (snapshot) => snapshot.ownsContinuation || snapshot.pendingDelivery,
      )
    )
      return;
    if (goal.wait !== null && goal.wait.until > Date.now()) return;
    if (this.#blockingTasks(goal).length > 0) return;
    this.#ticket = {
      text: `${GOAL_MESSAGE_PREFIX}${randomUUID()}]\n${CONTINUATION}`,
      revision: goal.revision,
      createdAt: Date.now(),
    };
    try {
      this.#host.send(this.#ticket.text);
    } catch (error: unknown) {
      this.#ticket = null;
      if (!(error instanceof Error && error.message.includes(BUSY_ERROR)))
        throw error;
    }
  }
}
