# Partner Ads phase 27: site fee (optional) and merging duplicate sites

Everything here is additive and **off by default**. One new migration, `0021_adnet_site_fees_merge.sql` (two nullable columns on `adnet_sites`, one new table, three indexes). Apply it before deploying the code (`node scripts/ads-pipeline.mjs migrate --env <staging|production>`).

## 1. Site fee for the owner of a partner-added site
Closes the open "charging site owners" item. Who pays, how much and what happens at zero balance are now settings and rules, not code changes.

| Rule | How it works |
|---|---|
| Off until you turn it on | `site_fee_percent` (Partner Ads > Settings), default `0`. While it is 0 nobody can be charged: the page says "Fees are off" and *Prepare* is refused. |
| What the fee is | `site_fee_percent` % of what **other** partners earned (released or pending, never reversed) on the owner's site in one finished UTC month. The owner's own earnings on their own site do not count. Lummet-hosted and staff-made sites never get a fee. |
| Frozen when prepared | Staff open Partner Ads > Sites > Promotion cost > **Site fees**, pick a finished month and press *Prepare*. One row per site and month (`adnet_site_fees`). Basis and percent are stored, so a later reversal or a later change of the percentage never changes a prepared fee. A repeat Prepare adds nothing. A month that is not over cannot be prepared. |
| Taking it | *Take from balance* on one fee. It becomes ONE negative `adjustment` row in the owner's **available** bucket (ref `sitefee:<id>`), which shows in their statement and is covered by reconciliation like any clawback. It happens only if the fee is open AND the available balance covers it, so a balance never goes below zero. Money already in a payout is not available and cannot be taken. A unique index makes a second ledger row for the same fee impossible. |
| Not enough balance | The fee stays **open**, nothing is written, staff see "Balance does not cover it yet" and can take it later. |
| Waiving | *Waive* with a written reason (10+ characters). The reason is kept on the fee and in the history. A charged fee cannot be waived and a waived fee cannot be charged. |
| History and notice | Each prepare, charge and waive writes `adnet_audit` (`site_fee.prepared`, `site_fee.charged`, `site_fee.waived`). The owner gets one `ledger.adjustment` notice when a fee is taken. |
| Who may | Viewing and CSV: `adnet_finance` read. Prepare, charge, waive: `adnet_finance` update (the same permission as manual balance adjustments). |

Routes (page / JSON under `/api/...`): `GET /platform/ads/sites/owner-fees[?period=YYYY-MM]`, `GET .../owner-fees/csv?period=`, `POST .../owner-fees/prepare {period}`, `POST .../owner-fees/:id/charge`, `POST .../owner-fees/:id/waive {reason}`.

## 2. Merge two sites of one partner
For duplicates such as `www.example.com` and `example.com`. Staff site page > **Merge into site** (`POST /platform/ads/sites/:id/merge {into: id or address, reason}`, `adnet_sites` update).

- Allowed only when both sites are partner-added, not hosted by Lummet, owned by the **same** partner (move one first if not), neither is already merged, the target is not switched off, and the source has no draft, pending, active or paused campaign.
- **Moved:** the pages that no campaign or link uses and whose path the target does not have; the banners; the landing counts (added to the target's per day and path).
- **Not moved, on purpose:** visits, earnings, links, campaigns and the ledger. No past number changes.
- The source is switched off and marked `merged_into`. Staff cannot approve it again, it cannot be moved to another partner, and it no longer counts toward `partner_site_limit`. The owner sees "Merged into another of your sites".
- One guarded batch: the history row (`site.merged`: source, target, reason) and every move carry the same guard as the final update, so a refused merge writes nothing. The owner is told and is asked to replace the snippet on the old host with the target's snippet.

## Not changed
No existing table, setting default, route, ledger kind or the automatic and manual key flows for Lummet-hosted and manual-key sites.
