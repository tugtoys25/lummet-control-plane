# Partner Ads, Phase 3: verification

Builds on Phases 1 and 2. Still off by default and **still no money**: a visit that passes every step ends as `qualified`. Rates, holds, budgets and earnings are Phase 4. Run the shadow period (invited partners, real traffic, no earnings) before Phase 4 and use it to set the thresholds below.

## The steps, in order
1. **Eligible at click** (Phase 2, plus geography): partner approved, campaign active and in date, site approved, page and domain active, module on, and the visit's country passes the geography filters. A click that fails geography is recorded as `rejected` with its reason (no token is issued; the visitor still lands on the site). Other ineligible clicks record nothing.
2. **Proof of arrival:** the destination site reports the page load with a valid, unused token. A visit that never arrives becomes `abandoned` (`no_arrival`) when the sweep runs.
3. **Hard rejects** (first match wins, each with a stable reason): `replay` (a second page-load report on one token), `tor` (Cloudflare country `T1`), `prefetch`, `automation` (headless browsers, scripts, crawlers, no browser identity), `verified_bot` (always on), `bot_score` (below your threshold; needs Cloudflare Bot Management, otherwise the rule never fires), `blocked_network` (ASN on your list), `unknown_country`, `device_not_allowed`, `blocked_source` (referrer host on your list), `repeat_visit` (same network, same campaign, inside the window; the earlier visit must still count).
4. **Engagement:** visible time, scroll depth, pages in the tab, optional interaction. Messages only raise stored values. If the rules are met, the visit moves on at once. If not, it waits; after `verify_finalize_minutes` the sweep rejects it as `low_engagement`.
5. **Risk review:** `traffic_spike`, `network_cluster`, `identical_behaviour`, `poor_history` send the visit to the review queue instead of qualifying it. `ip_changed` (address differs between click and load) is shown but does not send a visit to review.
6. **Hold:** Phase 4. Qualified visits are the input.

A final status is written once (guarded update). Machine verdicts live on the visit row; staff decisions, rule changes and network or geography edits go to the permanent history.

## Staff pages (Partner Ads menu)
- **Review:** queue with flags and the visit's numbers. Qualify, or reject with a reason (audited). "Finish visits whose time is up now" runs the sweep by hand.
- **Rules:** every threshold in one place (needs `adnet_rules update`), geography rules, blocked networks.
- **Reports:** by day, country, continent, reject reason, device, referrer; filter by 1, 7, 30 or 90 days and by site, partner or campaign id. Counts only.
- Campaign pages show visit status, reason and flags. Partners get a **Reports** page with counts by day and country and a "not counted" breakdown in plain words ("Not a genuine visit", "Repeat visit", "Country not accepted", "Visitor left too soon"); detection rules are not spelled out to partners.

## The browser script and site Worker (casino-line template)
The script now also keeps the token in the tab (`sessionStorage`, gone when the tab closes), counts interactions (a number only), measures visible time and scroll depth, counts further pages in the tab, and sends a few small messages: load, an engagement update after 15 seconds, and a final one when the page is hidden. The site Worker clamps and re-shapes each message, adds a hash of the address, signs it and forwards it. The site also sends the network number, bot score, verified-bot flag and prefetch flag at click time. Engagement is accepted for 2 hours after the page loaded.

## Turn it on
1. `wrangler d1 migrations apply ADS_DB --remote` (adds `0003_adnet_verification.sql`). It alters `adnet_visits`; take a backup first.
2. Redeploy the control plane and `lummet-ads`. Add the cron trigger from `lummet-ads/wrangler.example.jsonc` (every 10 minutes) so unfinished visits are closed.
3. Redeploy the site Worker (casino-line template).
4. Partner Ads > Rules: review the defaults, add blocked networks and geography rules.

## Permissions (area `platform`)
New: `adnet_review`, `adnet_rules`, `adnet_reports`. Verification settings need `adnet_rules update`; `adnet_settings` still covers the module switches.

## Limits you should know
- Browser signals can be faked by a capable script. Country and network come from Cloudflare. Reliable VPN and proxy detection needs an outside list: the blocked-network list is yours to maintain.
- The address hash changes at midnight UTC, so `repeat_visit` and cluster checks work within a UTC day, not across days. There is no cookie or browser fingerprint.
- Visible time is the longest on any single page, not the sum across pages.
- Reports are computed from the visits table on demand. Daily totals, queues for batched writes and archiving come with the load test (Phase 6); expect slow reports at large volumes until then.
- Consent: the script runs without asking. Whether a visit without consent may qualify is still open decision 5 (consent handling, `docs/PLACEHOLDERS.md`); decision 6 is the IP-intelligence service; today nothing checks the site's consent banner.

## Files
New: `migrations-ads/0003_adnet_verification.sql`, `worker/adnet/{verification,staff-verify-routes}.js`, `worker/views/pages/adnet-staff-verify.js`, `test/adnet-verification.test.js`.
Changed: `worker/adnet/{config,ads-service,protocol,partner-campaign-routes,partner-routes,staff-routes}.js`, `worker/repositories/adnet-ads.js`, `worker/views/pages/{adnet-staff,adnet-staff-ads,adnet-partner-campaigns}.js`, `worker/views/layout.js`, `worker/index.js`, `lummet-ads/{worker.js,wrangler.example.jsonc}`, `test/{adnet-links,admin-shell}.test.js`. Template: `en/worker/ads/{sdk,integration}.js`, `en/test/ads-integration.test.js`, `en/docs/ADS_INTEGRATION.md`.
