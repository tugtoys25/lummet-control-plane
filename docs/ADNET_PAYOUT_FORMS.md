# Partner Ads: ready-made payment methods and clearer payout pages

No migration. Nothing here changes how a payout is requested, approved, paid, reconciled or exported. It changes how a method is *defined* and how the
partner *fills it in*.

## For staff
- **Payments methods page** (`/platform/ads/payouts/methods`): "Install the recommended set" adds seven widely used methods (international wire, SEPA, US ACH,
  mobile money Africa, PayPal, Wise, USDT). Anything whose code already exists is skipped, never overwritten.
- **Templates** (19): bank (international wire, SEPA, US ACH, UK, India, local), mobile money (Africa, Asia, PIX / Latin America), wallets (PayPal, Wise,
  Payoneer, Skrill/Neteller, other), crypto (USDT, USDC, Bitcoin, multi-coin) and cheque. One click installs as is; "Customise" lets you change the code,
  name, minimum, fee note and wording first.
- **Preview** shows the exact form a partner will see. The field list is still fixed once created (retire and add a new method to change it).
- **By hand**: the text form keeps its four columns (`key | Label | required | max`) and gains optional `| type | help | choices`. The API also accepts
  `fields` as a JSON array. A method may now have up to 16 fields (was 8).
- Existing methods are untouched and keep working; they are plain text fields.

## Field types
`text`, `textarea`, `email`, `phone` (needs country code), `select`, `country`, `currency`, `iban` (country length and check digits), `swift`, `aba`
(check digit), `sort_code`, `ifsc`, `account_number`, `crypto_address` (matched to the chosen network: Tron, Ethereum and other EVM networks, Solana,
Bitcoin, Litecoin, XRP, TON, Dogecoin). Answers are tidied before they are stored (IBAN without spaces and upper case, phone as +digits, and so on).
These are format checks: they catch typing mistakes, they do not prove an account exists or belongs to the partner.

## For partners
- Payments page: balances, a bar of pending / available / requested / paid, two-factor status, the payout request with a clear checklist of what is
  missing (each item links to where it is fixed), saved details as cards, methods as cards grouped by kind, and a filterable, sortable payouts table.
- The add-details form is grouped into sections, shows help under each field and the exact reason a field was refused, keeps what was typed, and asks for
  the confirmation (two-factor code, or password when two-factor is off and not required) in its own labelled box at the end.

## Two-factor
Same rules as before (`payout_require_mfa`; code or password before adding or removing details and before a payout; staff `2fa-reset` unchanged). Changed:
the Security page now has a **QR code** next to the typed key, says what two-factor protects, and the wording is "two-factor protection" (it never
applied to sign-in). The Payments page and the overview prompt a partner who has it off.

## Shared pieces
`worker/views/pages/adnet-ui-kit.js`: cards, chips, empty states, `dataTable` (filter box and sortable headings; one nonce script, complete without it),
typed form controls and the earnings bar. The overview gains a "Pending, available and paid" bar.

Tests: `test/adnet-payout-forms.test.js` (14).

## Install and uninstall at any time
A method is in one of three states:

| State | Offered to new partners | Partners who already use it | How |
|---|---|---|---|
| Installed | yes | yes | Install / Install again |
| Uninstalled | no | **keep it**: see it, add replacement details, request and receive payouts | Uninstall |
| Retired ("Stop completely") | no | no: their details cannot be used until it is installed again | Stop completely |

"Already use it" means the partner has an active payment-details record on the method. Uninstalling never touches stored details, open payouts or history. Installing a template that was uninstalled or retired restores the same method (same id and code) instead of creating a copy. The staff list shows how many partners use each method. Endpoints: `POST /platform/ads/payouts/methods/:id/install|uninstall` (permission `adnet_payouts` update, audited as `payout_method.availability`).

