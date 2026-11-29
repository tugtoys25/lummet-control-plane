# Partner Ads, Phase 4: money

Builds on Phases 1 to 3. Off by default. **Nothing here pays anyone**: there are no payment profiles, payout requests or payments yet (Phase 5). Earnings accrue as pending, release to available after a hold, and can be reversed. Money is whole micro-dollars (millionths): $0.01 = 10,000, $0.002 = 2,000, $5 = 5,000,000; staff type dollars with up to 6 decimals and the text is converted exactly (no floating point anywhere).

## Rates
- **Tiers** `tier1`, `tier2`, `tier3` exist; **countries are in no tier until staff assign them** (open decision 4). A country in no tier and with no country rate earns $0, as does an unknown country (`XX`, `T1`).
- **Rate rules** (Partner Ads > Rates) have a scope (global, agreement version, campaign), a target (country, tier, flat for campaigns), an amount and an effective period. **Rules are never edited**: retire and add (a database trigger refuses edits and deletes). A rule id is its own version.
- **Order, first match wins:** campaign override (country, tier, flat) > the partner's accepted agreement (country, then tier; the agreement's own country-to-tier assignments first) > global country rate > global tier rate. A deliberate zero rule wins and earns $0 (`zero_rate_rule`).
- **Locked at click time.** The amount and rule id are stored on the visit, so later edits never change history. A rejected visit stores $0.
- **Permission to be paid is separate from price:** geography, blocked networks and every verification rule are checked first; a higher rate never lifts a block.

## Agreements
- The **standard agreement** is shown to every partner (one only). A **custom agreement** is for one partner and can carry its own rates and country tiers. Versions are drafts until published, then frozen (trigger); publishing a new version retires the old; partners accept one fixed version, once, with an audit row.
- `require_agreement` (off by default): with it on, a click counts and an earning is paid only if the partner accepted the current standard version. If none is published, nothing counts. Turn it on after counsel approves the text (open decision 5). You write the terms; this software supplies none.

## Earnings, holds, ledger
- A visit that ends `qualified` (automatically, or approved by staff in the review queue) gets **one earning decision**, enforced by a primary key. Outcomes: `pending` (held, budget reserved), or `none` with a reason (`partner_not_approved`, `agreement_not_accepted`, `attributed_to_other_partner`, `zero_rate_rule`, `country_not_in_a_tier`, `no_rate_for_tier`, `unknown_country`, `limit_<scope>_<period>`).
- After `hold_hours` (default 72, open decision 2) the money moves from **pending** to **available**, unless the partner is not approved at that time (then it stays held). A staff **reversal** takes the money from whichever bucket it is in, releases the budget and marks the visit `reversed`. Disabling a partner reverses what is still pending and leaves what was already available for finance to decide.
- **Attribution** between partners (the same network on the same site inside `attribution_window_hours`): `first` pays the first partner; `last` pays the later one and reverses the earlier one while it is still pending (an already-released earning is not clawed back). The network hash changes at midnight UTC, so this works within one UTC day.
- The **ledger** is add-only (triggers) with buckets pending / available / in_payout / paid. A move between buckets is two rows that cancel; a correction is a new row. A unique index allows one earn, one release and one reversal row per visit and bucket. **Balances are sums of the ledger.**

## Budgets and limits (Partner Ads > Finance)
Scopes: campaign, partner, site, global. Periods: total, day, week (Monday start), month, all UTC. A cap is money, visits or both; `*` means each partner or site separately. The check and the reservation happen in the same database batch as the earning: counters are created, the earning row is inserted only if every applicable cap still has room, and only that batch writes the ledger row and raises the counters. Pending earnings reserve; reversal gives the room back. A visit that would pass a cap earns $0 with the reason, a smaller later visit that fits is still paid, and an exhausted **campaign total** budget pauses the campaign (a partner cannot resume that pause). `require_campaign_budget` (on by default) blocks approving or resuming a campaign without an active budget.

## Pages
Staff: **Rates**, **Agreements**, **Finance** (balances per partner, ledger, budgets, reverse a visit, release due holds, money settings). Partner: **Earnings** (pending, available, by campaign, rates, plain-worded reasons) and **Terms** (read and accept); campaign pages show rates and money earned. Partners never see detection rules.

## Permissions (area `platform`)
New: `adnet_rates`, `adnet_agreements`, `adnet_finance` (each read / update). Money settings need `adnet_finance update`. Payout approval and payment marking get their own permissions in Phase 5.

## Turn it on
1. Back up `ADS_DB`, then `wrangler d1 migrations apply ADS_DB --remote` (adds `0004_adnet_money.sql`; it alters `adnet_visits`).
2. Redeploy the control plane and `lummet-ads` (its cron now also decides earnings and releases holds).
3. Staff: assign countries to tiers, add rates, add a budget to each campaign, publish agreements when approved.

## Not in this round
Payment profiles, payout requests and payments (Phase 5); statements and money reports with export; notifications about earnings (Phase 6); archiving or retention; daily totals for reports; per-agreement budgets; conversions (`/v1/conversions`).

## Files
New: `migrations-ads/0004_adnet_money.sql`, `worker/adnet/{money,time,rates,earnings,staff-money-routes,partner-money-routes}.js`, `worker/repositories/adnet-money.js`, `worker/views/pages/{adnet-staff-money,adnet-partner-money}.js`, `test/adnet-money.test.js`.
Changed: `worker/adnet/{config,ads-service,verification,staff-routes,staff-ads-routes,staff-verify-routes,partner-routes,partner-campaign-routes,rates}.js`, `worker/repositories/adnet-ads.js`, `worker/views/pages/{adnet-staff-ads,adnet-partner-campaigns}.js`, `worker/views/layout.js` (three Partner Ads groups), `worker/index.js`, `lummet-ads/worker.js`, `test/support/{ads-db,ads-chain}.js` (D1-like atomic batches), `test/admin-shell.test.js`, `docs/PLACEHOLDERS.md`.
