# 2.12.0 Partner Ads phase 4 (money)
Control plane and `lummet-ads` change set (the casino-line template is unchanged this round). Off by default. **No payments, payment profiles or payouts.** Back up `ADS_DB` before applying migration 0004.
Setup, rules and limits: `docs/ADNET_PHASE4.md`. Open decisions 1 to 6 are now `[OPEN]` entries in `docs/PLACEHOLDERS.md`; payment must not go live until 1 to 5 are answered.
Tested: `adnet-money` (28), `adnet-verification` (25), `adnet-links` (20), `adnet-interop` (2), `adnet-foundation` (27), plus existing admin-shell, sql-boundary, hardcoding-check, nav-entitlements, csrf-guard, openapi-docs, rbac. Full suite: not run.
Not tested: real D1 (the test database runs batches as one transaction like D1, but it is not D1), real traffic, load, a real browser, any payment.
