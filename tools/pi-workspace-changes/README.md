# pi-workspace-changes

Per-turn workspace file change tracker ported from `deepseek-harness` (`workspace-changes`), with
**zero added model tools**:

- Snapshots git working-tree status (`git status --porcelain=v1 -z -uall`, bounded 3s timeout &
  8 MiB output cap) with per-file SHA-256 fingerprints at `agent_start` and `agent_end` so even
  repeated edits to already-dirty files are captured accurately per turn.
- Falls back to tracking successful `write`/`edit`/`str_replace_editor` touches in non-git folders.
- Displays a compact footer status badge (`Δ +A ~M -D`) when the latest turn changed files.
- Commands:
  - `/changes` — shows files changed in the last turn and cumulative session total.
  - `/diff [path]` — displays bounded unstaged `git diff` (12,000-char cap).

## Check

```sh
bun install
bun run check
```
