# Partner Ads phase 26: five-minute setup for outside sites

1. **Address of lummet-ads**: Partner Ads > Settings > `ads_base_url` (https, no path). Needed for the snippet and the CNAME option.
2. **One active reserved domain**: Partner Ads > Domains. Outside sites only receive reserved-domain links.
3. **Policy**: `site_proof_policy` = `advisory` (shown only), `required` (DNS, file or meta tag must pass, or staff give a written reason), `required_or_snippet` (the live snippet also counts).
4. **Turn on**: `partner_sites_enabled` = on lets approved partners use Partner Ads > My sites. Staff can still add sites themselves.
5. **Optional**: `site_auto_approve` (approve a site the moment its owner proves control), `staff_notify_email` (email each alert once per person), `site_proof_recheck_action` (`disable` also switches a site off when its proof is gone), `outside_site_tracking` (`review` default, `trusted`, `off`), `site_proof_reminders`.

Give the owner these four values (shown on the site page, copy-ready): the DNS TXT or CNAME record, the text file, the meta tag, the one-line snippet. Any one proves ownership. Visits reported by the snippet wait in the review queue unless `outside_site_tracking` is `trusted`.

## Owner tools added after phase 26 (all additive, no new migration)
- **Move a site between partners** (staff): Partner Ads > Sites > the site > "Move to partner". Give the new owner's partner id or e-mail and a written reason (10+ characters). The new owner must be an approved partner below `partner_site_limit`; a staff-made or Lummet-hosted site cannot be moved. Both partners get a notice and the history keeps `site.transferred` with the old and new owner. API: `POST /api/platform/ads/sites/:id/transfer {to_partner, reason}`.
- **Monday summary for owners** (`site_landings_weekly`, on by default): every Monday (UTC) the owner of an approved partner-added site gets one notice (and an e-mail when `notify_email_enabled` is on) with the last 7 days of snippet landings and promoter clicks. Sent only when there is something to report; never names a promoter.
- **Promotion cost statement** (staff, read only): Partner Ads > Sites > "Promotion cost of partner-added sites" (`/platform/ads/sites/owner-costs`, `/csv`, JSON under `/api/...`; 7, 30 or 90 days). It shows what promoters earned on each owner's site. It charges nobody and writes no money; use it to decide on a fee or to invoice off-platform.

## Phase 27
The optional site fee (`site_fee_percent`, off by default) and merging duplicate sites are in `docs/ADNET_PHASE27.md`. They add migration `0021`.
