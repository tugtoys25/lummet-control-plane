# Partner Ads, phase 5: payouts

Needs `migrations-ads/0005_adnet_payouts.sql` (alters `adnet_earnings`; back up ADS_DB first) **before** the new code is deployed, because phase 4's reversal SQL now reads `payout_id`. Off by default and **nothing here sends money**: staff pay outside the platform (bank, mobile money, a provider dashboard) and record the transaction reference. Automated payout providers are a later, separate decision.

## What a partner can do (`/partner-ads/payments`, `/security`, `/statements`)
- Turn on **two-factor sign-in** (authenticator app, TOTP). A code works once.
- Add **payment details** for a staff-defined method. Details are encrypted (AES-GCM, the platform key, bound to the row), never edited (a change is add-new, remove-old), and listed only as a masked hint. New details wait `payout_details_delay_hours` (72) before use and the partner gets an in-app notice. Adding or removing details and requesting a payout need a 2FA code (or the password when `payout_require_mfa` is off and 2FA is not enabled). Attempts are throttled.
- **Request a payout**: covers the oldest available earnings, at most `payout_max_items`, never more than the ledger's available balance, never below the minimum (`payout_min_micro`, or the method's own). One open payout per partner (database-enforced). Cancel while still *requested*.
- **Statements** per UTC month (screen and CSV): opening, earned, reversals, adjustments, paid out, closing; the identity is checked.

## What staff can do (Partner Ads > Payouts)
| Action | Permission (area platform) |
|---|---|
| View queue, filters, report, export payouts | `adnet_payouts` read |
| Approve, reject, edit methods and payout settings | `adnet_payouts` update |
| See payment details (every view logged), start processing, mark paid, mark failed | `adnet_payments` read / update |
| Reconciliation, export ledger, adjustments | `adnet_finance` read / update |
| Reset a partner's 2FA (reason required) | `adnet_payments` update |

State machine: `requested -> approved -> processing -> paid`; `rejected` (from requested/approved), `failed` (from approved/processing) and partner `cancelled` give the money back. Every step is one guarded database batch (audit, notification, ledger rows, freeing earnings, status), so a second click or a race does nothing. A payout at or above `payout_dual_control_micro` must be marked paid by someone other than its approver (also enforced in SQL). A transaction reference can be used once per method. Approving or starting processing needs the partner to still be approved.

## Money model
Payout creation moves the amount `available -> in_payout` (ledger `payout_reserve`), tied to exact earnings (`adnet_earnings.payout_id`, plus add-only `adnet_payout_items`). Paid moves `in_payout -> paid` (`payout_paid`); reject/fail/cancel moves it back (`payout_release`) and frees the earnings. One ledger row per payout, step and bucket (unique index). An earning inside a payout cannot be reversed (reject the payout first). After payment, a mistake is corrected with an **adjustment** (credit or debit, reason required, up to $100,000): it may take Available below zero, and the partner earns it back before the next payout.

**Reconciliation** (Payouts page, `GET .../payouts/reconcile`) compares independent records: ledger pending vs pending earnings; ledger available vs unassigned approved earnings + adjustments; in_payout vs open payouts; paid vs paid payouts; each payout vs its items; paid payouts have reference, payer and date; no earning tied to a closed payout. Do not pay while it shows a mismatch.

## Settings (group `payouts`)
`payouts_go_live_ack` (off), `payouts_enabled` (off; cannot be turned on without the confirmation), `payout_min_micro` ($5), `payout_dual_control_micro` ($100), `payout_details_delay_hours` (72), `payout_require_mfa` (on), `payout_max_items` (5000). Money values are typed in dollars.

## Go live checklist
1. `wrangler d1 migrations apply ADS_DB --remote` (adds `0005_adnet_payouts.sql`), then deploy the control plane (and `lummet-ads`, unchanged this phase).
2. Counsel answers open decisions 1 to 5 (`docs/PLACEHOLDERS.md`); set your own minimum and dual-control amount.
3. Give finance and payment staff the permissions above (approvers and payers should be different people).
4. Add a payment method, tick `payouts_go_live_ack`, then `payouts_enabled`.
5. Run one small real payout end to end with a test partner, then check Reconciliation shows "all agree".

## Not in this phase (deliberate)
Automated provider payouts, email notices (in-app only; email is phase 6), background/large exports (CSV is capped at 20,000 rows and says so in the `x-export-truncated` header), backup codes for partner 2FA (staff reset instead), tax forms and withholding (counsel, decision 3).
