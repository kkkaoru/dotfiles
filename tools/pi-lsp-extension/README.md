# pi-lsp-extension

Stdio Language Server Protocol (`lsp`) navigation tool ported from `deepseek-harness` (`lsp-stdio`

- `tool-lsp`), using Pi 1.9.1's native `exposure: "deferred"` and `executionMode: "parallel"`:

* **Zero schema bloat on normal turns:** Registered as `deferred`, so Pi's built-in `tool_search`
  exposes `lsp` only when code navigation is needed.
* **Operations:** `goToDefinition`, `findReferences`, `goToImplementation`, and `hover` using
  1-based line and UTF-16 character coordinates with bounded output (50 locations / 12,000 chars).
* **Auto-discovered stdio servers:** `typescript-language-server`, `basedpyright-langserver` /
  `pyright-langserver`, `rust-analyzer`, `gopls`, and `sourcekit-lsp`.
* **Clean lifecycle:** Lazy per-(language, workspace) startup, mtime-based `didOpen`/`didChange`
  sync, per-request timeout & `AbortSignal` support, and automatic shutdown on `session_shutdown`.

## Check

```sh
bun install
bun run check
```
