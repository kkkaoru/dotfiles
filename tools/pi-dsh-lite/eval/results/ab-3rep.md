# pi-dsh-lite A/B (cloudflare-ai-gateway/workers-ai/@cf/deepseek-ai/deepseek-v4.1-flash-1017)

Runs per case per mode: 3 · generated 2026-12-03T19:33:53.510Z

| case                 | quality on | quality off | Δquality | pass on | pass off | median ms on | median ms off | Δms   |
| -------------------- | ---------- | ----------- | -------- | ------- | -------- | ------------ | ------------- | ----- |
| exact-json           | 1.00       | 1.00        | +0.00    | 1.00    | 1.00     | 2998         | 2688          | +310  |
| single-command       | 1.00       | 1.00        | +0.00    | 1.00    | 1.00     | 3482         | 2488          | +994  |
| one-sentence-cause   | 1.00       | 0.83        | +0.17    | 1.00    | 0.33     | 3531         | 4554          | -1023 |
| pytest-function      | 1.00       | 1.00        | +0.00    | 1.00    | 1.00     | 3699         | 4911          | -1212 |
| three-bullets        | 1.00       | 1.00        | +0.00    | 1.00    | 1.00     | 3013         | 4252          | -1239 |
| bare-number          | 1.00       | 1.00        | +0.00    | 1.00    | 1.00     | 2852         | 2861          | -9    |
| five-lowercase-words | 1.00       | 0.87        | +0.13    | 1.00    | 0.67     | 3003         | 3772          | -769  |
| compact-json-array   | 1.00       | 1.00        | +0.00    | 1.00    | 1.00     | 2412         | 4433          | -2021 |

Total quality: on 1.00 vs off 0.96 (Δ +0.04)
Total pass rate: on 1.00 vs off 0.88
Total median latency: on 3013 ms vs off 3952 ms (Δ -939 ms)
Total p95 latency: on 8000 ms vs off 19325 ms
Latency range: on 2346-9223 ms vs off 2238-36115 ms
Median answer size: on 34 chars vs off 36 chars

Failed checks:

- one-sentence-cause: on [] off [short]
- five-lowercase-words: on [] off [five]
