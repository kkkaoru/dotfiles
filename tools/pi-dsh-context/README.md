# pi-dsh-context

Cache-friendly context features ported from `deepseek-harness` to complement Pi's built-in system
prompt and ancestor `AGENTS.md` loader (with zero added tools and zero system-prompt mutations):

- **Nested `AGENTS.md` / `CLAUDE.md` discovery & live reconciliation** (`src/nested-instructions.ts`):
  Pi loads global and ancestor context files up to `cwd`. Whenever `read`, `write`, or `edit`
  touches a descendant subdirectory below `cwd`, this extension discovers nested
  `AGENTS.override.md`, `AGENTS.md`, `CLAUDE.md`, `AGENTS.local.md`, and `CLAUDE.local.md` (with
  SHA-256 trimmed-content deduplication and a 64 KiB cap) and reconciles live edits or deletions via
  stat fast-paths.
- **Throttled `time-context`** (`src/time-context.ts`): Emits current local timestamp, IANA
  timezone, and elapsed duration via hidden turn messages at most once every 10 minutes
  (`PI_TIME_CONTEXT_INTERVAL_MS`, `0` disables), keeping Pi's prompt cache prefix intact.
- **TTY-verified `tmux-context`** (`src/tmux-context.ts`): Verifies `ps -o tty=` matches
  `tmux display-message '#{pane_tty}'` (avoiding inherited `$TMUX` false positives in IDE terminals)
  and emits session/window/pane updates only on change.

## Check

```sh
bun install
bun run check
```
