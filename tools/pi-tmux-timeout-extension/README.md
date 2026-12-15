# pi tmux timeout extension

A global [pi extension](https://pi.dev/docs/latest/extensions) that keeps pi responsive while
long-running commands continue in detached tmux sessions.

Overdue evidence is projected via `context_with_system`, preserving existing instructions and
tool declarations. It does not append a synthetic user request to each model call. Current user
constraints and goal state take precedence; a notification neither resumes a stopped goal nor
proves completion. Idle completion/overdue wakeups retain their existing delivery and deduplication
behavior; acknowledging overdue evidence still requires a successful log inspection or an explicit
bounded `tmux_check_in` decision.

## Pi Durable boundary (Pi 1.0.4)

The production entry point uses `@earendil-works/pi-durable` for a session-owned journal
and checkpointed reconciliation waits. It stores records beside the Pi session file in
`<session.jsonl>.tmux-durable`, uses fsync and an exclusive lock, and fails closed if storage
or the lock fails. In-memory Pi sessions use in-memory Durable storage. Legacy launch/display
entries are imported on first open; custom session entries remain a compatibility mirror.
Launch intent is committed before executing the tmux wrapper; completion is committed before
notification. Delivered records and artifact markers suppress normal replay. A crash between
Pi accepting a notification and its acknowledgement may still cause a duplicate notice:
this is not an exactly-once message transport.

Durable does **not** replace the OS process boundary: tmux keeps commands alive after Pi exits,
provides completion signals, and runs hard deadlines. Restoring state only reconciles existing
jobs; it never re-executes a command, including a launch whose outcome is uncertain after a crash.
Session ID namespaces, artifact checks and monotonically reserved launch IDs remain authoritative.
The short in-process delivery retries and daily artifact cleanup are not durable user workloads.

This uses the released extension API (`registerTool`, `registerCommand`, lifecycle events), not
an unpublished experimental plugin entry point. Run `bun install` here after updating, then
`/reload` or restart Pi; no global Pi upgrade or user-job restart is required.

## Behavior

- Registers the parallel `tmux_exec` tool for explicitly starting a command in detached tmux and
  `tmux_check_in` for resolving an overdue check-in with a bounded next check.
- Derives a 128-bit namespace from Pi's main session ID and uses a dedicated tmux server socket for
  that namespace. Session names are `pi-tmux-<namespace>-<counter>`, so different Pi sessions neither
  share names nor subscribe to each other's completion channels.
- Automatically rewrites `bash` tool calls with a timeout of at least 30 seconds.
- Also rewrites known-blocking commands without an explicit foreground budget: watchers; package,
  language, and workflow validation; builds, media jobs, and installs; deploy, container,
  infrastructure, database, data, and training work; network commands; broad repository inspections
  (`du -`, `find`, and recursive `grep` over `.`, `..`, or `/`); and shell-level `timeout`/`gtimeout`
  invocations of at least 30 seconds. This catches commands such as `actionlint; git diff --stat`
  even when the agent omits `timeout`.
- Treats an explicit timeout below 30 seconds as a foreground budget, even for a normally risky
  command. Ordinary local commands without a timeout remain in the foreground and receive a default
  30-second foreground timeout cap so an unexpectedly slow or hung command cannot stall Pi or block
  queued steering messages indefinitely. Commands that already invoke tmux stay in the foreground
  (preserving any explicit timeout and capping omitted timeouts at 30 seconds). The tool guidance
  tells agents to prefer `tmux_exec` whenever duration is uncertain and to reserve foreground Bash
  for bounded local work.
- Stores combined stdout/stderr in `output.log` and the numeric exit code in `exit-status` under the
  system temporary directory.
- Returns the tmux session name and both file paths immediately so pi remains available for input.
- Shows every active task with its local start and estimated completion date/time in a persistent
  widget above the editor, and reports the active task count in the footer. Automatic Bash rewrites
  use the original timeout as the estimate **and preserve it as a hard runtime limit**; explicit
  `tmux_exec` calls accept separate `estimatedDurationSeconds` and `timeoutSeconds` values.
  Tasks restored after `/reload` or session resume are shown too.
- Reconciliation checks active tasks once per minute, removes orphaned tasks when both the tmux
  session and exit-status file are gone, marks them as `orphaned`, and prevents them from remaining in
  the widget indefinitely.
- Reconciliation also detects live jobs past their estimate, changes their row to `⚠ overdue`, and
  wakes Pi for a progress check without pretending that the command finished. A successful `read`
  of that exact live job's log marks the current check-in `✓ checked · running`: the task stays
  visible and tracked, but no longer shows an unhandled warning. This acknowledgment is persisted
  across `/reload` and keeps the row quiet for 30 minutes instead of the unchecked five-minute
  cadence. It does not certify process health or completion, and a new reminder restores
  `⚠ overdue`; completion removes the row. Reload alone never acknowledges work or stops a process.
  Check-ins arrive within one minute of the estimate and repeat about every five minutes while the
  job remains unchecked. Reload/resume immediately checks overdue restored jobs, including legacy
  jobs without an estimate (two-minute fallback). While Pi is busy, pending check-ins are injected
  into the next model call via the `context` event instead of waiting for the entire run to settle.
  This does not abort a streaming response or running tool. Idle sessions still receive follow-up
  wakeups; compaction defers injection until safe.
- `tmux_check_in` turns an inspected check-in into an explicit decision. After inspecting a live
  job, the agent calls it with the exact `sessionName` and a bounded `nextCheckSeconds`; the job's
  estimate is rebased, the pending notice is cleared, the row shows `⏳` with the new expectation,
  and the next check-in is scheduled at that time. It never stops, kills or completes the job and
  cannot revive a job that already finished. This lets a long-running watcher stay tracked without
  repeating the same `⚠ overdue` notice every five minutes.
  Context injection and follow-up delivery alone do not acknowledge a check-in: uninspected
  notices remain available to later model calls until a successful `read` of that job's exact
  `logPath` (a leading `@` is accepted) or `tmux_check_in`. Failed reads, status-only reads and
  unrelated tools do not acknowledge it. A delivered notice is not re-sent every retry tick; the
  next five-minute overdue reconciliation sends a fresh follow-up if the live job remains
  unresolved. A read only quiets the next reminder for 30 minutes; a check-in schedules exactly the
  requested next check. If the agent settles without inspecting, the pending notice is delivered
  once as a normal persistent follow-up instead of being silently lost. Receiving that follow-up
  does not prove the model acted on it. Repeated pending notices are deduplicated, and
  reconciliation before context injection removes jobs that finished in the meantime. Batches
  contain at most 20 jobs and rotate so overflow is not starved.
- `output.log` is capped at 512 MiB so a command that reads its own log cannot fill the disk. At the
  cap the log gets an error line, the pipe closes so the command dies of SIGPIPE on its next write,
  the exit status becomes 1 and the completion notice carries an `ERROR` line for the agent.
  A command that ignores SIGPIPE and stops writing keeps running; bound it with `timeoutSeconds`.
- A command with a shell loop (`for`/`while`/`until` in command position) gets a `WARNING` in its
  launch result, reminding the agent to ensure it terminates and never reads pi-tmux logs.
- A hard `timeoutSeconds` uses GNU `gtimeout`/`timeout` to send TERM to the command process group,
  escalating to KILL after five seconds. It runs inside the detached job, so enforcement continues
  while Pi is closed. The normal completion path records the exit status and wakes Pi: usually 124
  for timeout, or 137 after forced killing. Without GNU timeout the bounded job fails clearly with
  exit 127 rather than silently running without a deadline. Estimates alone **never kill jobs**.
- Registers `/tmux-tasks [status|clear|hide|show|reset]` for session-scoped display control. `clear`
  persistently dismisses currently visible rows without stopping their jobs or completion monitoring;
  `hide` and `show` control the whole widget, and `reset` restores all tracked rows. The state survives
  `/reload` and session resume through the Durable journal and mirrored custom session entry.
- Subscribes to a per-command `tmux wait-for` completion channel and starts an immediate continuation
  when tmux signals completion; minute reconciliation also covers missed signals, orphans, and overdue
  check-ins.
- Sends completion continuations with Pi's supported `{ deliverAs: "followUp" }` delivery mode. While
  Pi is busy, it also shows a transient completion notification and retains the continuation internally
  until `agent_settled`. Delivery from that event is deferred by one event-loop turn so multiple
  settled handlers cannot all observe idle before an earlier asynchronous `sendUserMessage` call has
  activated or queued its run. Together with the explicit delivery mode, this prevents re-entrant
  prompt dispatch and a new prompt racing the final handoff. Settled delivery does not require full
  idleness: `followUp` queues behind whatever Pi is already running, so a queued notice or check-in is
  never starved by a continuous continuation loop. If several tasks finish while Pi remains
  busy, their eventual follow-up reports aggregate success/failure counts and only the newest task's
  command and artifact paths. All tasks are still marked delivered, so stale intermediate details do
  not flood a later agent turn or return after `/reload`.
- Names same-day completion as `HH:mm → HH:mm | <command>` and includes dates on both timestamps
  only when it spans local calendar dates: `MM-DD HH:mm → MM-DD HH:mm | <command>`. The tmux session
  identity remains in internal metadata and artifact paths but is omitted from completion displays.
  A nonzero result adds
  `command_exit=<code>` and is shown as a command-failure warning rather than a tmux extension error.
  Command whitespace is collapsed and the identity is capped at 160 characters.
- Persists `launch.json` beside every job and records each launch as a versioned custom Pi session
  entry. `/reload` and later resume restore only entries whose namespace matches the current main Pi
  session and whose artifact directory still exists, then re-subscribe through that session's
  dedicated tmux socket and immediately reconcile existing `exit-status` files. Entries whose
  temporary artifact directory was already removed are discarded instead of being reported as
  orphaned historical tasks. Runtime restoration rejects mismatched socket names, session names,
  and completion channels. A `completion-delivered` marker prevents duplicate continuation.
- Defers completion that arrives during session compaction, then delivers it after compaction or
  `agent_settled`. As a backstop for event paths that never fire, every deferred completion also arms
  a 5-second retry flush that re-arms until the queues drain. The tick carries no run-completion
  signal, so unlike settled delivery it only flushes while the agent is idle and leaves mid-run
  notices to context injection. Finished jobs therefore stop blocking goal completion audits
  without manual reloads or retries. Compaction events also reconcile tracked exit-status files
  immediately.
- Uses one shared temporary-directory timestamp to allow at most one cleanup scan per 24 hours across
  reloads and Pi sessions. Cleanup examines artifacts sequentially, stats `exit-status` first, reads
  content only after the seven-day age threshold, and removes one directory at a time. It never uses
  unbounded `Promise.all`, never scans hourly, preserves active/incomplete jobs, and its unreferenced
  timer does not keep Pi running.

Detached jobs are not killed when a Pi process exits. Hot `/reload` restores immediately. If the
process is closed, the job cannot wake that closed process, but resuming the same Pi conversation
restores its recorded launch, reconciles completed status, and wakes the resumed context. Completed
output remains available
for seven days and is also cleaned on the next Pi startup if Pi was not running at the scheduled
cleanup time.

## Goal cooperation

With the local `pi-goal-extension`, session-scoped event-bus snapshots report live task names, the
pending completion/overdue delivery flag, and which task names that pending delivery belongs to.
Launch notices associate only jobs started while that session's
goal is active; pre-existing unrelated jobs do not stall the goal, and neither does a pending notice
for a job the goal does not own. Goal continuations defer to these
notifications and do not poll the model or relaunch live jobs. Pausing/clearing a goal does not kill
processes or stop tmux monitoring. See `../pi-goal-extension/README.md` for limits and verification.

## Claudex integration

This package exports its potentially blocking-command policy as
`@kkkaoru/pi-tmux-timeout-extension/policy`. `pi-claudex-provider` consumes that policy because its
Claudex gateway calls Pi providers directly without running Pi's agent loop. In that environment the
matching operation is delegated to Claude Code's native `run_in_background` Bash lifecycle instead
of starting another tmux session. This package only ships `claudex-hook.ts`; it is installed into
Claudex's isolated Claude Code settings as a `PreToolUse` fallback, so the final Claude Code tool
input is normalized even when a routed provider omits the background flag. A Bash `PostToolUse`
`asyncRewake` hook then watches
the native output file with `fs.watch`; completion wakes the exact originating Claude context with
task ID, exit status, output path, and a result-inspection request. It does not poll, `TaskStop`, or
control SubAgent lifetime. Normal standalone Pi usage continues to use `tmux_exec` and `tmux wait-for`
exactly as described above.

## Examples

Pi can call the tool directly:

```text
tmux_exec({ command: "gh run watch 32847265628 --exit-status --compact" })
```

A potentially blocking Bash call is rewritten automatically, even if the agent omits `timeout`:

```text
bash({ command: "bun run check" })
```

An intentionally bounded external check stays in foreground:

```text
bash({ command: "curl --max-time 10 https://example.com/status", timeout: 10 })
```

For open-ended log streams, always bound the observation window:

```text
tmux_exec({ command: "bunx wrangler tail --format=json > /tmp/worker-tail.json", estimatedDurationSeconds: 60, timeoutSeconds: 90 })
```

A check-in is not completion. Inspect progress and either stop the specific unnecessary job or
arrange a bounded next check. Do not launch a duplicate watcher or wait indefinitely for it to exit.
An unchecked estimate-only job receives automatic overdue reminders every five minutes until it
finishes or becomes orphaned; a checked job stays quiet for 30 minutes. Busy sessions coalesce
reminders and keep them in successive model calls until the notice is resolved, rather than
accumulating queued prompts. Use `read` on the reported log path and inspect process state, then
stop the job or call `tmux_check_in` with a realistic `nextCheckSeconds`; a read only quiets the
current check-in, while `tmux_check_in` records the decision and schedules the next check.
Acknowledgment is not completion or evidence that the underlying work succeeded. Context-only notices are not
persisted in conversation history; reload/resume rechecks live jobs. No notice can interrupt an
already streaming model response or running tool: delivery resumes at the next model boundary or
settled event. Existing jobs are not retroactively given a kill deadline by `/reload`.

## Install

Hard deadlines require GNU coreutils (`brew install coreutils` on macOS). No additional package is
needed for estimate-only check-ins. After updating, run `/reload` in each affected Pi conversation;
this restores and checks its jobs without restarting or killing them.

From the dotfiles root:

```bash
./create-symlinks.sh
```

This links the extension to `~/.pi/agent/extensions/tmux-timeout`. Restart pi or run `/reload`.

## Quality checks

```bash
bun install
bun run check
bun run smoke
```

`smoke` disables network access, loads the extension with the installed native SDK, and uses
an isolated real tmux job and real Durable JSONL storage to verify lock exclusivity, recovery
and notification deduplication. It only cleans its own fixture namespace.

Verified together with `pi-loop-extension` and `pi-goal-extension`: 160 + 93 + 101 unit tests,
all component checks/coverage gates and all three offline smoke scripts pass on Pi 1.0.4.
Tmux line coverage is 99.89%, branch coverage 98.70%. No model calls or user workloads are used.
