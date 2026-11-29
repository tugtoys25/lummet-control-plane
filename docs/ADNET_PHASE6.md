# Partner Ads, phase 6: reach and operations

Needs `migrations-ads/0006_adnet_reach.sql` (the deploy workflow applies it first). New features ship off.

## What is new
- **Brokerage line**: the same tracking integration as the casino line (`src/ads/` in the brokerage repository).
- **Email notices**: `notify_email_enabled` (Overview, off). Partners can opt out on their dashboard. Turning it on sends no backlog.
  New notices: daily earnings update, payout threshold reached (only while payouts are on). `notify_staff_emails` get one message a
  day while visits wait for review. Mail leaves through the existing outbox (needs the platform's email provider).
- **Excel**: every Partner Ads CSV download also comes as .xlsx.
- **Period reports**: Reports > Download: daily, weekly (Monday), monthly, yearly; split by partner, campaign, website, page or country. 20,000 rows at most.
- **Load test** and **restore drill** (below).

## Not included
- **Conversion reporting** (`/v1/conversions` and its reports) is not built in any phase yet; reports show visits and earnings only.
- Background (queued) exports, and daily total tables for very large volumes.

## Guides
**Sites and integrations**: Partner Ads > Sites: pick the Lummet site, record owner consent, Approve, add pages and banners, set
`ads_base_url`, Make a new key, redeploy the site. Both lines need a template release that contains the integration. A site shows
as active once its first heartbeat arrives (hourly, on traffic).

**Brokerage rollout**: merge the brokerage patch, publish a new `bk-` release with its release workflow, upgrade one test site,
then do the steps above. The signed-in areas (`/dashboard`, `/account`, `/api`) never get the script.

**Partners**: they apply at `/partner-ads/register`; approve, suspend or disable under Partners.

**Campaigns**: partner creates it, staff add a budget (Ad money > Finance) and approve it; the partner makes tracking links.

**Rates**: put countries in tiers, add rates (Rates). The rate is locked at click time.

**Verification**: Rules sets hard rejects, engagement and risk; Review decides queued visits; Reports shows rejection reasons.

**Payouts**: see ADNET_PHASE5.md. Reconciliation must show "all agree" before paying.

## Load test
`node scripts/ads-load-test.mjs --visits 2000 --concurrency 25 --report docs/ADNET_LOAD_RESULTS.md`
Local code and SQLite only. Before real volume, repeat a measured test against staging D1 and set an archive threshold from it.

## Restore drill
Self-test: `node scripts/ads-restore-drill.mjs`. Against a real database (read only; the export is deleted):
`gh workflow run ads-restore-drill.yml -f environment=staging`. Record the report here or with your operations records.
To actually restore: D1 Time Travel (docs/ADNET_AUTOMATION.md).
