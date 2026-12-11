# pi-session-search

Workspace-scoped cross-session memory and search tools ported from `deepseek-harness`
(`session-query` + `tool-session-query`), built directly over Pi's native `.jsonl` session storage
using Pi 1.9.1's `exposure: "deferred"` and `executionMode: "parallel"`:

- **Zero schema bloat on normal turns:** Registered as `deferred`, so Pi's built-in `tool_search`
  loads them only when querying past sessions.
- **Tools:**
  - `session_search`: Searches all workspace sessions and returns the strongest matching event per
    session (excluding the active session by default).
  - `session_event_search`: Searches matching messages and compaction summaries inside one session.
  - `session_event_read`: Reads an unabridged event and bounded surrounding context by 1-based line
    number (capped at 16,000 chars).

## Check

```sh
bun install
bun run check
```
