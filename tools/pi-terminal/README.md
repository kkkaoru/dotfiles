# pi-terminal

Deferred persistent interactive PTY terminal tools for Pi, ported from `deepseek-harness` (`tool-terminal`).

## Tools (`exposure: "deferred"`)

- `terminal_open`: Spawn a persistent detached tmux-backed PTY session (shell or REPL).
- `terminal_send`: Send text (and optional Enter) and wait until output settles, times out, or the session exits.
- `terminal_read`: Read a newest-relative page of sanitized scrollback lines (`executionMode: "parallel"`).
- `terminal_signal`: Deliver `SIGINT`, `SIGTERM`, `SIGKILL`, `SIGTSTP`, or `SIGHUP` to the session foreground process.
- `terminal_list`: List persistent terminals owned by this Pi session (`executionMode: "parallel"`).
- `terminal_close`: Terminate and remove an owned persistent terminal.

All owned terminal sessions are automatically closed on `session_shutdown`.
