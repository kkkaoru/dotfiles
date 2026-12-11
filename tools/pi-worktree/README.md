# pi-worktree

Isolated linked Git worktree tools ported from `deepseek-harness` (`worktree` + `tool-worktree`),
adapted for Pi 1.9.1's fixed-`cwd` session model and `exposure: "deferred"`:

- **Zero schema bloat on normal turns:** `worktree_list`, `worktree_create`, and `worktree_remove`
  are registered with `exposure: "deferred"`.
- **Safe isolation:** Creates linked worktrees under `<main-repo>/.worktrees/<name>` without
  fetching or disturbing uncommitted changes in the main checkout, and refuses removing the main
  worktree or dirty worktrees unless `force: true`.
- **Command:** `/worktree [list | create <name> [from] | remove <name> [--force]]`.

## Check

```sh
bun install
bun run check
```
