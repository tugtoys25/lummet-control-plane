# Partner Ads: hardening after the production-readiness review

What changed, where, and what is still open. Migration `0007_adnet_browser_match.sql` is additive (two nullable columns on `adnet_visits`).

## Fixed
| Finding | Fix |
|---|---|
| Engagement is whatever the browser claims | `visible_ms` is capped at the time since the click (+3 s slack); extra page views need 2 s of real time each (`ads-service.js`, `addPageViews`) |
| `/ads/collect` is an unauthenticated amplifier | The site checks the token (key id, HMAC, age) before calling lummet-ads, rate-limits per visit (40 / 10 min) and per address (120 / min), and requires Origin or `Sec-Fetch-Site: same-origin` (tenant `worker/ads/integration.js`) |
| Failed calls vanish | Each failed call is logged and counted; the heartbeat reports the count and staff see it as the key's last error |
| CSV turns `-0.01` into text | Plain decimals stay numbers; every other formula-looking value is still guarded |
| Credits cannot be paid | A credit creates an approved earning (`adj:<ref>`), so payouts can cover it; reconciliation does not count it twice |
| Repeat check uses the IP hash alone | Same network **and** same browser string (setting `verify_repeat_match`, `network_only` restores the old rule); a visit also carries yesterday's hash so one midnight no longer resets the window; IPv6 is grouped by /64 |
| Script ignores the consent banner | When a page loads the cookie banner the script waits for acceptance and forgets the token on refusal |

## Still open (not in this change)
- No queue or dead-letter queue: a call that fails is counted and logged, not retried. Add one before real traffic.
- Scale: about 20 D1 queries per visit, no daily rollups, settings re-read per request, rate limiting still writes a row per click.
- Credits made before this change stay unpayable (none exist while payouts are off).
- The tenant rate limit is per Worker instance, not global. It bounds abuse, it is not exact.
- Brokerage-line site (`luminousagents/src/ads/*`): needs the same token check, rate limit, Origin check, `ip_hash_prev`, IPv6 `/64` key and failure counter. Not in the zip.
- Email notices, conversions, scoped rules, partner account lifecycle, banner upload, page sync, retention and erasure job, IP intelligence.

## Deploy order
Control plane first (migration, then Worker), then the sites. Older sites keep working: they send no `ip_hash_prev` or failure counts, and unsigned-token checks only apply on updated sites.

## Second round
| Item | What changed |
|---|---|
| Site key by hand | The key is applied to the site's running Worker when it is made, revoked, relinked or the ads site is approved or disabled (`worker/adnet/site-push.js`, see ADNET_AUTOMATION.md) |
| Lost events | A signed call that failed on our side gets its nonce back, so the site retries the same request (3 attempts, 0.3 s and 1.2 s apart, in the background). A retry refused as a replay means the first attempt arrived. Clicks are not retried: the visitor is already being redirected |
| Retention | The sweep erases network and browser hashes of visits older than `retention_days` (default 180, minimum 35), 500 visits per run. Needs migration `0008_adnet_retention.sql` |

Not in this change: a Cloudflare Queue and dead-letter queue (retry covers a short outage, not a long one), daily rollup tables, settings
cache, conversions, scoped rules, partner account lifecycle, banner upload, page sync, domain verification, IP intelligence, currencies.
