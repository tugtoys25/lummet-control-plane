# Partner Ads load test (local)

Run: 2026-11-29T22:47:13.991Z · Node v22.23.5 · in-memory SQLite, **not D1**. Not a production capacity figure.

| Measure | Result |
|---|---|
| Visits / concurrency | 1500 / 25 |
| Signed calls | 4500 in 6.0 s (746/s) |
| Click latency p50 / p95 / p99 (ms) | 39.9 / 58.8 / 87.0 |
| Event latency p50 / p95 / p99 (ms) | 27.6 / 49.6 / 66.8 |
| Errors / ineligible | 0 / 0 |
| Visits stored / double earnings | 1500 / 0 |
| Storage growth per visit | about 1608 bytes |
| Visits that would fill 10 GB at that rate | about 6.2 million (before reports, ledger growth and other rows) |
| Verdict | PASS |
