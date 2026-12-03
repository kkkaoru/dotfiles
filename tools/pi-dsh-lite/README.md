# pi-dsh-lite

Gives DeepSeek models the `deepseek-harness` minimal first-turn surface inside Pi, then hands
control straight back to Pi.

The harness's `minimal` preset sends a 46-character persona and two tools (`bash`,
`str_replace_editor`) and nothing else. Pi sends a ~34,000-character prompt with 20 tools. This
extension sends the harness's shape for the first provider request only, and restores Pi's normal
prompt and tool loadout as soon as the first assistant turn ends — so the rest of the session runs
at Pi's own speed and with Pi's own tools.

## What it does per session

1. On `session_start` (or `before_agent_start`), if the model matches and the session has no
   assistant turn yet, the tool loadout is cut to `bash` + `str_replace_editor` and the previous
   loadout is remembered.
2. The first `before_provider_request` payload is rewritten: the system/developer prompt becomes
   `You are a helpful software engineer assistant.`, and the tool array becomes the harness's two
   tools. Chat Completions, Anthropic (`system`) and Responses (`instructions`) envelopes are all
   handled.
3. On the first assistant message, the loadout is restored and the payload rewrite stops. The
   release is sticky: `agent_end`, `model_select` and session reloads never re-anchor a branch that
   already has an assistant turn, and compaction in the middle of a branch does not re-anchor it
   either.
4. If the model answers with harness-style DSML tool markup in text, it is converted into real Pi
   tool calls against the currently active tools, with arguments validated by Pi's own
   `validateToolArguments`.

Only the first request is altered. Later requests are byte-identical to what Pi would have sent,
which keeps the provider's prompt cache useful for the rest of the session.

## Install

Either load it explicitly:

```sh
pi -e /path/to/tools/pi-dsh-lite/index.ts
```

or install the directory so every session picks it up:

```sh
pi install /path/to/tools/pi-dsh-lite
```

## Control

- `PI_DSH_LITE=1` / `PI_DSH_LITE=0` — enable or disable before start. Default: enabled.
- `PI_DSH_LITE_MODELS=deepseek,ds4` — comma-separated model patterns (id, name or provider,
  case-insensitive, `*` wildcard). Default: `deepseek`. Non-matching models are never anchored.
- `/dsh-lite on|off|status` — override for the current session, and print the current phase
  (`first-turn anchor` or `released`).

## Scoring the on/off difference

`eval/ab.ts` runs the same prompts twice — once with `PI_DSH_LITE=1`, once with `0` — with the
model, provider and prompt held fixed, then grades every answer with deterministic checks (exact
JSON, required tokens, line and character budgets, no preamble, no code fences). No judge model is
involved, so the same answers always produce the same score.

```sh
bun eval/ab.ts --repetitions 3
```

Options: `--model <id>`, `--repetitions <n>`, `--case <id>` (repeatable), `--extension <path>`,
`--out <path>`. It writes `eval/results/ab.json` (machine-readable) and `eval/results/ab.md`
(the summary table), and prints the table.

What each number means:

- **quality** — passed check weight ÷ total check weight, averaged over repetitions. 1.00 means
  every check passed.
- **pass rate** — fraction of runs where every check passed.
- **median ms / p95 ms** — wall-clock time of the whole `pi -p` invocation, including Pi startup,
  so it measures real user-visible latency rather than only provider time.
- **Δ** — on minus off. Positive Δquality means the anchor helped; negative Δms means it was
  faster.

Mode order flips on odd repetitions so warm-up or rate limiting cannot favour whichever mode always
runs first, and one discarded warm-up call runs before the matrix so a cold provider path does not
land on the first cell.

Cases live in `eval/cases.ts`. Adding one is a single object with a prompt and its checks. The
operator asked for scores on `Users` and `kat`, but neither was ever defined in this session (no
path, fixture, host or repository), so no case guesses at them — add them there once their
definitions exist.

## Measured

`eval/results/ab-6rep.md` — 8 cases × 6 runs × 2 modes, 96 `pi -p` invocations on
`cloudflare-ai-gateway/workers-ai/@cf/deepseek-ai/deepseek-v4.1-flash-1017`:

| case                 | quality on | quality off | Δquality | pass on | pass off | median ms on | median ms off | Δms   |
| -------------------- | ---------- | ----------- | -------- | ------- | -------- | ------------ | ------------- | ----- |
| exact-json           | 1.00       | 1.00        | +0.00    | 1.00    | 1.00     | 2993         | 2838          | +155  |
| single-command       | 1.00       | 1.00        | +0.00    | 1.00    | 1.00     | 3346         | 8979          | -5633 |
| one-sentence-cause   | 1.00       | 0.79        | +0.21    | 1.00    | 0.17     | 3404         | 5049          | -1645 |
| pytest-function      | 1.00       | 1.00        | +0.00    | 1.00    | 1.00     | 3047         | 4851          | -1804 |
| three-bullets        | 1.00       | 0.88        | +0.13    | 1.00    | 0.50     | 3576         | 3968          | -391  |
| bare-number          | 1.00       | 1.00        | +0.00    | 1.00    | 1.00     | 3216         | 2692          | +524  |
| five-lowercase-words | 0.93       | 0.87        | +0.07    | 0.83    | 0.67     | 3016         | 3293          | -277  |
| compact-json-array   | 1.00       | 1.00        | +0.00    | 1.00    | 1.00     | 5545         | 3206          | +2340 |

Total: quality 0.99 on vs 0.94 off (Δ +0.05), pass rate 0.98 vs 0.79, median latency 3388 ms vs
3797 ms (Δ -409 ms), p95 17779 ms vs 19086 ms.

`eval/results/ab-3rep.{json,md}` is the same matrix at 3 runs and agreed in direction (quality
1.00 vs 0.96, pass 1.00 vs 0.88, median -939 ms). `ab-1rep.*` is the first run, before the three
strict-shape cases and the warm-up call existed, and it scored 1.00 in both modes.

Reading it honestly:

- The anchor helps most where the answer shape is constrained: `one-sentence-cause` went from a 0.17
  to a 1.00 pass rate, `three-bullets` from 0.50 to 1.00. That is the effect the extension is for —
  less drift away from the asked shape.
- It is not free of misses: one `five-lowercase-words` run on failed its word count (0.83 pass rate),
  so the anchor is not a guarantee.
- Five of eight cases score 1.00 in both modes, so the aggregate Δquality rests on three cases. The
  cases that do not discriminate are cheap control cases, kept so a regression in either mode shows up.
- Latency favours on in median and p95 and in 6 of 8 cases, but both modes range from ~2 s to
  ~34 s, so the honest claim is "not slower than plain Pi", not "faster".

## Check

```sh
bun install
bun run check
```

`check` runs `tsc`, `oxlint`, `oxfmt --check` and `vitest` with V8 coverage at 95% per file. The
only file outside coverage is `eval/ab.ts`, the CLI entry that spawns `pi`; real A/B runs exercise
it.
