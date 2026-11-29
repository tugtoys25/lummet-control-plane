# Partner Ads, Phase 1: foundation

Implements Phase 1 of the Pre-Implementation Blueprint (27 Nov 2026). Everything ships **off**. Nothing here pays, tracks or redirects anything yet.

## What is in this round
- `ADS_DB`: a separate D1 database (`migrations-ads/0001_adnet_foundation.sql`), tables prefixed `adnet_`.
- Settings stored in the database, edited by staff: `module_enabled` (off), `registration_open` (off), `session_days` (14).
- Permanent history (`adnet_audit`): database triggers refuse every UPDATE and DELETE. It records who, what, old value, new value, reason, time.
- Partner sign-up (name, business, email, password, country, 1 to 5 channels, how they will promote), sign-in, sign-out, status page, in-dashboard notifications.
- Staff: **Partner Ads** sidebar group (Overview and settings, Partners list with search, status filter and paging, partner detail with decision form, History). Decisions: approve, reject, suspend, reactivate, disable (permanent). Reason required to reject, suspend or disable; the reason is shown to the partner.
- JSON API for staff under `/api/platform/ads/` (status, settings, partners, partners/:id, partners/:id/decision, audit).

## Where it differs from the blueprint
- The partner portal is at **`/partner-ads`**, not `/partners`: `/partners` is already the public site's partner-logos page.
- No password change, profile edit or email notices yet (the blueprint puts Account and notifications in later phases). Notices appear in the partner dashboard only.
- No consent or terms text: decision 5 (who approves partner terms and privacy notice) is still open. Sign-up asks only for a confirmation that the information is accurate.
- Turnstile is not on the sign-up form yet. Sign-up and sign-in are throttled (5 sign-ups per hour and 20 sign-ins per 15 minutes per network address; 8 sign-ins per 15 minutes per email).

## Turn it on (three steps)
1. `wrangler d1 create lummet-ads-db`, then add the `ADS_DB` entry shown in `wrangler.example.jsonc` to `wrangler.jsonc`.
2. `wrangler d1 migrations apply ADS_DB --remote`
3. Deploy. In **Partner Ads > Overview** set `module_enabled` to `on`, then `registration_open` to `on` when you want applications.

## Permissions (area `platform`)
`adnet_partners` read / update, `adnet_settings` read / update, `adnet_audit` read. Super admins pass all checks. Grant the others through the existing staff permission API (`setPermission` in `worker/rbac.js`); the nav group shows for anyone with read on `adnet_partners` or `adnet_audit`.

## Security notes
- Partner sessions: own cookie `lummet_partner_session` (HttpOnly, Secure, SameSite=Lax), only a SHA-256 of the token stored. Separate from staff and customer sessions; a partner cookie opens nothing else.
- Passwords use the existing PBKDF2 module (`worker/password-hash.js`). Unknown email and wrong password give the same answer and cost; a repeat sign-up for an existing email gives the same answer as a new one.
- The password hash never reaches a page or API answer. All partner text is escaped on output. Channel addresses must be https with no credentials.
- Suspending or disabling a partner deletes their sessions at once.
- A status change, its history row and its notice are written in one batch, each guarded by "partner is still in the status I read", so two staff acting together log once.

## Files
New: `migrations-ads/0001_adnet_foundation.sql`, `worker/adnet/{config,validate,partner-service,partner-routes,staff-routes}.js`, `worker/repositories/adnet.js`, `worker/views/pages/{adnet-partner,adnet-staff}.js`, `test/adnet-foundation.test.js`, `test/support/ads-db.js`.
Changed: `worker/index.js` (imports, one partner block, two staff blocks), `worker/views/layout.js` (nav group), `test/admin-shell.test.js` (three hrefs), `wrangler.example.jsonc` (comment), `CHANGELOG.md`.
