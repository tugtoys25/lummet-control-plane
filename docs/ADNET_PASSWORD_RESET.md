# Partner Ads: forgot and reset password

| Page | What it does |
|---|---|
| `GET/POST /partner-ads/forgot-password` | Asks for the account email. Always answers "check your email". |
| `GET/POST /partner-ads/reset-password?token=...` | Shows the new-password form for a live link; saving it changes the password. |

## Rules
- **No account enumeration.** A known, an unknown, a malformed and a closed (`disabled`) address get the same page and the same status. Unknown addresses cost the same password-hash work as known ones.
- **Link.** 32 random bytes, base64url (43 characters). Only its SHA-256 hash is stored in `adnet_password_resets`. Valid for 60 minutes, usable once. Asking again deletes the partner's earlier links. Used links are claimed with a single conditional `UPDATE`, so two simultaneous requests cannot both succeed.
- **Email.** Queued in the control plane's `email_outbox` with the existing `password_reset` template, to the address on file only. It is a security email: it does not depend on `notify_email_enabled` or on the partner's notice preference. The link uses `PORTAL_BASE_URL`; when that is not set nothing is queued and the page still answers the same.
- **After a reset.** All sessions of the partner end (including the one on the device that reset), the sign-in lockout for the address is cleared, an audit row `partner.password_reset` is written, and an in-app notice (`partner.password_changed`) is added. The partner is *not* signed in automatically; they go to the sign-in page. Payment-detail two-factor and saved payment details are unchanged.
- **Pending, rejected and suspended partners can reset** (they can sign in). Closed (`disabled`) accounts cannot.
- **Limits** (`adnet_throttle`): 3 requests per address per hour, 10 per network address per hour; 20 reset attempts per network address per 15 minutes. Both forms carry the Turnstile security check, switched by its own staff setting `turnstile_reset` (Partner Ads > Overview, default on; stays off when the platform's Turnstile keys are missing). On the reset form it is checked before the link is looked at or used up, so a failed check leaves the link usable.
- **Audit actions:** `partner.password_reset_requested`, `partner.password_reset`.

## Deploy
1. Apply the migration: `node scripts/ads-pipeline.mjs migrate --env <staging|production>` (adds `adnet_password_resets`).
2. Make sure `PORTAL_BASE_URL`, `EMAIL_PROVIDER`, `RESEND_API_KEY` and `EMAIL_FROM` are set on the control plane; without them no reset email can be sent.
