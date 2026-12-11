# pi-plan-mode

Cache-preserving plan collaboration mode ported from `deepseek-harness` (`plan-mode`), built on
Pi 1.9.1's native `defaultActive: false` tool disclosure and `tool_call` gating:

- **Zero overhead until used:** `exit_plan_mode` is registered with `defaultActive: false` and only
  activated on the first `/plan` entry, then kept active for the rest of the session so exiting plan
  mode never invalidates the prompt cache.
- **KV-cache-preserving gating:** Entering `/plan` never removes `edit`/`write`/`bash` from the tool
  catalog; instead, mutating calls are blocked via `tool_call` while read-only tools remain usable.
- **Reviewed exit:** `exit_plan_mode({ plan })` requires a Markdown `# ` heading and prompts the
  operator to Approve, Keep planning with feedback, or Cancel.
- **Branch persistence:** State is persisted via `pi.appendEntry` and restored across `/tree` and
  session resume.

## Commands

- `/plan` or `/plan on` — enter read-only plan mode.
- `/plan <message>` — enter plan mode and immediately send `<message>`.
- `/plan off` — exit plan mode.
- `/plan status` — show current state.

## Check

```sh
bun install
bun run check
```
