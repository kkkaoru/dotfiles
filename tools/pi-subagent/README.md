# pi-subagent

Deferred subagent delegation and fresh-context Ralph loop tools for Pi, ported from `deepseek-harness` (`subagent` + `tool-ralph`).

## Tools (`exposure: "deferred"`)

- `subagent` (`executionMode: "parallel"`): Delegate a bounded task to an isolated ephemeral child `pi -p --no-session` process with concurrency limiting, recursion depth guard, optional `readOnly` mode, `AbortSignal` cancellation, and bounded output.
- `ralph`: Run a foreground fresh-agent Ralph loop toward one immutable objective, passing only a strictly schema-validated JSON handoff (`continue` / `complete` / `blocked`) across fresh child rounds.
