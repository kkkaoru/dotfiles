# pi-dsh-lite A/B (cloudflare-ai-gateway/workers-ai/@cf/deepseek-ai/deepseek-v4.1-flash-1017)

Runs per case per mode: 6 · generated 2026-12-03T19:43:12.557Z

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

Total quality: on 0.99 vs off 0.94 (Δ +0.05)
Total pass rate: on 0.98 vs off 0.79
Total median latency: on 3388 ms vs off 3797 ms (Δ -409 ms)
Total p95 latency: on 17779 ms vs off 19086 ms
Latency range: on 2379-34391 ms vs off 2101-34603 ms
Median answer size: on 34 chars vs off 33 chars

Failed checks:

- one-sentence-cause: on [] off [short]
- three-bullets: on [] off [three]
- five-lowercase-words: on [five] off [five]
