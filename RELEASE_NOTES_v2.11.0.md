# 2.11.0 Partner Ads phase 3 (verification)
Control plane, `lummet-ads` and casino-line template change set. Off by default. No payments, rates or earnings: qualified visits are counted only.
Setup and limits: `docs/ADNET_PHASE3.md`. Back up `ADS_DB` before applying migration 0003 (it alters `adnet_visits`).
Tested: `adnet-verification` (25), `adnet-links` (20), `adnet-interop` (2), `adnet-foundation` (27), tenant `ads-integration` (9), plus existing admin-shell, sql-boundary, hardcoding-check, nav-entitlements, csrf-guard, openapi-docs, rbac, page-cache, url-layout, index-structure. Full suites: not run.
Not tested: real traffic, a real browser (the script was run only against stubbed browser globals), real Cloudflare bot scores and ASNs, real D1, load.
