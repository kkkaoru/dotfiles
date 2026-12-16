# pi-ptc-extension

Applies the DeepSeek Harness PTC runtime defaults (`docs/subsystems/ptc-runtime.md`,
`packages/ptc-runtime/ptc-runtime-node/src/config.ts`,
`packages/core/tool-registry-ptc/src/config.ts`) to Pi's `codemode` tool.

Pi enables PTC by default through `.pi/agent/settings.json`:

```json
{
  "defaultTools": ["+codemode"],
  "codemode": { "mode": "only" }
}
```

`mode: "only"` matches the Harness PTC root: only the program entry (`codemode`, the equivalent
of `run_code`) is declared to the model, and every callable tool is listed with its generated
declaration in the `codemode` prompt section.

## What the extension enforces

- `timeout_ms` defaults to `120000` when the script's `// @options:` line omits it, and values
  above `600000` are capped to `600000` (Harness `timeoutMs` / `maxTimeoutMs`).
- Nested tool-call attempts are capped at `floor(timeout_ms / 60000 * 1024)`, so the default
  two-minute timeout allows 2048 attempts (`maxSubCallsPerMinute`).
- At most `10` nested tool calls from one program overlap (`maxParallelSubCalls`); later calls
  wait for a slot.

Harness limits that Pi hardcodes and this extension cannot change: output cap is 16 MiB of
script text and image data (Harness `maxOutputBytes` is 64 MiB), the QuickJS heap limit is fixed,
and every script runs in a fresh VM rather than the Harness persistent REPL. A blocked nested
call rejects inside the script; the Harness aborts the whole program when the allowance runs out.

## Check

```sh
bun install
bun run check
```
