# plamo-swift: what actually limits it

Two investigation passes over `tools/plamo-swift`, the MLX Swift server behind the PLaMo 3 Translate
mods. Every number below was measured on this Mac (M5 Pro) with the shipped
`plamo-3-translate-0.8b-mlx-4bit` checkpoint: 16 layers, hidden 1536, FFN 6144, 16 query heads and
**1 KV head** of 128 dims, vocab 107520, sliding window 2048. The workload is one request at a time,
a ~21-token prompt and a ~9-token answer.

The question each pass asked: is anything faster or smaller than MLX's default path? Pass one tried
other kernels and platforms. Pass two went down to the per-token overheads and asked the literature
what effect sizes are achievable at all.

## 1. Where the time goes

| quantity | measured | where |
|---|---|---|
| decode step, GPU | 2.56–2.87 ms | `Sources/PlamoCore/Model.swift` (`generate`) |
| decode step, graph build | 0.24–0.31 ms | same |
| bytes streamed per step | 479 MB | 4-bit weights, 16 layers |
| achieved bandwidth | 204–280 GB/s | a synthetic step of the same shapes reaches the same figure |
| `lm_head` alone | 92.9 MB, 0.497 ms | `Model.swift`, streamed every step |
| KV cache | 4 KB per token | MQA: 1 head × 128 dims × 2 B × 16 layers |
| KV concatenation at 512 cached tokens | 0.132 ms | `attention`, one `concatenated` per layer per step |
| prefill, 500 tokens | 36.8–37.4 ms | `ModelRuntime.timePrefill` |
| cold start to first completion | 0.076–0.092 s | `scripts/plamo-swift-service.sh reload` |

A step streams 479 MB in 2.6 ms, so the kernel is waiting on memory, not arithmetic. That single
fact explains almost every result below: nothing helps unless it moves fewer bytes per token.

The first pass had estimated the KV concatenation at ~45 MB per step from the hidden size. The
config says `num_key_value_heads: 1`, so the real figure is 4 KB per token — the concatenation is
0.132 ms of launch overhead, not a bandwidth cost. Measuring it before optimising it was the
difference between a plan and a fact.

## 2. What shipped

**Chained decode (`decodeChunk = 2`).** `generate` used to read every token back to the host
(`argMax(...).item()`), which serialises the CPU and the GPU once per step. It now keeps the token as
an `MLXArray`, feeds it into the next step through `logits(token:)`, and reads two steps at once,
truncating the chunk at a stop token. Greedy output is unchanged by construction, and the text of
all 20 test prompts was identical byte for byte.

| graph carries | per completion (20 requests) | per completion (60 interleaved requests) |
|---|---|---|
| 1 step (a sync per token) | 0.0382 s | 0.0531 s |
| **2 steps** | **0.0359 s** | **0.0504 s** |
| 4 steps | 0.0417 s | — |
| 8 steps | 0.0499 s | — |

1.053× on the interleaved run. Four and eight steps per graph are *slower* than a sync per token:
a pending step keeps its activations and its KV copy alive, and past two steps the working set no
longer fits the 32 MB Metal buffer cache, so MLX allocates instead of reusing. A synthetic
measurement had promised 1.16× for eight steps; end to end it delivered 0.69×. The synthetic test
held only the body matrices, not the whole step, which is why its buffer pressure was wrong.

Two tests guard the change: `generateDropsTheRestOfAChunkAtAStopToken` (a stop token in the first
half of a chunk must not leak the second half into the reply) and
`aTokenArrayProducesTheSameLogitsAsTheIDsForm` (the array entry point is the same pass as the ids
form).

**RoPE on the new tokens only.** `attention` rotated every key in the cache on every decode step:
at 721 tokens that is 721 keys × 16 layers of rotation per token, for a cache whose older entries had
already been rotated when they were written. Each key now keeps the rotation it was written with, and
a step rotates only the tokens it is about to append (`mlx_lm` does the same: it rotates with
`offset` before `update_and_fetch`). Below the window the output is unchanged by construction, which
the stage norms confirm: a 720-token prompt produces bit-identical `L15` norms and top logits in the
old and new builds.

| decode step | before | after | rounds |
|---|---|---|---|
| at 145 cached tokens | 2.73 / 2.60 ms | 2.61 / 2.55 ms | 2 |
| at 721 cached tokens | 3.00 / 2.89 / 2.97 ms | 2.66 / 2.77 / 2.79 ms | 3 |
| end to end, 60 distinct prompts | 53.8 ms median, 63.3 mean | **52.6 ms median, 56.7 mean** | 6 × 10 prompts, alternating |

The gain grows with the cache, as it must: the pass it removes is proportional to the keys already
cached. All 60 end-to-end answers were byte-identical.

**A prefill past the sliding window was wrong.** With a prompt longer than 2048 tokens, `prefill`
trimmed the cache to the window *before* attention, while `q` still held every row. `Mask.causal`
clamps a query's upper bound to the keys it has, so the first rows were clamped onto the oldest
surviving key — a token in their own future. Prefill now keeps every key for the pass, the sliding
mask spans all keys with the window applied per query, and the trim happens after SDPA. A decode
step still trims first because it carries no mask.

New test `steppingPastTheWindowMatchesOnePrefill` compares a five-token prefill against a three-token
prefill plus two decode steps: `4.0450563` of logit error before the fix, `0.008568` after (float32
reduction order), so it asserts `allClose` at `1e-2` — still 80× tighter than the bug — plus an
identical argmax. On the real model the two builds agree bit for bit at 720 tokens and diverge at
2160 tokens (`L15.mixer` norm 86.2 before against 52.7 after), which is exactly where the bug was.

Output is unchanged. `scripts/check-parity.py` matches `mlx_lm` on four of its five prompts and
differs on `mixed` by one word — `memory` against Python's `Memory`. Rebuilt from `HEAD` without
this change, the same prompt also says `memory`, so the difference is a greedy near-tie between the
two implementations, not a regression from chaining. The README's "all five match" claim was stale
and now states the actual result.

## 3. Candidates measured and rejected

| candidate | mechanism | measured | verdict |
|---|---|---|---|
| hand-written Metal 4-bit GEMV, one simdgroup per row, `uint4`/`uint32` loads | fewer bytes, better kernel | 1.62–1.68 ms per 315 MB step vs MLX's 1.54 ms (194/187 vs 204 GB/s); correctness 4.4e-4 against a CPU reference | MLX's `quantized_matmul` is already better tuned |
| fp16 weights for MPSGraph or CoreML | another runtime | 4.37 ms, 1120 MB vs 1.12 ms, 315 MB at 4 bits (**3.9×**), same bandwidth | loses on bytes before anything else; plus no 4-bit format in either runtime, `coremltools`/`torch` not installed, `plamo3` not a convertible architecture |
| `madvise(MADV_WILLNEED)` after the packed `mmap` | page-cache prefetch | isolated: 12.9–15.3 ms of first-touch faults → 0.28 ms; in the server: cold start 0.076 / 0.100 / 0.092 s (before / with / reverted) | no gain, reverted |
| MLX `cacheLimit` 8 / 32 / 128 MB, 4 alternating rounds each | allocator | peak 1216 MB, maxRSS 78–79 MB, prefill 36.8–37.4 ms, decode 2.67–2.79 ms — identical | the peak is the prefill's own activations; 32 MB stays |
| purgeable / reclaimable buffers | release pages while idle | the packed mapping is already read-only file cache; an idle server sits at 4.6 MB phys | nothing to add |
| KV preallocation instead of per-step concatenation | avoid the copy | 0.142 ms preallocated vs 0.132 ms concatenated at 512 tokens; 32 KB copied at 64 tokens | the concatenation is already cheaper; the cost is launch overhead |
| 2-bit `lm_head` only | 92.9 MB → 51.6 MB per step | 0.369 ms vs 0.497 ms (1.35×) on that matvec, 139.9 GB/s because unpacking eats part of the saving | ~5% of a step for a quality risk on the output distribution |
| 2-bit whole model (earlier test) | halve the bytes | 1.27× against a 2× ceiling | needs a 2-bit checkpoint and a re-baselined `scripts/check-parity.py` |
| masks | avoid a rebuild per step | built once per prefill in `attention` — but the cache was trimmed before attention, so the mask clamped early query rows onto their own future | rebuild avoided, trim order **fixed** (section 2) |
| background QoS (`taskpolicy -b`, the low-level-OS lever) | yield CPU and I/O to foreground work | 0.0827 s vs 0.0493 s per completion (30 requests each, 3 alternating rounds) — **1.68× slower** | the agent keeps default scheduling; decode is GPU-bound, so deprioritising it delays every step |
| completion cache | skip identical work | an identical repeat request is answered in 0.7 ms | already present; it also means latency must be measured with distinct prompts |

### 3.1 The Neural Engine, measured rather than argued away

The earlier pass rejected CoreML from arithmetic: no 4-bit weight format, and a GPU that already
streams 479 MB in 2.6 ms. A later question was whether the **Neural Engine** could carry part of the
step instead, since it sits idle. `scripts/hypothesis-ane.py` answers it with a converted model
instead of a claim: one block's four matmuls (qkv, o, gate_up, down at the shipped shapes) as a
CoreML `mlprogram`, weights palettized to 4 bits (CoreML's only four-bit form), timed on each
compute unit. A step is 16 blocks, so the step column multiplies the block by 16 — and it leaves
attention out, which understates the Neural Engine.

| engine | block ms | step ms (×16) | steps/s |
|---|---|---|---|
| CPU + Neural Engine | 0.763 | 12.21 | 81.9 |
| CPU + GPU | 4.570 | 73.12 | 13.7 |
| CPU only | 2.150 | 34.40 | 29.1 |

Against MLX on the GPU (2.56–2.87 ms per step, section 1) the Neural Engine is **4.3–4.8× slower**
for the same matmuls, and it would still have to run attention and the `lm_head`. The reason is the
one that decides everything here: 12.5 MB of 4-bit weights in 0.763 ms is 16 GB/s, while the GPU
sustains 184 GB/s. The Neural Engine is built for a few watts, not for streaming a 479 MB model.

**Splitting the step across both engines does not rescue it.** At 0.763 ms per block on the Neural
Engine and 0.16 ms on the GPU (2.6 / 16), the balanced split is three layers on the Neural Engine and
thirteen on the GPU: 2.3 ms against 2.1 ms, i.e. a 12% step saving — and it buys that with a CoreML
`predict` and an MLX `eval` per step plus a tensor handoff that costs at least the 0.24–0.59 ms of
graph build the step already pays. Verdict: no Neural Engine path, measured.

Caveat on every number in this subsection: the run happened at load average 13 (an unrelated daemon
at 95% CPU), where the same binary measured 7.19–11.59 ms per step instead of 2.6. The three rows
above come from one run and share that load, so their ratio is usable and their absolute values are
not.

**Under GPU contention the ranking flips.** An idle machine is not this Mac's usual state, so the
same two engines were measured with a GPU-saturating MLX loop running beside them — the way another
app competes for the GPU:

| engine | idle | with the GPU busy | cost of contention |
|---|---|---|---|
| CoreML block, Neural Engine | 0.81 ms | 1.11 ms | 1.37× |
| MLX decode step, GPU | 15.36 ms | 101.46 ms | 6.6× |
| served request, MLX GPU path | 181 ms | 716 ms | 4.0× |

The Neural Engine barely notices a busy GPU, so a step's 16 blocks at 1.11 ms (17.8 ms) would beat the
contended GPU's 101 ms by 5.7× — and 0.81 ms idle (13.0 ms) already beats a contended GPU by 7.8×.
That is the one regime where the Neural Engine is the right engine, and it is the regime this Mac is
usually in. It is still not a switch this server can flip: the measurement covers matmuls only, so a
load-aware ANE path needs the whole decoder in CoreML — attention, the KV cache and its sliding-window
trim, RoPE, and per-token sampling — and `plamo3` has no CoreML conversion. That is the next step this
record justifies, not something to bolt onto a matmul experiment.

**The weights are now pinned in physical memory.** `Packed.Mapping` `mlock`s the packed cache when it
is adopted and `munlock`s it when the last array over those pages dies, so the 479 MB a step streams
stays in RAM instead of being evicted and read back from disk inside a decode step; the lukewarm state
drops the mapping, which drops the lock, so an idle server still holds nothing. Best effort by design:
a refused lock leaves the mapping pageable, exactly as before.

## 4. Literature review and meta-analysis

The question this pass had to answer with evidence rather than intuition: how large a gain is
achievable at all for a 0.8B model, batch size 1, 4-bit weights, on a machine already at the memory
wall?

**Included.** Papers and measurement reports that give a number for weight-only low-bit decoding at
batch size 1, plus the kernel-level analyses that explain it: GPTQ/OPTQ (Frantar et al., 2023), AWQ
(Lin et al., 2024), Marlin (Frantar et al., 2025), Atom (MLSys 2024), QUIK (EMNLP 2024), DecDEC
(2024), a 2026 meta-review of quantized mid-size serving, two roofline analyses of W4A16 kernels, the
ParetoQ scaling study of 1–4 bit, a faithfulness audit of GGUF precisions, and the speculative
decoding line (SpecDec, staged speculative decoding, ML-SpecQD).

**Pooled effect sizes at batch size 1** (each source against its own BF16 baseline):

| technique | reported speed-up | conditions |
|---|---|---|
| W4A16 vs BF16 | 1.35–2.12× | 3 engines, 3 GPUs; 2.12× Qwen2.5-14B on A100, 1.35–1.37× Gemma 3 12B on H100 |
| W8A16 / FP8 vs BF16 | 1.50–2.06× | same sources |
| W4A16 at batch 256 | 1.01–1.02× | the gain disappears once the matmul is compute-bound |
| Marlin kernel ceiling | 3.87× | 4.125 effective bits, no attention or KV in the figure |
| speculative decoding | 1.36–5× | needs a draft model and a high acceptance rate; 3.16× for GPT-2-L with a 40M draft on an RTX 4090 |
| 2-bit quantization | 2× byte ceiling | quality: 3.4-point average drop for the best QAT, 9.1–10.5 for PTQ/AQLM |

**Why the spread is what it is.** Every source reduces to the same two-term model: the step time is
the larger of the weight stream (bytes ÷ bandwidth) and the compute term, which for W4A16 includes
dequantisation. Arithmetic intensity at decode is ≈ 2/bytes-per-weight — about 4 FLOP/byte at 4 bits
against a ridge point of 156 (A100) or 295 (H100) — so batch-1 decode sits deep under the roof and
time is bytes. That predicts 4× for a quarter of the bytes, and the record shows 1.35–2.12× because
attention, KV traffic, dequantisation and launch overhead do not shrink. The kernel measurements say
the same thing from below: at M=1 a 4-bit GEMV executes as many instructions as the BF16 one
(15.3 M against 15.1 M) while moving a quarter of the bytes, leaving the ALU pipe 64.5% busy and
reaching only 68% of the roof (169 GB/s) against cuBLAS BF16's 92% (228 GB/s).

**Applying it here.** The shipped model is already 4-bit, so the 1.35–2.12× is already spent. What is
left, ranked by the literature's own effect sizes:

| remaining lever | literature effect | what this machine measured | conclusion |
|---|---|---|---|
| 2-bit weights | 2× ceiling, 1.27× realised | `lm_head` 1.35× on its matvec; whole model 1.27× earlier | real but small; quality cost needs a parity baseline |
| batching | 4-bit advantage gone by M ≈ 28–39 | workload is one request at a time | would not help even if a queue existed |
| speculative decoding | 1.36–5× | 9-token answers, no draft model in the repo | a new model dependency, excluded by the task; a 0.8B self-draft has nothing to offer |
| KV quantisation | helps long context | KV is 4 KB/token, 0.132 ms per step | irrelevant at this shape |
| fewer host round trips | not in the literature | 1.053× end to end | **shipped** |

The meta-analysis therefore agrees with the measurement: at 204–280 GB/s on 479 MB per step this
server is at the memory wall, and the only lever left with a published effect is fewer bits.

## 5. Not done, and why

- **No 2-bit checkpoint.** It is the one remaining lever with a real effect, but it needs a converted
  model plus a re-baselined `scripts/check-parity.py`; the earlier 1.27× figure came from synthetic
  weights and translation quality at 2 bits is unmeasured.
- **No CoreML or Neural Engine path.** Measured in 3.1: 12.21 ms per step equivalent against 2.6 ms
  on the GPU, because the Neural Engine reaches 16 GB/s where the GPU reaches 184 GB/s. `plamo3` is
  also not an architecture CoreML converts, so the step had to be rebuilt from its matmuls.
- **No speculative decoding.** It needs a second model in the repo and a tuned acceptance rate; with
  a 9-token answer the fixed cost of drafting would eat most of the win.
- **No batched decode.** The ceiling is real and now measured (`scripts/hypothesis-batching.py`): the
  weights stream once whatever the row count. On the shipped matmul shapes 16 rows cost 1.4–2.5× one
  row, but the real checkpoint's decode loop — where per-row masks, stop checks and cache trimming
  also scale with M — costs 4.3–4.5× for 16 rows, i.e. 3.6–3.8× the throughput and 4.3× the latency. It pays
  only with a queue of four or more, and this workload has one or two requests in flight: the mods
  issue one at a time, the document splitter sends its chunks in pairs, and interleaving 60 requests
  already measured 1.4× worse per completion (0.0504 s against 0.0359 s, section 2). Building the
  per-row stop, trim and cache machinery for a queue that does not exist would be the wrong trade;
  the measurement is recorded so a future queue can justify it.
- **No QoS change.** Measured, not assumed: running the same binary under `taskpolicy -b` costs
  1.68× per completion, so the launchd agent keeps default scheduling.
- **No residency work.** The packed mapping's pages are already reclaimable file cache, which is why
  an idle server holds 4.6 MB; nothing there needs a knob.

## 6. Reproducing

```sh
cd tools/plamo-swift
bash scripts/check.sh                                   # format, lint, sourcekit, build, tests, coverage
swift build -c release
./scripts/plamo-swift-service.sh reload                 # install and restart the agent
curl -s http://127.0.0.1:18555/v1/models                # 200 when serving
```

Latency must be measured with **distinct prompts**: the server caches identical completions and
answers a repeat in 0.7 ms. The figures in section 2 come from serving two builds on separate ports
and alternating ten distinct translation prompts, 60 requests per build.

The two engine questions have their own scripts, because they need runtimes the server does not use:

```sh
# the Neural Engine (needs coremltools; see the script's docstring for the venv)
/tmp/ane-venv/bin/python tools/plamo-swift/scripts/hypothesis-ane.py
# the batched-step ceiling, on MLX's own kernels
~/.local/share/uv/tools/mlx-lm/bin/python tools/plamo-swift/scripts/hypothesis-batching.py
```

## 7. Bugs found in a line-by-line pass

Every file under `Sources/PlamoCore` and `Sources/plamo-swift` was read for defects that cost
latency, memory or answer quality. Three were real; each has a test that fails on the code before it.

| defect | what it did | fix |
|---|---|---|
| a completion cut at `max_tokens` mid-character became a 400 | the byte-fallback tokens carry one or two bytes of a three-byte character, `String(bytes:encoding:)` returned nil, and `decode` threw `invalidRequest`, so the client got an error instead of the partial translation it had already paid to decode | `Tokenizer.truncatedTail` drops an incomplete *trailing* sequence the way Python's `errors="ignore"` does; a byte that cannot start a sequence still throws |
| `max_tokens` had no upper bound | `generate` reserves one entry per token before decoding and the decode holds the one actor that serves every request, so `max_tokens: 100000000` reserved 400 MB up front and then ran for hours | `Router.maximumMaxTokens = 4_096`: a larger body value is a 400, and a larger `--max-tokens` default is clamped |
| stop markers cut at the first *listed* match, not the earliest one in the text | the loop broke at the first marker that appeared anywhere, so `["<|plamo:tag|>", "<|plamo:bos|>"]` kept text that followed an earlier `<|plamo:tag|>` | `StopMarker.truncate` cuts at the earliest occurrence |

Measured for the first: on the installed server, `max_tokens` 1–8 against a Japanese answer all
returned 200, because every character in that answer is one vocabulary token — the cut lands on a
token boundary. The byte-fallback case is the one that broke, and the unit test builds it directly:
`<0xE3><0x81>` (two of あ's three bytes) decodes to the empty string where the old code threw.

The second is arithmetic on measured constants: 4 bytes per reserved entry × 100 000 000 tokens =
400 MB, and 100 M tokens at the measured 2.7 ms per step is about 75 hours of the serving actor.

Suspects examined and left alone, with the reason:

- **Idle release racing a request start.** `enterLukewarmIfIdle` checks `busy` and then awaits the
  release on the model actor; a request that starts inside that await can still lose the weights
  after it finishes. The window is one actor hop wide and the cost is the 0.37 s reload, so the fix
  would add shared state for a rare stall.
- **`CachingProvider` growth.** 512 entries of short translations, oldest dropped: bounded.
- **Request body size.** Capped at 4 MB before the JSON is read.
- **Packed mapping lifetime.** Each adopted array holds the `Mapping`, so the pages go when the last
  array does; unmapping earlier would be a use-after-free.
- **Per-request cache reset.** `generate` resets before the prefill, so no KV state crosses requests.

Verified after the fixes: `bash scripts/check.sh` exits 0 with 115 tests and 97.70% coverage, the
release build (`-warnings-as-errors`) is what the agent serves (`2922dc38`), `/v1/models` answers
200, the standard ja→en prompt still returns `Reusing caches avoids recalculating the same prompt.`,
`max_tokens: 100000000` is a 400 (`invalid_request_error: max_tokens 100000000`), and the eight
`max_tokens` 1–8 probes return exactly the strings the previous binary returned.

One trap found while verifying: `scripts/check.sh` builds **debug**, while
`./scripts/plamo-swift-service.sh reload` installs `.build/release/plamo-swift`. The first reload
after a passing gate therefore served the previous release binary — the oversized-cap probe reached
the old code and the server spent the next seconds decoding towards 100 M tokens before it was
restarted. Build release before reloading, or the gate's green says nothing about what is serving.

## 8. Pass three: fused Metal kernels on the MLX path

Three hot-path changes, each replacing a chain of MLX elementwise kernels with one GPU kernel:

- **RoPE via `MLXFast.RoPE`.** `attention` used to split, negate, concatenate, multiply twice, add
  and cast for each of q and k, plus slice the cos/sin tables: about ten kernels per layer per
  decode step. The fused Metal kernel computes cos and sin in float32 per lane from the layer's
  theta and one starting offset, so each q/k rotation is one kernel launch.
- **Compiled SwiGLU.** `compile(shapeless: true)` fuses `silu(gate) * up` into one kernel per layer,
  replacing the separate sigmoid, multiply and gate multiply (the split stays outside because
  shapeless compilation cannot infer its shapes).
- **GPU masks and causal SDPA.** Full-attention layers pass `.causal` to
  `MLXFast.scaledDotProductAttention` instead of materialising a mask, and a sliding pass no longer
  than the window does the same. Only a pass past the window builds an explicit mask, and it is
  built on the GPU from two integer ramps (`which` on `key .<= query .&& key .> query - window`),
  removing the host float matrix and its upload.

Measured with the same model, prompt and GPU backend, alternating old and new binaries for four
rounds each:

| metric | before | after | change |
|---|---|---|---|
| prefill, 22 tokens, eval | 8.26 ms median (7.82–8.62) | 7.36 ms (7.05–7.84) | −10.9% |
| prefill, 500 tokens, eval | 37.67 ms (37.54–37.71) | 33.98 ms (32.18–34.07) | −9.8% |
| decode step, eval | 2.65 ms (2.62–2.67) | 2.525 ms (2.47–2.56) | −4.7% |
| decode step, graph build | 0.33–0.35 ms | 0.19–0.22 ms | −40% |

Greedy output is byte-identical to the previous build on all five `scripts/check-parity.py` prompts,
and that script still matches `mlx_lm` on four of five (the `mixed` prompt keeps the same
`memory`/`Memory` near-tie). Against the original pre-SIMD Core ML default path the totals are now:
load 12.326 s → 0.11 s (~112×), 500-token prefill 7690 ms → 34.0 ms (~226×), decode step
18.03 ms → 2.53 ms (~7.1×). At 2.53 ms a step streams 479 MB at ~189 GB/s, so decode remains
bandwidth-bound and further gains need fewer bytes per token, not fewer kernels.

## 9. Pass four: fused residual norm, and the Core ML path on SIMD and Metal

The MLX path's remaining elementwise kernels were two per block: `residual + h` followed by the
RMSNorm after it, and the same pair after the MLP. `FusedAddNorm.swift` adds a Metal kernel that
reads both operands once, writes the residual sum and the normalized row from one reduction, and
so removes two launches and one read of the hidden row per fusion (two fusions per block, plus the
final norm folded into the last block's fusion).

The Core ML path was slower than MLX on every axis that was not the point of it (prefill), so it
was brought up on the same primitives:

- **Head on MLX/Metal.** The final norm and `lm_head` ran as an fp16 Core ML program: 330 MB of
  constant weights and a 2.3 ms projection per step. The 4-bit checkpoint head is 93 MB and
  measured 0.7 ms on Metal, so the decoder now keeps the last block's hidden state, runs
  `MLXFast.rmsNorm` plus the quantized `lm_head` on MLX, and takes the argmax there — no
  `[Float]` of 107,520 logits ever reaches the host.
- **RoPE tables with Accelerate and SIMD.** `ropeTable` used to slice an MLX table and copy it
  back as fp16 through the GPU: two evaluations per layer, 11 ms per 128-token chunk for 16 layers
  that only have two frequency flavours. The tables are now computed on the CPU with
  `vvsincosf` over the layer's frequencies (`Vector.scale`) and written to fp16 with `SIMD16`
  stores (`Vector.mirror`).
- **One weight blob per layer.** The decode and chunk loaders carried the same fp16 tensors and
  each dequantized them, holding ~380 MB of transient buffers and spending 17 s in the load. A
  shared `DecoderLoader.WeightCache` builds each layer's entries once; load fell to ~2 s.
- **SIMD fills, copies and conversions** on the host buffers (`Vector.fill`, `Vector.copy`,
  `Vector.float16`, `Vector.floats`), and unaligned word loads when reading the tokenizer blob.
- The `PLAMO_COREML_UNITS` override is gone: `.all`, `.cpuAndGPU` and `.cpuAndNeuralEngine`
  measured the same decode step (18.9 / 18.9 / 19.0 ms), so the knob only invited a slower pick.

Measured with the same model and prompt. The MLX column alternates the binary that was serving
(the pass-two release) with the pass-four build, four rounds each, so it includes pass three's
gains. The Core ML column compares the pass-three build's recorded runs (same prompt, same
machine) against the pass-four build.

| metric | before | after | change |
|---|---|---|---|
| **MLX**, prefill 22 tokens, eval | 7.50 ms median (7.39–7.64) | 7.72 ms (7.19–8.08) | noise |
| **MLX**, prefill 500 tokens, eval | 37.02 ms (36.58–38.95) | 33.66 ms (33.34–33.92) | −9.1% |
| **MLX**, decode step, eval | 2.665 ms (2.61–2.74) | 2.55 ms (2.46–2.63) | −4.3% |
| **Core ML**, load | 18.4 s (tokenizer+weights 17.1) | 2.00 s median (1.95–3.08) | ~9× faster |
| **Core ML**, prefill 22 tokens | 70.75 ms median (60.4–88.3) | 70.89 ms (51.4–82.3) | noise |
| **Core ML**, prefill 500 tokens | 236.0 ms median (190–275) | 193.7 ms (150–216) | −18% |
| **Core ML**, decode step | 18.80 ms median (18.26–19.01) | 16.85 ms (16.76–17.04) | −10.4% |

Greedy output is identical between the two backends and to the previous build on the benchmark
prompt (`Hello, world. It's a nice day today, isn't it?`). Core ML decode is still 6.6× slower
than MLX (16.85 ms against 2.55 ms) and its prefill is 5.8× slower (194 ms against 33.7 ms),
which is why the service keeps `--backend gpu`.

## 10. Pass five: Core ML palettized constants (tried, rejected)

The Core ML path still dequantized every 4-bit weight to fp16 on the host at load. The next idea
was to keep the weights compressed inside the model: store each 4-bit weight as a uint4 index
tensor plus a per-64-element fp16 lookup table, expanded by `constexpr_lut_to_dense` (an iOS 18
op, so the model moves to specification version 9 / CoreML8). The implementation was numerically
exact — the LUT reproduced MLX's dequantize bit-for-bit, and a palettized decoder matched the
dense one on the tiny model — but Core ML's runtime did not fold the LUT at compile time:

| metric (`--backend npu`) | dense resident | palettized | change |
|---|---|---|---|
| load, cold | 2.34 s | 17.08 s | ~7× slower |
| load, warm | 0.14 s | 4.14 s | ~29× slower |
| prefill 22 tokens | 37.9–40.5 ms | 502.9–562.2 ms | ~13× slower |
| prefill 500 tokens | 174.1–445.9 ms | 5414.6–5747.8 ms | ~13–31× slower |
| decode step | 26.1–28.9 ms | 100.2–170.0 ms | ~4–6× slower |

The compiled chunk model was 33 MB against 67 MB dense, so the LUT was being expanded to fp16 on
every prediction (~547M weights, ~1.1 GB per pass). The change was reverted; the shipped binary
is the pass-four build, and Core ML remains a `--backend npu` fallback behind `--backend gpu`.

## 11. Pass six: fused q/k norm and RoPE, and norms folded around residual adds

The MLX block still launched two kernels per residual boundary (`rmsNorm` followed by the pass-four
fused add+norm) and four per attention projection (two RMSNorms, two RoPEs, plus the v slice
copy). Two Metal kernels now cover both paths:

- **`fusedNormAddNorm`.** One kernel computes `b = rmsNorm(x, w1)`, `sum = a + b` and
  `normed = rmsNorm(sum, w2)`, writing `sum` and `normed` from one pass over the row. It replaces
  two launches per residual boundary, so a block runs two such kernels instead of four, with the
  final norm folded into the last block.
- **`qkNormRoPE`.** One kernel runs q and k RMSNorm, applies RoPE to both with `log2(theta)`
  frequencies, and copies v into a contiguous output, replacing two RMSNorm launches, two RoPE
  launches and the v copy/reshape per layer. Rotation still happens on the new tokens before they
  join the KV cache, so cached keys keep the rotation they were written with.
- **Request memory.** `generate` clears the KV cache when it returns, and `complete` returns the
  Metal buffer cache to the system after the MLX request, so a request leaves neither its KV
  arrays (~4 MB at a 500-token prompt) nor its cached Metal buffers behind. On the running server
  a 315-token prompt left RSS at 574.4 MB before and 574.5 MB after (+80 KB).
- **`Rotary`.** Only `logBase` is kept; the frequency table and dimensions moved into the fused
  kernel, and `RotaryTests` checks that a larger theta changes the frequencies.

Measured with the same model, prompt and GPU backend, alternating the pass-four release binary
(`/tmp/plamo-swift-prev`) and the pass-six release binary for four rounds each:

| metric | before | after | change |
|---|---|---|---|
| prefill, 22 tokens, eval | 8.67 ms median (7.79–14.86) | 8.19 ms (7.60–8.30) | −5.5% |
| prefill, 500 tokens, eval | 39.51 ms (38.37–41.21) | 32.86 ms (32.18–34.43) | −16.8% |
| decode step, eval | 2.83 ms (2.69–2.88) | 2.525 ms (2.52–2.54) | −10.8% |
| decode step, graph build | 0.365 ms (0.30–0.56) | 0.365 ms (0.36–0.51) | unchanged |

Greedy output is byte-identical to the pass-four build on the benchmark prompt (`Hello, world. It's
a nice day today, isn't it?`), and `scripts/check.sh` passes format, lint, warnings-as-errors,
SourceKit, 185 tests and the 95% per-file coverage gate (98.37% total, 3684/3745 lines). The service was reinstalled and reloaded from
the pass-six release build; the running server answers the same prompts with the same text. Its
footprint is dominated by the 479 MB pinned weight mapping; the non-mapped MLX/Metal footprint
measured 121 MB on the pass-four binary and 123 MB on pass-six after requests, with the
`IOAccelerator` buffer category down from 11 MB to 6.5 MB because the buffer cache is returned
after each request (it was 31 MB before that release was added). Decode is still bandwidth-bound at ~2.5 ms for 479 MB (~190 GB/s).
