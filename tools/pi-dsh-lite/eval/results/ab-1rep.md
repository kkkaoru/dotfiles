# pi-dsh-lite A/B (cloudflare-ai-gateway/workers-ai/@cf/deepseek-ai/deepseek-v4.1-flash-1017)

Runs per case per mode: 1 · generated 2026-12-03T19:28:10.231Z

| case               | quality on | quality off | Δquality | pass on | pass off | median ms on | median ms off | Δms    |
| ------------------ | ---------- | ----------- | -------- | ------- | -------- | ------------ | ------------- | ------ |
| exact-json         | 1.00       | 1.00        | +0.00    | 1.00    | 1.00     | 33426        | 18118         | +15308 |
| single-command     | 1.00       | 1.00        | +0.00    | 1.00    | 1.00     | 2554         | 3609          | -1055  |
| one-sentence-cause | 1.00       | 1.00        | +0.00    | 1.00    | 1.00     | 8486         | 3470          | +5016  |
| pytest-function    | 1.00       | 1.00        | +0.00    | 1.00    | 1.00     | 2654         | 4880          | -2226  |
| three-bullets      | 1.00       | 1.00        | +0.00    | 1.00    | 1.00     | 3069         | 3856          | -787   |

Total quality: on 1.00 vs off 1.00 (Δ +0.00)
Total pass rate: on 1.00 vs off 1.00
Total median latency: on 3069 ms vs off 3856 ms (Δ -787 ms)
Median answer size: on 54 chars vs off 54 chars
