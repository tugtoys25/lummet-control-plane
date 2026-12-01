# Partner Ads: trust and operations (phase 3 of the dashboard work)

## Traffic claims
- Partner: **Claims** in the partner menu (`/partner-ads/claims`), also linked from Reports. A partner picks what it is about, an optional campaign, dates (UTC) and describes what happened. At most 5 open claims per partner.
- Staff: **Ad traffic quality > Claims** (`/platform/ads/claims`, same permission as Review: `adnet_review`). Each claim shows how many visits were not counted in its scope. Staff answer once: *Uphold* or *Answer, no change*, with a note (5 to 1000 characters). The partner gets the answer as a notice (and email if enabled). Both the answer and the notice are written with an audit row in one batch.
- A claim never changes a visit or an earning. To correct visits, use the review queue.
- Detection rules are not shown to partners; reasons keep the partner-safe wording.

## Network rules (datacenter, VPN, proxy)
- Built in: 17 well-known cloud and hosting networks (`worker/adnet/network-intel.js`). Visits from them are rejected as `datacenter` while **Reject datacenter visits** is on (default on).
- Staff can add any network number with a kind on **Rules > Network lists**: `blocked` (always rejects, the old behaviour), `datacenter`, `vpn`, `proxy`, or `allowed` (lifts a built-in entry, for example your own office on a cloud host). `vpn` and `proxy` follow **Reject VPN and proxy visits** (default on).
- **Limit:** residential proxies and most consumer VPNs are not caught. Only networks you list are. Dependable detection needs an outside IP-intelligence source (blueprint decision 6, not connected).
- Behaviour change: AWS (AS16509) and the other built-in networks now reject without staff listing them. Staff can set them to `allowed`.

## Integration health
- States: Active (reported within the window, no failed calls), Erroring (the site reports failed calls), Disconnected (silent longer than **integration_stale_hours**, default 24), Inactive (key never reported or revoked).
- Shown on the Sites list and per key on the site page.
- Staff addresses in `notify_staff_emails` get one email per site, state and day for Erroring or Disconnected. Like the other staff emails, this runs only while `notify_email_enabled` is on.

## Migration
`migrations-ads/0010_adnet_claims_networks.sql` (additive: `kind` column on listed networks, `adnet_claims` table). Apply to ADS_DB before deploying.
