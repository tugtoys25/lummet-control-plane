# 2.9.0 Partner Ads phase 1 (foundation)
Switched off until staff set `module_enabled` to `on`. Requires binding a new D1 database `ADS_DB` and applying `migrations-ads/`. See `docs/ADNET_PHASE1.md`.
Tested: `test/adnet-foundation.test.js`, plus the existing admin-shell, sql-boundary, rbac, csrf-guard, csp, openapi-docs, nav-entitlements, hardcoding-check, platform-domains and ad-slider files. Full suite: not run.
Not tested: a real Cloudflare deployment, real D1 (tests use the node:sqlite shim), email.
