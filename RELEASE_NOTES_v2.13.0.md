# v2.13.0 — Partner Ads phase 5: payouts (and Phases 1–4 merged into this stable tree)

**Control plane only. Needs `migrations-ads/0005_adnet_payouts.sql` applied to ADS_DB before deploy (back up first). Off by default. Nothing sends money.**

- This tree is your stable 2.8.4 line (migrations 0110–0114, custom hosting, banner slots) **plus** Partner Ads phases 1–4 (2.9.0–2.12.0), which were built on an older base. Only `worker/index.js`, `worker/views/layout.js`, `wrangler.example.jsonc`, `docs/PLACEHOLDERS.md`, `CHANGELOG.md` and `test/admin-shell.test.js` needed edits; nothing else of the stable tree changed.
- Tenant: stable plus the ads integration (`en/worker/ads/*`, 3 small edits). Unchanged this phase.
- Payouts: payment methods, encrypted payment profiles with a waiting period, partner two-factor (TOTP), payout requests tied to exact earnings, approve / start processing / mark paid / reject / fail, large-payout dual control, adjustments and clawbacks, reconciliation, monthly statements, report and CSV exports. See `docs/ADNET_PHASE5.md`.
- Phase 4 hardening: an earning inside a payout cannot be reversed.
- 23 new tests (`test/adnet-payouts.test.js`). Full suite 3,000 tests green (four slow-exit files pass when run alone).
