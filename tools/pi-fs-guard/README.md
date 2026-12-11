# pi-fs-guard

Read-before-edit and optimistic-concurrency (CAS) file guard ported from `deepseek-harness`
(`fs-observation-policy`) for Pi's built-in `edit`, `write`, and `str_replace_editor` tools.

- Registers **zero new tools** (no tool-catalog or prompt-cache overhead; complements Pi 1.9.1's
  native multi-hunk fuzzy `edit` tool directly).
- Records each file's on-disk version (size, mtime, and SHA-256 content hash for files up to 8 MiB)
  whenever `read`, `edit`, `write`, or `str_replace_editor` succeeds.
- Blocks blind `edit` or `write` overwrites of existing unread files, while allowing `write` to
  create brand-new non-existent files immediately.
- Blocks edits/overwrites if the file on disk was modified externally since last observation.
- Set `PI_FS_GUARD=0` to disable.

## Check

```sh
bun install
bun run check
```
