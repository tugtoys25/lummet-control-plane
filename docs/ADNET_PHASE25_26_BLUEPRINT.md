# Partner Ads phases 25 to 27 (v5, complete): outside sites, ownership proof, browser reporting, My sites, staff alerts, owner tools, site fee, site merge

STATUS: CODE COMPLETE. Every item the v4 blueprint listed as remaining or "not built" is now built. Applies on `main` (c1bd58a). This one patch contains phase 25, phase 26, the v4 owner tools and phase 27. Do NOT also apply the v2, v3 or v4 patch.

## 0. What was run, and what was not
- Run: `node scripts/ads-pipeline.mjs check` (21 migrations apply cleanly; baseline matches); `node --check` on every new and changed file; the new repository SQL once against an empty in-memory ADS database (syntax, a charge at an exactly-covering balance, a merge with summed landings).
- NOT run: any test file, including the new `test/adnet-site-fees-merge.test.js` (written, not executed) and a full `npm test`. Run them first (section 7).
- NOT checked: real D1, the snippet in a real browser, real e-mail delivery.

## 1. Core idea (unchanged from v4)
Two kinds of site live in Partner Ads.
1. Sites Lummet hosts (linked to a tenant) and sites with a manually set key: unchanged. They sign every report with a secret key. The automatic key push and the manual key flow are untouched.
2. Sites Lummet does NOT host, added by staff or by a partner who needs promotion. OWNERSHIP is proven by DNS TXT or CNAME at `_lummet-ads.<host>`, a text file, a meta tag, or the live snippet. REPORTING is one `<script>` line served by lummet-ads. The signing secret never leaves lummet-ads (hidden browser key). Browser-reported visits wait in the review queue by default (`outside_site_tracking` = review). Money is paid only on visits that pass the normal verification engine.

## 2. FINISHED (phases 25 and 26, from v4)
Migrations 0019 and 0020; the four proofs plus CNAME; snippet, `/v1/ping`, `POST /v1/b`; review-by-default for browser visits; staff proof card, approval gate with written-reason override, take over, transfer; auto-approve (off); daily re-check; weekly owner reminders; partner "My sites"; staff Alerts feed with per-permission notices and e-mail; Monday owner summary; read-only promotion cost statement. Details of each are in git history and `docs/ADNET_PHASE26.md`.

## 3. FINISHED in this version (phase 27, migration 0021)
| # | Piece | How it works | Files |
|---|---|---|---|
| 1 | Site fee for owners (off by default) | `site_fee_percent` (0 = off). Staff prepare a finished UTC month: one frozen row per site (percent of what OTHER partners earned on it, released or pending, not reversed). Each fee is taken with one click as ONE negative `adjustment` in the owner's available bucket (ref `sitefee:<id>`), only if the balance covers it (never below zero; money in a payout is not available). Otherwise it stays open. Staff can waive with a written reason. History rows and an owner notice. `adnet_finance` permission. | `migrations-ads/0021_*.sql`, `repositories/adnet-site-fees.js`, `adnet/site-fees.js`, `views/pages/adnet-staff-owner-fees.js`, `staff-ads-routes.js`, `config.js` |
| 2 | Merge two sites of one partner | Moves unused pages, banners and landing counts to the target; leaves visits, earnings, links, campaigns and the ledger where they are; switches the source off and marks it merged. One guarded batch. A merged site cannot be approved again or moved, and does not count toward `partner_site_limit`. Blocked by live campaigns, different owners, Lummet-hosted sites, a switched-off target. | same repository, `staff-ads-routes.js`, `views/pages/adnet-staff-ads.js`, `adnet-partner-sites.js` |
| 3 | Baseline | 0018 to 0021 added to `docs/ads-migrations-baseline.json`. From now on those four files cannot be edited (add a new file instead). | `docs/ads-migrations-baseline.json` |
| 4 | Tests and docs | 18 tests written (not run): month helpers, settings, CSV, prepare/freeze/repeat, finished-month rule, charge once, insufficient balance, payout money, waive, page/CSV/access, merge moves, refusals, used pages, site limit, UI, transfer after merge. Docs: `docs/ADNET_PHASE27.md`. | `test/adnet-site-fees-merge.test.js` |

## 4. Design decisions taken (change them in settings or tell me)
- Fee base: promoter earnings on the owner's site, excluding the owner's own earnings and reversed earnings. Percentage 1 to 100.
- Frozen at prepare time, so later reversals do not change a fee already prepared. A reversal after charging is NOT refunded automatically (an adjustment can do it).
- Charged only in full and only from available money. No automatic debt, no negative balance, no automatic charging: staff press the button per fee.
- A fee is a ledger `adjustment`, because the ledger's kind list is a CHECK constraint that migrations here cannot change. It is reconciled like any clawback.

## 5. KNOWN RISKS (check by hand)
- Real D1: the guarded batches (same pattern as payouts), including the new charge and merge batches. The merge uses `INSERT ... SELECT ... ON CONFLICT DO UPDATE`.
- The snippet has only run in a stubbed browser. Open one real page on a real site (phone and desktop).
- After a merge, the old host may still carry the old snippet: it stops counting for the merged site (the site is off). The owner is told to use the target's snippet.
- Fees are staff-triggered by design. If you want a monthly automatic run, that is a separate decision.

## 6. Core design rules kept
- Additive only: no existing table, setting default or route behaviour changed (the site-limit counts now skip merged sites, which only exist after this ships). New settings default to the old behaviour.
- Every money or ownership change is one guarded batch whose history row carries the same guard.
- The public Worker never decides; the control plane does.
- Staff actions that bypass a gate need a written reason, kept in the history.

## 7. Apply and verify
```bash
cd ~/localsaas/lummet/lummet-control-plane
git checkout main && git pull
git checkout -b feat/partner-phase25-27-outside-sites
git apply --check ~/storage/downloads/partner-phase25-27-outside-sites-v5-complete.patch && git apply --whitespace=nowarn ~/storage/downloads/partner-phase25-27-outside-sites-v5-complete.patch
node scripts/ads-pipeline.mjs check
TEST_FILTER=adnet,route-census,admin-shell,partner npm test
npm test
git checkout -- test-timings.md
```

## 8. REMAINING
1. Run the tests above and fix anything they find (the new test file was written but never executed).
2. Real-browser check of the snippet; real D1 check on staging of a transfer, a merge and a fee charge.
3. Optional later: an automatic monthly fee run; refunding a fee when earnings are reversed after charging.
