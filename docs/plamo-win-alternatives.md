# PLaMo 3 Translate on my-win: runtime and memory investigation

Question: besides the running `llama-server` (llama.cpp b12360, Vulkan), is there a way to
serve `pfnet/plamo-3-translate-0.8b` on my-win (Windows 10, Ryzen 5 3600, Radeon RX 6900 XT,
gfx1030 / RDNA 2) with **less memory** and **higher speed**?

All numbers below were measured on my-win with `llama-bench` / the Pi plugin's request pattern
(8 concurrent translations) unless marked *research*.

## Baseline (kept, with one change)

llama.cpp b12360 Vulkan, Q4_K_M (544 MiB), `-ngl 99 -fa off -np 8 -c 40960 -t 6 --sleep-idle-seconds 60`:

| metric | value |
| --- | --- |
| prefill `pp512` | 12,866 tok/s |
| decode `tg128` | 301.8 tok/s |
| active VRAM (ctx 65536 / 8 slots) | 965 MB |
| active VRAM (ctx 40960 / 8 slots) | 839 MB (same speed) |
| active VRAM (ctx 32768 / 8 slots) | 796 MB (burst 5% slower) |
| idle VRAM after 60 s | 2 MB (sleep; next request wakes in ~2.4 s) |
| 8-request burst | 209-379 ms |

The only change kept is `-c 40960` (5120 tokens per slot, enough for the plugin's 1500-char
prompt plus its 4096-token cap): 126 MB less VRAM at the same speed.

## llama.cpp-family settings measured

| setting | result |
| --- | --- |
| `-fa on` | decode 313-315 tok/s (+4%), but prefill on RDNA 2 collapses: `pp512` 9,950, `pp1024` 4,988, `pp2048` 2,796 vs 12,100-12,800 with `-fa off` (2.5-4x slower) |
| `GGML_VK_ENABLE_MEMORY_PRIORITY=1` | no change on this 0.8B model (12,899 pp / 301.6 tg vs 12,819 / 300.5) |
| `-ub 1024` | same as 512; `-ub 256` slower prefill (10,176) |
| KV cache q8_0 | needs `-fa 1`; slower (tg 296 vs 315, pp 9,713 vs 9,955); only saves ~130 MB at 64k |
| KV cache q4_0 | same requirement; not kept |
| Q4_0 GGUF (548 MiB) | faster decode (321 tok/s) but visibly worse on hard sentences (`It was raining` vs `It had been raining`, `After much hesitating` vs `After much deliberation`) |
| Q3_K_M GGUF (461 MiB) | `pp512` 12,102, tg 313.6 (+3.9%), 15% less weight memory; quality slightly lower on 1/8 hard sentences (`After much hesitating`) |
| Q2_K GGUF (389 MiB) | tg 323 (+7%), but `pp512` 9,016 (-30%) and quality clearly lower (`拒否` vs `断る`, `completed` vs `complete`) |
| llama.cpp b13604 Vulkan | slower prefill (7,207 vs 9,922 at `-fa 1`); runtime shaderc codegen not tuned for RDNA 2 yet |
| ROCm 10.0 builds (b13604, b12532) | no gfx1030 device: HIP backend does not load, CPU fallback (62 tok/s). Despite rdna-forge's b12532 claim, the Windows release has no RDNA 2 kernels |
| CPU-only (AVX2/FMA `haswell` DLL) | 62-64 tok/s decode, 339-385 tok/s prefill: fallback only |
| speculative decoding | only draft-model speculation in b12360; no smaller PLaMo model exists to draft |

## Non-llama.cpp options considered (research)

| engine | verdict |
| --- | --- |
| ONNX Runtime + DirectML | DirectML is in sustained engineering (new work moved to Windows ML). `onnxruntime-directml` 1.24.4 has cp312 win_amd64 wheels. PLaMo3 would need an ONNX export with past-KV I/O; DirectML recompiles graphs for each new shape, and varying translation prompt lengths would pay that repeatedly. No int4 MatMulNBits path verified on DML. Not pursued past the feasibility check. |
| torch-directml 0.2.5 | cp312 win_amd64 wheel exists (9 MB + torch). Python + transformers per-token overhead on a 0.8B model is typically far slower than llama.cpp; weights in fp16 are 1.6 GB (vs 544 MB Q4_K_M). Not pursued. |
| PyTorch ROCm 10.2 (rdna-forge) | gfx1030 is reported working, but ROCm under WDDM VRAM contention drops 4.3x (rdna-forge), the install is multi-GB, and fp16 weights double memory. Worse fit than Vulkan llama.cpp. |
| MLC-LLM / TVM Vulkan | no PLaMo 3 model definition; would need a TVM model implementation and compile. Not viable in this pass. |
| NCNN Vulkan, MNN | no PLaMo 3 support; conversion would need custom layers. |
| Custom Vulkan compute engine (rdna-forge kernels) | the only path likely to beat llama.cpp's Vulkan shaders on RDNA 2, but it means writing the full PLaMo 3 runtime (RMSNorm+offset, SWA/full attention, YaRN RoPE, SwiGLU, quantized GEMV). Large effort; not attempted. |
| ik_llama.cpp | author states Vulkan is not competitive there (CPU/CUDA only). |
| llamafile | CPU-only (AVX2); slower than GPU. |
| KoboldCpp / Ollama / LM Studio | llama.cpp-based; same engine and same speed. |
| Windows ML | ORT-based wrapper over DirectML; same limits. |
| OpenVINO / SYCL | Intel GPUs only. |

## Conclusion

llama.cpp's Vulkan build remains the best option on my-win: 544 MB of weights, 839 MB VRAM
active (2 MB idle with sleep), 12.9k tok/s prefill, 302 tok/s decode, 8-way request batching.
The best measured memory reduction without a quality hit is `-c 40960` (126 MB saved);
Q3_K_M saves another 15% of weights at a small quality cost and +4% decode. Non-llama.cpp
runtimes either lack PLaMo 3 support (MLC, NCNN, MNN), target other hardware (OpenVINO, SYCL),
are in sustained engineering with shape-recompile costs (DirectML/Windows ML), or would need a
custom Vulkan engine (rdna-forge-style) to plausibly beat llama.cpp.
