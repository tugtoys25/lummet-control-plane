# 2.10.0 Partner Ads phase 2 (links and one site)
Control plane 2.10.0 and casino-line template (tenant) change set. Off by default. Records clicks and page loads only; no earnings, no money.
Setup order and everything left out: `docs/ADNET_PHASE2.md` (control plane) and `docs/ADS_INTEGRATION.md` (template).
Tested: `adnet-links` (20), `adnet-interop` (2, real site code against the real lummet-ads Worker), `adnet-foundation` (27), tenant `ads-integration` (9), plus existing admin-shell, sql-boundary, nav-entitlements, csrf-guard, openapi-docs, rbac, hardcoding-check, config-security-hardening, index-structure, page-cache, url-layout. Full suites: not run.
Not tested: a real browser (the script was run only against stubbed browser globals), real Cloudflare, real D1, a reserved domain's DNS and route, email.
