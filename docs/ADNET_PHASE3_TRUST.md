# Partner Ads: trust and operations (phase 3 of the dashboard work)

## Traffic claims
- Partner: **Claims** in the partner menu (`/partner-ads/claims`), also linked from Reports. A partner picks what it is about, an optional campaign, dates (UTC) and describes what happened. At most 5 open claims per partner.
- Staff: **Ad traffic quality > Claims** (`/platform/ads/claims`, same permission as Review: `adnet_review`). Each claim shows how many visits were not counted in its scope. Staff answer once: *Uphold* or *Answer, no change*, with a note (5 to 1000 characters). The partner gets the answer as a notice (and email if enabled). Both the answer and the notice are written with an audit row in one batch.
- Upholding a claim can put visits back (see **Claim outcomes** below). Answering without ticking the box changes nothing.
- Detection rules are not shown to partners; reasons keep the partner-safe wording.

## Network rules (datacenter, VPN, proxy)
- Built in: 17 well-known cloud and hosting networks (`worker/adnet/network-intel.js`). Visits from them are rejected as `datacenter` while **Reject datacenter visits** is on (default on).
- Staff can add any network number with a kind on **Rules > Network lists**: `blocked` (always rejects, the old behaviour), `datacenter`, `vpn`, `proxy`, or `allowed` (lifts a built-in entry, for example your own office on a cloud host). `vpn` and `proxy` follow **Reject VPN and proxy visits** (default on).
- **Limit:** residential proxies and most consumer VPNs are not caught. Only networks you list are. Dependable detection needs an outside IP-intelligence source (open decision 6 in `docs/PLACEHOLDERS.md`, not connected; decision 5 is consent handling).
- Behaviour change: AWS (AS16509) and the other built-in networks now reject without staff listing them. Staff can set them to `allowed`.

## Integration health
- States: Active (reported within the window, no failed calls), Erroring (the site reports failed calls), Disconnected (silent longer than **integration_stale_hours**, default 24), Inactive (key never reported or revoked).
- Shown on the Sites list and per key on the site page.
- Staff alerts for Erroring or Disconnected go out once per site, state, channel and day on every channel that is set up: Slack, a generic webhook and the `notify_staff_emails` list. They no longer depend on `notify_email_enabled` (that switch is for partner emails only). See **Health page and alerts** below.

## Claim outcomes (migration 0011)
- Staff can uphold a claim and tick **count the flagged visits again**. Visits in the claim's dates and campaign that were rejected for `low_engagement`, `bot_score`, `automation`, `prefetch`, `datacenter` or `vpn_proxy` go back to qualified and their earnings are decided under the partner's current terms (at most 500 visits per claim). Each visit gets an audit row and the partner gets a notice.
- The staff form sends the box unticked unless ticked. The JSON API (`POST /api/platform/ads/claims/:id/decision`) reinstates by default; send `"reinstate": false` to answer without changing visits.
- Never reversed: repeat visits, Tor, verified crawlers, geography and network blocks, staff rejections.
- Evidence: up to 3 files of 1 MB (PNG, JPEG, GIF, WebP, PDF or plain text), type decided from the bytes. Staff can open them.
- One appeal of a declined claim, within 30 days; its answer is final.

## Banners (migration 0011)
- Staff upload a picture (PNG, JPEG, GIF, WebP, 1 MB) or paste an address, which is copied at once. The copy lives in ADS_DB, so a partner's download never depends on another site. A banner that only has an address is copied on its first successful download.
- Uploaded banners are served from `/partner-ads/banner-files/...`, the address inside the embed code.

## Health page and alerts
- **Ad traffic quality > Health** (`/platform/ads/health`, permission `adnet_sites read`): every approved site, its state, its keys, the alert channels in use and the alerts that went out. **Send a test alert** needs `adnet_settings update`.
- Settings (Overview): `alert_slack_webhook_url`, `alert_webhook_url`, `notify_staff_emails`. Webhook addresses are secrets: the history records only "set" or "cleared", and the page shows only the host. Set the Worker secret `ADS_ALERT_WEBHOOK_SECRET` to add an `x-lummet-signature: sha256=<hmac of the body>` header to webhook posts.
- Alerts: integration erroring or disconnected, suspicious traffic, applications waiting, claims waiting. A failed send is retried on the next tick; a sent one is not repeated that day.

## Partner account
Partners edit name, business, phone, preferred contact, channels and expected sources under **Account** (`/partner-ads/account`), and change their password there (it signs out their other devices). Email and country are fixed. Every change is in the history (field names only) and the partner gets a notice.

## Notifications
The full event list is `NOTIFICATION_EVENTS` in `worker/adnet/notify.js` and `docs/ADNET_NOTIFICATIONS.md`.

## Migrations
`migrations-ads/0010_adnet_claims_networks.sql` (additive: `kind` column on listed networks, `adnet_claims` table) and `migrations-ads/0011_adnet_claims_banners_alerts.sql` (claim outcomes and evidence, banner storage, alert log, `profile_updated_at`). Apply both to ADS_DB before deploying.
