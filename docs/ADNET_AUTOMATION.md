# Partner Ads: automated database and Worker deployment

Replaces the manual "Turn it on" steps of ADNET_PHASE1 to 4 (database, binding, migrations, `lummet-ads` deploy, its secret and cron).

## Switch it on (per GitHub environment: `staging`, `production`)
| Kind | Name | Needed |
|---|---|---|
| variable | `PARTNER_ADS` = `on` | yes. Anything else: the deploy behaves as before |
| secret | `ADS_CREDENTIAL_KEK` (production) / `STAGING_ADS_CREDENTIAL_KEK` (staging) | production: yes. `openssl rand -base64 32`; keep your own copy |
| secret | `STAGING_CREDENTIAL_KEK` | staging only, and only without a staging ads key: must equal the staging control plane's `CREDENTIAL_KEK` |
| secret | `..._PREVIOUS` | only while changing a key |
| variable | `ADS_ROUTES` | only for reserved redirect domains: `go.example.net/*` (route) or `go.example.net` (custom domain), comma separated |
| variable | `ADS_BASE_URL` | optional; default is the workers.dev address |

`CLOUDFLARE_API_TOKEN` needs D1 Edit and Workers Scripts Edit (plus Workers Routes Edit for `ADS_ROUTES`).

Databases: `lummet-ads-db` and `lummet-ads-db-staging`; Workers: `lummet-ads` and `lummet-ads-staging`. Found by name, created if missing.
An `ADS_DB` entry already committed in wrangler.jsonc is used as it is.

## The Partner Ads key
- The deploy puts `ADS_CREDENTIAL_KEK` on both `lummet-ads` and the control plane. It never writes the control plane's `CREDENTIAL_KEK`.
- The log prints a key id (fingerprint). `lummet-ads` does not receive the master key.
- It protects only the site keys in `ADS_DB`. The Key rotation page does not cover them: after changing this key, issue a new
  key for each site and revoke the old one. Keep `..._PREVIOUS` set until then.
- Moving an environment onto its own key makes site keys made under `CREDENTIAL_KEK` unreadable: issue new ones.
- Do not delete the Worker secret to go back: site keys made under the ads key would stop working.

## First run after manual setup
1. `gh workflow run partner-ads-db.yml -f environment=staging -f action=status`
2. `pending` or `applied`: nothing to do. `needs-baseline` (applied with `d1 execute`, no history): run `action=baseline`.
3. `partial` or `drift`: stop; the pipeline changes nothing until a person fixes it.
4. Push to main (or run the deploy workflow).

## Order in the deploy workflow
prepare, migrate (restore point first), deploy lummet-ads, set the key on both Workers, deploy control plane with ADS_DB bound, smoke check.

## Restore
`wrangler d1 time-travel restore <database> --bookmark=<value from the ads-d1-bookmark artifact>`

## Notes
- Once on, deploy through the workflow. A plain local `wrangler deploy` uses wrangler.jsonc, which has no ADS_DB, and unbinds it.
- To turn off, use `module_enabled` in Partner Ads > Overview. Removing `PARTNER_ADS` unbinds ADS_DB but leaves lummet-ads running.
- Staging ignores routes in lummet-ads/wrangler.jsonc; set `ADS_ROUTES` in the staging environment.
- New migration: add `migrations-ads/000N_*.sql` (additive only) and its SHA-256 to docs/ads-migrations-baseline.json.

## Still manual
- Staff settings: `ads_base_url`, `module_enabled`, countries to tiers, rates, budgets, agreements.
- Sites hosted outside Lummet (not linked to a Lummet site): set `ADS_BASE_URL`, `ADS_INTEGRATION_ID`, `ADS_SECRET` by hand.

## Managed sites get their key automatically
**What the key is.** The ads key is a site's password to lummet-ads. Every click and page-load the site reports is signed with it, which is how fake traffic is kept out. Each site has its own key; the secret half is stored encrypted and shown once.

**The short way (Partner Ads > Sites > the site > Connection).** The page shows a checklist (owner consent, approved, linked to a Lummet site, `ads_base_url` set, key made and applied, site reporting) and one button, **Connect automatically**. It links the site by address if exactly one Lummet site has that address, makes the key, and puts it on the site's running Worker (ADS_BASE_URL, ADS_INTEGRATION_ID, ADS_SECRET, through Cloudflare's secrets endpoint, in the account the site runs on, including a customer's own). No redeploy, nothing to copy.

**It also happens by itself:** adding a site whose address matches exactly one Lummet site links it; linking an approved site, or approving a linked one, makes and applies a key when there is none. A key is made automatically only when it can be applied at once (site approved, linked, deployed, `ads_base_url` set). If applying fails, the key made for that attempt is revoked again, so no key whose secret nobody saw is left behind, and the page says why.

**Link: add and remove.** Linked: **Remove link** takes the key off that Worker (the key itself stays and is reused if you link again); **Change link** moves it to another Lummet site. Not linked: **Link site** (or the one-tap suggestion when an address matches). Choosing "add" without a site is refused; it never unlinks by accident. A site hosted outside Lummet stays manual: **Make a new key (set by hand)** shows the secret once and the `wrangler` commands as the alternative.

The same happens when a key is revoked (the next active key replaces it, otherwise the three secrets are removed), when the ads site is disabled, and when the link changes (the site that was linked loses the key). Every deployment still carries
the same three settings, so the two paths agree.

The page says what happened. If the push could not be made (Cloudflare error, site not deployed yet, no link), the key is still saved
and the page shows the reason; **redeploy the site** to apply it, or for a site hosted outside Lummet set the three values by hand.
Each outcome is in the audit log (`key_applied_to_site` / `key_not_applied_to_site`).
