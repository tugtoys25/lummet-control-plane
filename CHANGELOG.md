# Changelog

## 2.15.0 — Geo-aware public site (control plane)
- Staff can now decide **which visitor countries see what**. Every rule has the same two boxes: **Only show in these countries** (blank = everyone) and **Never show in these countries** (always wins; with the first box blank it means "everyone except"). Type codes in bulk (`DE, AT, CH`, spaces or new lines) or groups: `@EU @EEA @NORDIC @GCC @DACH @BENELUX`. Groups are saved as explicit codes; `XX` means "country unknown".
- Where the rules apply: **pages** (restricted visitors get the 404 page and the page leaves their sitemap and every link to it), **banners** (whole banner, and **per slide** in the slider editor), **homepage sections** (the links that point to a hidden section's anchor are hidden with it), **navigation links** (header and footer), and, in **Homepage settings**, the **hero** and the **bar above the header**.
- **Geo overrides** (new, in the Lummet Site menu): a copy of the header links, the bar above the header, the hero or the footer that visitors from chosen countries see **instead of** the default. Header and footer overrides have a links editor in exactly the Navigation links format (placement, label, link, show when, status, order) plus optional country boxes per link, and a **Copy current links** button that fills every part without links with today's published links. A part that has links in the override replaces the default links of that part; a blank text field keeps the default text. The first published override (lowest order) that matches the visitor wins, and a matching override also beats a restriction on the default hero or bar. The target of an override is locked after it is created.
- **Check a country**: one page that lists every element with a rule and what a visitor from one country gets (shown, hidden or replaced by an override).
- Caching: when no rule exists nothing changes (same cache keys and headers as before). With rules, pages are cached once per country that some rule mentions plus one copy for all other countries, and sent with `cache-control: private, max-age=30` (the edge copy kept by the Worker is unaffected; only browsers and shared caches in front of it are told not to share the page). The cache key also carries a short fingerprint of the rules, so a copy rendered under older rules is never served after a rule changed, and saving a rule, a page, a banner slide, a link or the Homepage settings refreshes the rules at once in the Worker that handled the save. Other Workers pick a change up within about 30 seconds. Rules are read in one query. If they cannot be read at all, the page is rendered without them and is not stored anywhere.
- The **sign-in pages and the customer dashboard** (`worker/site-chrome.js`) now get the header, footer and links meant for the visitor's country, the same as the public pages; if a response said `public` it is made `private` when rules exist. The aftermarket portal and host pass the visitor's country to the site load too.
- **Homepage banner fallback**: if the first live homepage banner is hidden for a visitor's country (or every one of its slides is), the next live banner takes its place (up to four are tried). Without rules the first banner shows, as before.
- **Homepage settings**: the four hero and bar rule boxes now have a label, a placeholder, a hint, the list of groups, a plain-words summary of the saved rule ("Saved rule today: Only DE, AT (not CH)") and links to Check a country and Geo overrides. The hints of the bar text and link fields in the Homepage copy list are shown now too.
- Migration `0121_geo_aware_site.sql` (new nullable `geo_allow` / `geo_deny` columns on navigation links, homepage sections, pages and advertisements; new tables `lummet_geo_overrides` and `lummet_geo_override_links`). Additive: apply it before deploying (back up first). Until it is applied the site behaves exactly as before.
- **Geo overrides editor fix**: a hero override could never be created (its fields were only shown after saving, yet saving required one); the new form now carries the fields of every target and shows the ones for the chosen target. A refused save shows what was typed instead of an empty form. The links editor of header and footer overrides is made of cards (one column on a phone, up to five on a wide screen, every field labelled) instead of a seven-column table.
- Tests: `test/geo-rules.test.js`, `test/geo-site.test.js`, `test/geo-cms.test.js`, `test/geo-gaps.test.js`, `test/geo-override-editor.test.js`. See `docs/GEO_AWARE_SITE.md`.

## 2.14.4 — Partner Ads payments: install and uninstall methods at any time
- Staff: every payment method (ready-made or your own) can be **uninstalled** and **installed again** at any time, from the Installed methods list and from the template gallery, which now shows each template as not installed, installed or uninstalled.
- **Uninstall keeps current users.** An uninstalled method is no longer offered to partners who do not use it yet, but partners with active payment details on it keep seeing it, can add replacement details for it and can request and be paid payouts through it. The list shows how many partners still use each method.
- Installing a template again (one click, or the recommended set) brings the earlier method back, with its wording and fields, instead of failing on its code. "Stop completely" (the old Retire) is kept: it blocks the method for everyone, and Install again brings it back.
- Both actions are audited (`payout_method.availability`) and need the same permission as editing methods (`adnet_payouts` update).
- Migration `0014_adnet_method_install.sql` (adds `adnet_payout_methods.accepting_new`, default 1: nothing changes for existing methods). Apply it before deploying: `node scripts/ads-pipeline.mjs migrate --env <staging|production>`.

## 2.14.3 — Partner Ads: forgot password and reset password
- Partners: **Forgot your password?** on the sign-in page. Enter the account email and a reset link is emailed. The page answers the same for known, unknown and closed accounts, so it cannot be used to find out who has an account.
- The link works once and expires after one hour; a new request replaces the earlier link. Only the SHA-256 hash of the link's token is stored. It is built from `PORTAL_BASE_URL` (never from the request Host) and the reset page is never cached and sends no Referer.
- Choosing a new password signs the partner out on every device, clears the sign-in lockout for that address, writes an audit row and leaves an in-app notice. Payment-detail two-factor is not touched.
- Limits: 3 requests per address and 10 per network address per hour; 20 reset attempts per network address per 15 minutes. Both forms carry the Turnstile security check, with its own staff switch `turnstile_reset` (Partner Ads > Overview, default on, off automatically without Turnstile keys).
- Migration `0013_adnet_password_reset.sql` (new table `adnet_password_resets`). Apply it before deploying: `node scripts/ads-pipeline.mjs migrate --env <staging|production>`. See `docs/ADNET_PASSWORD_RESET.md`.

## 2.14.2 — Partner Ads payouts: ready-made payment methods, typed forms, clearer two-factor
- Staff: 19 ready-made payment methods (bank wire, SEPA, US ACH, UK, India, mobile money, PIX, PayPal, Wise, Payoneer, Skrill, USDT, USDC, Bitcoin, multi-coin, cheque), one-click install, "Install the recommended set", customise, and a preview of the partner form. Methods may have up to 16 fields; the text format and the API accept optional type, help and choices. No migration.
- Partners: grouped payment-details forms with typed, checked fields (IBAN check digits, routing number, sort code, IFSC, SWIFT, phone with country code, crypto address matched to its network) and a specific message per field.
- Two-factor: QR code on the setup page, clearer wording and prompts on Payments and the overview. Rules unchanged.
- Payments and overview: balance cards, pending / available / requested / paid bar, empty states, filterable and sortable tables. Existing methods, payouts and tests are unchanged. See `docs/ADNET_PAYOUT_FORMS.md`.

## 2.14.1 — Partner Ads sites: link add/remove, Connect, key explained
- Sites: explicit **Add / Remove link** (re-linking after a removal works; "add" with no choice is refused instead of silently unlinking). A site typed in by address is linked automatically when exactly one Lummet site has that address.
- **Connect automatically**: one button links by address if needed, makes the key and applies it to the site's Worker. Linking an approved site, or approving a linked one, does the same by itself. A key that cannot be applied is revoked again, so none is left unseen.
- Connection checklist on the site page, a plain explanation of what the key is for, copyable wrapping key page, manual steps kept as the alternative. No migration; the API keeps its old behaviour for callers that send no `intent`.

## 2.14.0 — Partner Ads phase 6
- Email notices (off by default), earnings and payout-threshold notices, Excel downloads, period reports, load test, restore drill. Migration `migrations-ads/0006`.

## 2.13.0 - Partner Ads, phase 5 (payouts)

Needs `migrations-ads/0005_adnet_payouts.sql` (alters `adnet_earnings`; back up first) applied **before** the redeploy. Off by default. **Nothing sends money**: staff record payments made elsewhere.

- Payment methods, encrypted payment profiles (waiting period), partner two-factor, payout requests tied to exact earnings, approve / processing / paid / reject / fail, dual control for large payouts, adjustments, reconciliation, statements, report, CSV exports. Details: `docs/ADNET_PHASE5.md`.
- An earning inside a payout can no longer be reversed.

## 2.12.0 - Partner Ads, phase 4 (money)

Needs `migrations-ads/0004_*.sql` (alters `adnet_visits`; back up first), a redeploy of the control plane and `lummet-ads`. Off by default. **No payments yet.**

- Rates (campaign, agreement, country, tier; never edited, locked at click time), agreements (versioned, frozen once published, accepted per partner), earnings with holds, an add-only ledger, budgets and limits reserved atomically with each earning, first- or last-click attribution, reversals.
- Staff Rates, Agreements and Finance pages; partner Earnings and Terms pages. New permissions in area `platform`: `adnet_rates`, `adnet_agreements`, `adnet_finance`. Partner Ads navigation is now three groups.
- Tests: `test/adnet-money.test.js` (28, including simultaneous-request tests). See `docs/ADNET_PHASE4.md`. `docs/PLACEHOLDERS.md` now lists Partner Ads decisions 1 to 6 as `[OPEN]`.

## 2.11.0 - Partner Ads, phase 3 (verification)

Needs `migrations-ads/0003_*.sql` (alters `adnet_visits`; back up first), a redeploy of the control plane, `lummet-ads` (add its cron trigger) and the casino-line template. Off by default. No money.

- Verification engine: arrival, hard rejects (replay, Tor, prefetch, automation, verified bot, bot score, blocked network, unknown country, device, blocked source, repeat), engagement rules, risk flags and a staff review queue. Visits end as qualified, in review, rejected or abandoned.
- Geography filters (global, site, campaign), blocked networks, traffic reports for staff and partners.
- New permissions in area `platform`: `adnet_review`, `adnet_rules`, `adnet_reports`. Tests: `test/adnet-verification.test.js` (25). See `docs/ADNET_PHASE3.md`.

## 2.10.0 - Partner Ads, phase 2 (links and one site)

Needs `migrations-ads/0002_*.sql` on `ADS_DB` and, to track clicks, the new `lummet-ads` Worker. Off by default.

- Sites (owner consent, approval, pages, banners, keys), reserved redirect domains and campaigns, for staff; campaigns, links and banner embed code for partners.
- `lummet-ads` Worker: signed site protocol (clicks, page loads, heartbeat) and reserved-domain redirects. Forged, tampered, stale, replayed and cross-site calls are refused.
- New permissions in area `platform`: `adnet_sites`, `adnet_domains`, `adnet_campaigns`. Tests: `test/adnet-links.test.js`, `test/adnet-interop.test.js`. See `docs/ADNET_PHASE2.md`.

## 2.9.0 - Partner Ads, phase 1 (foundation)

Off by default; needs the new `ADS_DB` database (migrations in `migrations-ads/`, not `migrations/`). `LUMMET_DB` is unchanged.

- Partner sign-up, sign-in and status page at `/partner-ads` (not `/partners`, which is the public partner-logos page). Staff **Partner Ads** group: overview and settings, partner list and detail, approve / reject / suspend / reactivate / disable, permanent history. JSON API under `/api/platform/ads/`.
- New permissions in area `platform`: `adnet_partners`, `adnet_settings`, `adnet_audit`.
- Tests: `test/adnet-foundation.test.js` (27). See `docs/ADNET_PHASE1.md`.

## 2.8.4 - Turnstile on custom forms

No migration; no new setting.

- `PUBLIC_FORMS_TURNSTILE_REQUIRED` now also covers the custom forms made in the dashboard (`/forms/:key`), not only `/contact`, `/demo` and `/contact-sales`. When it is `on` (with both Turnstile keys), a custom form shows the widget, the CSP allows `https://challenges.cloudflare.com` on that page, and a missing, wrong or unverifiable token is refused before anything is stored. Off by default, as before.
- Tests: 1 more in `test/forms.test.js`.

## 2.8.3 - Enterprise footer

Presentation only; no migration. Pattern taken from Stripe, Amazon, Cloudflare and Apple: brand block plus link columns, one hairline, a slim legal row.

- **Layout:** brand block (logo, footer text, contact email) on the left, then the Platform and Company link columns. A column with more than six links (Platform) is laid out in two columns on tablet and desktop.
- **Legal links** (the `footer_legal` nav group, still edited under Nav links) now sit inline in the bottom bar next to the copyright line, instead of a third column.
- **Bottom bar:** copyright, legal links, Cookie settings (when enabled) and a *Back to top* link (`<body id="top">`; label from the `footer_back_to_top` UI string, default "Back to top").
- **Type and colour:** column headings in white 14 px semibold (were small, dim uppercase); links 14 px at 72% white, underline on hover; hairline rules at 14% white. Same dark footer colour.
- `ASSET_VERSION` is `ui13`. New test file `test/enterprise-footer.test.js`.

## 2.8.2 - Background colour for homepage sections, pages and settings

One additive migration (`0098_page_header_background.sql`, adds `lummet_pages.header_background`, default `default`); no existing row changes appearance.

- **Homepage sections form:** Background colour is now Default / Soft grey / Blue band / Dark band. Blue band is pre-selected for new sections; existing sections keep their value. Blue and Dark bands now actually render (white headings and text, light buttons on blue). Cards inside a band keep their own surface.
- **Pages form:** new Header band colour (same four choices, Blue band pre-selected for new pages). `Default` follows the site setting.
- **Site settings:** two new selects under Branding. *Default section background* (applies to homepage sections left on Default; unset = white) and *Page header band* (inner pages: brands, updates, insights, partners, pricing, forms, and CMS pages left on Default; unset = soft grey, the current look).
- Values outside the four choices are treated as Default, so a bad edit cannot inject a class name. `worker/public-site/backgrounds.js` holds the rule.
- `ASSET_VERSION` is `ui12`. New test file `test/section-backgrounds.test.js`.

## 2.8.1 - Media library: add by link, copy and share, several files, video and documents

One additive migration (0097); no new bindings.

- **Add by link** (Media library page, `POST /api/platform/saas/media/from-url`), like the tenant's "Add image from external URL": an image that stays at its own https address is kept in the library without uploading it. Works without the `PLATFORM_MEDIA` bucket. Address must be https, no credentials or spaces, 500 characters at most; the type comes from the file name's extension; width and height are optional. The same address is stored once. Deleting a link never touches R2.
- A library link used as an icon is checked like a stored file: its type, and its size when width and height were given. A link used by a branding value cannot be deleted.
- **Copy link** and **Share** buttons on every image card (Share opens the phone's share sheet, and falls back to copying where there is none). Stored files copy as a full address on this site; links copy as they are.
- Migration 0097: `platform_media.external_url` (+ unique index). A link row's `r2_key` is the placeholder `ext:<id>`, which is never a valid object key.
- **Several files at once**: the upload form and the picker take many files. The browser sends them one request at a time (the Worker never holds more than one file); each is checked on its own, a bad one is named and the rest still go up. The API also accepts up to 10 `file` parts in one request and answers `{results:[...]}`; one file still answers `{media}`.
- **Video and documents** besides images: MP4/M4V, MOV, WebM, OGG/OGV; PDF, TXT, DOC, DOCX. Like images, the type comes from the bytes and the name has to agree (`not_a_valid_file` otherwise). Limits by kind: image 5 MB, document 10 MB, video 25 MB (a Worker reads the file into memory, so it is below the tenant's 100 MB). Video is served with byte ranges (iPhone/Safari), Word files download instead of opening, text is served as `text/plain; charset=utf-8`. Library page: Type filter (Images / Video / Documents), video player and document tiles on the cards; `?kind=` on the list API. Icon fields still accept images only.
- Tests: 8 more in `test/portal-branding.test.js` (29).

## 2.8.0 - Portal branding and the control plane's own media library

Additive; one migration (0096), one optional R2 binding.

- **Branding** section in Platform settings (`/platform/saas/settings#branding`): portal name, short name, logo, social share image, favicons (SVG, ICO, 96 px), Apple home-screen icon (180), app icons (192, 512), display mode, theme and background colours. Mirrors the tenant's "Favicons & App Icons" settings. Saved together, all or nothing, with an audited reason.
- **Typed and sized**: an own-library icon must be the right type and exactly the right size (a 96 px favicon must be a 96 by 96 PNG). https addresses are accepted as in the tenant (type and size cannot be checked for those).
- **Media library** (`/platform/saas/media`, nav: Platform > Media library) with a **picker** (Choose... next to each image field, with search, folder filter, paging and upload in the modal). Files live in R2 (`PLATFORM_MEDIA`), records in D1 (`platform_media`). Separate from every tenant's library. Stricter than the tenant: content type is read from the bytes, the extension must agree, truncated PNG/ICO files are refused, SVG with script, event handlers, foreignObject, external links or CSS imports is refused, identical files are stored once, 5 MB cap. A file a branding value uses cannot be deleted (409 `media_in_use`).
- **Where it shows**: name and logo in the staff console (sidebar, page title); favicons, app icons, manifest and theme colour on every page the Worker renders (staff console, sign-in pages, customer dashboard, public site). Nothing set = exactly the old look. New public routes: `/brand-media/<key>` (immutable cache, `nosniff`, SVG served under a sandbox CSP), `/favicon.ico` (redirects to the ICO/PNG/SVG when set, else unchanged), `/site.webmanifest` (404 until an app icon is set).
- CSP: `manifest-src 'none'` is now `'self'` so the manifest can load.
- Config: new optional R2 binding `PLATFORM_MEDIA` (`wrangler r2 bucket create lummet-platform-media`). Without it uploads answer 503 `media_storage_not_configured` and the page says so; everything else works. `scripts/ensure-staging-resources.mjs` creates the staging bucket.
- API (super admin, audited): `GET/PUT /api/platform/saas/branding`, `GET/POST /api/platform/saas/media`, `PATCH/DELETE /api/platform/saas/media/:id`.
- Tests: `test/portal-branding.test.js` (21). `test/admin-shell.test.js` expects the new nav link.
- Not changed: tenant sites, per-organization white label (`organization_branding`).

## 2.7.4 - Solid blue bands (the "call to act" colour)

Visual plus two small features; no migrations.

- **Closing call to action**: on every public page that does not already end with a CTA band, the footer CTA is now a solid blue band above the dark footer (was a dark outlined box). Pages with their own CTA band, contact card or form still hide it.
- **Announcement bar** on the public site: a solid blue strip above the header. New content settings `announce_text`, `announce_link_text` and `announce_url` (Content > Site settings); blank text hides it, links go through the same URL safety check as other settings.
- **Customer Overview**: one blue banner at most with the next step: choose a plan (no plan), create your first site (plan, no site) or choose a plan (trial running). Replaces the plain "Get started" card.
- **Pricing**: the featured plan gets a full-width blue header strip instead of a floating tag.
- **Under the hero**: when a stats section directly follows the hero it renders as a solid blue strip with white figures.
- Token `--band` (`#1a56db`; dark mode `#1d4ed8` so white text keeps contrast) is the fill for every blue band, including the existing CTA band, which had used the lighter dark-mode accent. Stale purple wording in the staff accent-colour hints and the 2FA notice fallback is corrected.
- `ASSET_VERSION` is `ui11`. New test file `test/blue-bands.test.js`.
- Tenant sites (`lummet-tenant`, separate patch): the default `promo` announcement tone is solid blue with white text instead of the amber gradient.

## 2.7.3 - Cleanup of the 2.7.2 restyle (no visual change intended)

- The "enterprise layer" appended to `components.css` and `pages.css` in 2.7.2 is folded into the original rules, so each selector is defined once. Dead decorative rules are deleted: hero radial halos and grid wash, panel glow, hero-card gradient border, page-hero wash, footer glow, CTA grid overlay, brand-strip gradient bar, hub halo and the unused `hg-flow` / `hg-pulse` keyframes.
- Markup: removed the empty `hero-bg` and `panel-glow` elements and the hero graph's hub-halo circle; the headline accent span is now `hero-accent` (was `grad`).
- Tokens: removed `--grad`, `--grad-text`, `--accent-glow` and `--accent-3` (public site, dashboards, sign-in pages, cookie banner). `--accent-2` stays: it is the optional secondary accent an admin can set.
- Deleted the unused Bricolage Grotesque font file and licence; updated the accent-colour example in the staff content settings.
- Flat brand chips and plan flag (no glow or lift). `ASSET_VERSION` is `ui10`.

## 2.7.2 - Enterprise look: neutral canvas, one accent, flat surfaces

Visual-only; no routes, data, migrations or behaviour change. Reference traits taken from Stripe, Cloudflare, Google/Material, Tesla, Canva, eBay, Amazon and Stake: neutral canvas, a single blue accent, hairline borders, small radii, flat shadows, one grotesque type family.

- **Tokens** (`public/static/css/tokens.css`): accent is one blue (`#1a56db`, dark `#5b9bff`); `--grad`, `--grad-text` and `--accent-glow` are now solid/transparent so every existing rule that used them renders flat. Neutral slate greys replace the violet-tinted greys. Radii 6/8/12 px (pill radius is now 8 px). Shadows are 1-2 px hairlines. Display and body both use Instrument Sans; Bricolage Grotesque is no longer loaded or preloaded.
- **Enterprise layer**: end of `components.css` (shared by public pages and customer auth pages) and end of `pages.css` (hero and page headers): solid white header with hairline rule and square brand mark, rectangular buttons with no lift or glow, text eyebrows instead of glowing pills, hero without radial halos or grid wash, flat dark band and solid-blue CTA band, 2 px accent border for the featured plan, plain brand strip, solid footer without glow.
- **Dashboards** (`worker/views/shell-assets.js`): same palette (slate neutrals, blue accent), solid buttons and avatars, flat solid top bar (no blur, no gradient hairline), flat brand-partner cards.
- `ASSET_VERSION` bumped to `ui9`; `config/asset-version.lock.json` re-recorded.

## 2.7.1 - Template lines: brokerage (luminousagents) as the second tenant application

- A product now runs on a **template line** (`products.template_line`): `casino` (lummet-tenant, every existing product) or `brokerage` (luminousagents). Releases, rollouts, auto-deploy, bindings, cron schedule and health URL are all per line; see docs/TENANT_RELEASES.md.
- New product `brokerage_site` (no plan seeded: set price and trial in the staff Plan and pricing manager). Migration 0087 is additive; existing behaviour is unchanged.
- Release publish and rollout routes and `publish-tenant-release.mjs --line brokerage`; the static-file rules and `_headers` travel with a brokerage release.
- New platform secret `TENANT_SECRET_ROOT` (pushed by deploy.yml when set) derives each brokerage site's own `IP_HASH_SECRET` and `OTP_ENCRYPTION_KEY`.
- Staff Deployments page shows one rollout section per application; the releases table shows each release's application.

## Unreleased - New-tenant defaults, live sites on /brands, dashboard chrome

Additive: migration 0081 (after 0080); no existing table is rewritten.

- **Default announcement bar for every new tenant.** A site's first deploy (`provisioned` to live) now also applies
  `provision_0001_default_site_announcement` (`worker/tenant-defaults.js`): `INSERT OR REPLACE INTO settings` for
  `site_announce_enabled/text/link_text/url/tone/dismissible` (promo bar "Launch your own affiliate business with Lummet.com, ready in 5
  minutes." linking to https://lummet.com). It is recorded in `site_migrations_applied`, so it runs once per site: redeploys, rollouts and
  rollbacks never re-seed, and tenants that are already live are untouched. The customer can still edit or switch the bar off.
- **Live sites become brand profiles, unpublished by default.** `worker/site-brands.js`, called from `transitionSiteStatus`, creates a **draft** brand row
  when a site first goes `active`; it shows in the admin dashboard's Brand partners band as *Unpublished* and nowhere public until an admin
  customizes and publishes it (Lummet Site > Brand profiles: status, accent colour, show in strip). Suspension/deletion takes a *published* brand
  offline (`auto_hidden`) and reactivation restores only those; drafts are never published by the system. Staff edits are never overwritten;
  organizations with `hide_lummet_branding` (white label) are never listed. Migration 0081 adds `site_id`, `source`, `auto_hidden` to
  `lummet_brands` and backfills already-live sites as drafts.
- **Moving brand strip on the public homepage** (below the header, not in dashboards): published brands with `show_in_strip` on scroll slowly as
  clickable, accent-coloured chips (`components/brand-strip.html`, `models.brandStripModels`). Pauses on hover, keyboard focus and via a pause
  button (`static/js/brand-strip.js`); reduced-motion users get a swipeable row; repeats are `aria-hidden`. Hidden when nothing is published.
- **Dashboards.** Sidebar logo icon and name now come from the public site's logo and name (markers `site-brand`, `site-name`, fail-soft to
  "Lummet"). Modern glass header with accent hairline. New "Brand partners" band under the header on the Overview pages: colourful, clickable
  cards; staff get Manage / Add brand and edit links, customers get public brand links.
- **Public menu scrolls properly (CSS only):** the header markup and `nav.js` are unchanged. The mobile menu uses `100dvh`, contained smooth scrolling and bottom safe-area padding so the last link is never hidden. `ASSET_VERSION` ui6.
- Tests: `test/brand-marquee.test.js` (strip models + real homepage render); `test/new-tenant-defaults-and-brands.test.js`; `test/deployments.test.js` expectations updated for the first-deploy seed.
- **Brand band, editable (migration 0082).** Brand profiles gain `accent_color` (#RRGGBB, validated; empty keeps the automatic colour) and
  `show_in_strip` (0 hides a brand from customers' strip; staff still see it marked Hidden). The band reads `SELECT *`, so it still renders on a
  database that has not run 0082. 0082 also adds the strip interface strings and a unique index (one automatic listing per tenant; earlier duplicates are unlinked, not deleted).
- Brand slugs are accent-folded, capped at 60 and collision-proof (`base`, `base-<id>`, `base-<id>-2`...); a unique-index clash is reported, not swallowed.
- Tests: `test/brand-accent-and-seed.test.js` (also applies the seed to the real tenant schema).

## Unreleased - Staff plan & pricing manager

`/platform/saas/plans` is no longer read-only. Staff manage the whole catalog from the console; everything below is additive
(migration 0078, after the 2.6.1.6 migration 0077) and the existing checkout, plan-change, webhook and entitlement paths are untouched.

- Full CRUD: create (always as a draft), edit, duplicate, retire/restore, delete. Delete is refused for any plan that has
  subscribers, a price history, plan-change intents or crypto checkouts (retire it instead). The key is immutable.
- Lifecycle: `draft` (new status, invisible), `active` = published, `retired`. Publish/unpublish switch per row. Publishing
  without a Stripe price is allowed but warns ("not purchasable yet"); unpublishing never touches live subscriptions.
- Bulk actions on selected rows (max 100, per-plan result and one audit row per plan): publish, unpublish, retire, restore,
  duplicate, feature/unfeature, add/remove label, set trial days, delete.
- Search, filters (status, product, period, label), sortable columns, paging, CSV export, status counters.
- Editor drawer: details, pricing (price history + add a version), marketing feature lines, entitlements (typed, with a
  catalog of the keys the product enforces plus custom keys), labels, promotions, SEO (with search preview).
- Labels (reusable chips, 6 seeded), products (create/rename/retire), promotions (time-boxed banner, optional link to an
  existing coupon; never changes what is charged; hidden automatically when the coupon is disabled or exhausted).
- Prices: changing a price is adding a version. Staff paste the Stripe price id and the amount; when `STRIPE_SECRET_KEY`
  is set the Worker asks Stripe and refuses an amount, currency, interval or mode mismatch. Old versions stay, subscribers
  keep them, `plans.price_cents` is mirrored. `POST /api/platform/saas/plans/:id` still refuses price edits.
- Guardrail change: the test that forbade any Worker write to `plan_prices` now exempts exactly one file,
  `worker/repositories/plan-price-versions.js`, and a second test pins it to "insert a version" and "set `active = 0`".
- Public pricing page: staff order, recommended plan, tagline, label chips, custom feature lines (escaped), button text,
  live promotion, and `ItemList`/`Offer` JSON-LD using the SEO description. With none of it set the page is unchanged;
  the extras are fail-soft if the migration is not yet applied. ASSET_VERSION ui4.
- API: `/api/platform/saas/plan-catalog*`, `/plan-labels*`, `/products*` (super-admin only, audited). Tests: `test/plan-catalog.test.js`.
- Deploy order: apply migration 0078, then deploy the Worker. Rollback: deploy the previous Worker; drafts are simply hidden.

## 2.6.1.6 - Org 2FA completion (H.4) and the three gaps the entitlement matrix found (G1, G2, G3)

Merged onto the codebase that already contains the trial-length, shared header/footer and cookie-banner work (the "Unreleased" section below).
Because that work already uses migration 0076, this release's migration is **0077**.

**Apply migration 0077 BEFORE deploying this release**: every new session now writes the new column, so the code needs it present.
One migration (0077, one nullable column, no backfill). Every new behaviour is behind a setting that defaults to today's behaviour, except the two
plain fixes (G2, and the extra `qr` field), which only remove a wrong result.

QR code on the 2FA enrollment page
- `POST /api/customer/2fa/setup` now also returns `qr` (`{ size, path }`): the otpauth link as a drawable grid, made in the Worker by a
  dependency-free encoder (`worker/qr.js`, byte mode, level M, versions 1 to 10). The page draws it with DOM calls only; the secret
  never goes to an image service. Verified by decoding rendered images with an independent decoder (OpenCV) across all ten versions.

Passkeys and 2FA (`ORG_2FA_PASSKEY_COUNTS=off|on`, default off)
- Sessions now record how they were authenticated (`customer_sessions.auth_method`, migration 0077): password, password_totp, passkey,
  passkey_uv (passkey with user verification) or sso. Sessions created before this release have NULL and behave as password sessions.
- On: a passkey_uv session satisfies an organization's 2FA requirement. A password session of the same person stays restricted, and
  so does a passkey sign-in that did not verify the person. Passkey options ask for user verification, a member with a registered
  passkey is not counted as lacking a second factor, and a passkey-only owner may turn the requirement on.

Several organizations (`ORG_2FA_SCOPE=any_org|active_org`, default any_org)
- any_org: unchanged. One organization requiring 2FA restricts the whole session.
- active_org: only the organization that requires 2FA is restricted. Routes that name an organization decide by that organization
  (including `/api/sites/:id` by the site's organization), so a restricted person cannot reach it through another active organization.
  Listing and switching organizations stay available, so switching to an unrestricted organization is the way out.

Gaps G1 to G3 from the entitlement matrix (now real tests, no todo left)
- G1 `api.enabled` (`API_ENTITLEMENT=off|shadow|enforce`, default off): enforce refuses creating API keys on a plan without API access
  (403 `api_not_enabled`) and ends use of existing keys the same way. An organization that is read-only for non-payment keeps its keys
  reading, like its public sites; a downgrade to a plan without the API ends key use.
- G2 a trial with a provider subscription behind it no longer loses its entitlements when its end date passes before the provider
  event arrives (access.js already let it write). A local trial still lapses by the clock.
- G3 SSO just-in-time sign-in takes a seat (BILLING_ENFORCE off never blocks, shadow logs, enforce refuses with 402
  `seat_limit_reached`), checked before any account row is written. Existing members never need a new seat. Accounts that exist outside
  this organization's SSO were already refused (409) and still are.

Configuration and tests
- `config-check` validates the three settings when they are set (unset is fine). They are declared in `wrangler.jsonc`/example.
- New: `test/h4-org-2fa-completion.test.js` (real signed passkey assertions, scope, QR), `test/sso-seat-limit.test.js`, and the QR
  golden vectors in `test/support/qr-golden.json`. `test/support/webauthn-fixtures.js` shares the WebAuthn builders.
- Two tests that pin the newest migration number were updated for 0077 (0076 is the cookie-consent migration already in this codebase).
- Not changed: the production defaults. Nothing above takes effect until a setting is turned on; see `docs/ORG_2FA_AND_API_ROLLOUT.md`.

## 2.6.1.5 - Key management, sessions page, isolation and entitlement matrices

Everything new is off by default or tests only. No existing behaviour changes unless a flag below is turned on. No migration.

Secret encryption (blueprint K.1, K.2)
- `CREDENTIAL_KEK_STRICT=off|on` (default off). On: the runtime refuses a `CREDENTIAL_KEK` that is not standard base64 of exactly
  32 bytes, or is all zero, or is a repeated pattern. `validateKekMaterial()` in `worker/crypto.js` is the one definition. The
  previous key (rotation only) is never held to it, so old data stays readable.
- `CREDENTIAL_ENCRYPTION_FORMAT=v1|v2` (default v1). v2 stores `<keyId>:v2:<base64>` and authenticates the table, row and column
  (`aadFor`), so a ciphertext copied to another row or column fails to decrypt. v1 and v2 are always readable, so turning the flag
  off never strands data. Control-plane backup parts are bound to their backup id and part name.
- Every `encryptSecret` and `decryptSecret` call now passes its location (webhooks, TOTP, staff 2FA, SSO, email outbox, tenant
  credentials, backups, the offline restore script). A gate test fails any new call that does not.
- Key rotation upgrades rows to v2 when the flag is on, never downgrades a v2 row, and `rotationStatus` reports `rowsNotV2`.
- `config-check` (production): `CREDENTIAL_KEK` must pass the 32-byte rule, `CREDENTIAL_KEK_STRICT` and
  `CREDENTIAL_ENCRYPTION_FORMAT` must be set explicitly, and a previous key must differ from the active one.
  See `docs/KEY_CUSTODY.md`.

Organization sessions page (H.5)
- `GET /app/sessions` for owners and admins, shown while `CUSTOMER_SESSION_ADMIN` is `shadow` or `on` (dark when off), after the
  organization 2FA policy and IP allowlist, so a restricted session never reaches it. Nav link "Sessions".
- Ending a member's session queues a fixed-text email to that member (organization name and date only, never the reason, the
  administrator or a session id). A failed email never undoes the revoke; it is logged without the address.
- Sitemap lists `/status`, `/security`, `/changelog`, `/docs`, `/contact-sales` only when `PUBLIC_TRUST_PAGES=on`, and legal pages
  only when `PUBLIC_LEGAL_PAGES=on` with a recorded approval and approved text. Each URL once.
- `/contact-sales` stores inquiries under its own key `contact-sales` (no longer mixed into `/contact`). Until a `contact-sales`
  form exists in the dashboard it uses the contact form's fields. Turnstile still applies.

Tests only (blueprint R.4, R.5)
- `test/isolation-matrix-r4.test.js`: the organization route list is read from `worker/index.js` (107 routes, any unreadable
  routing style fails a gate). Per route and method: outsider gets 403, anonymous 401, forged ids of another organization are never
  served, never change its rows and never leak its data; organization-id enumeration; session operations.
- `test/entitlement-matrix-r5.test.js`: 18 subscription states against real HTTP (reads, site and API-key create, entitlement values,
  serve gate), rollout modes, site and seat limits, downgrade, add-ons, and a gate over every way a member is added.
- Three behaviours that did not match the rules were recorded as `todo` tests (all three are fixed in 2.6.1.6 below):
  G1 `api.enabled` is never enforced server-side; G2 a provider trial past its end date can write but loses all entitlements until
  the provider event arrives; G3 SSO just-in-time sign-in adds members without the seat check.
- Existing test fixtures that describe a "complete" production configuration (`alerts`, `billing-lifecycle`, `v7c-ops`) now include
  the new settings.

## Unreleased - One trial length, shared header/footer, cookie banner

- Trial length is decided in one place (`effectiveTrialDays` in `worker/billing-config.js`). `BILLING_TRIAL_DAYS_DEFAULT`
  (Platform settings) now sets the trial for every plan that offers one; unset or 0 keeps each plan's own `trial_days`.
  The pricing page, home teaser, demo plans, customer billing page, Checkout and the no-card trial all read it.
- Customer sign-in pages carry the public header and footer (swapped in by `worker/site-chrome.js` from markers), and the
  dashboard has a slim footer built from the same footer text and links. Staff sign-in is unchanged.
- Cookie consent banner: `COOKIE_BANNER`, `COOKIE_CONSENT_DAYS` in Platform settings; every word and link is Interface text
  (group `cookies`, migration 0076). `/static/js/cookie-consent.js` stores the choice in `lummet_cookie_consent`. ASSET_VERSION ui3.

## 2.6.1.4 - Homepage hardening: "Temporarily unavailable" on a cold load

A cold homepage render issued about 19 separate D1 queries and fetched about 15 templates, and any single transient failure
among them turned the whole page into the 503 page (the router could only re-run the entire render once). With a small
per-query error rate that is most requests failing, which is why several reloads were needed. No schema change, no new
binding, no route change.

- Reads are retried on their own: `readWithRetry` in `worker/repositories/public-site.js` (3 attempts, jittered back-off,
  4 s limit per attempt; deterministic SQL errors such as a missing table are not retried). Writes never use it.
- Fewer round trips: `loadSiteData` (layout: settings, nav, counts, anchors, UI strings) and `loadHomePrimary` /
  `loadHomeSecondary` (homepage rows) each use ONE `db.batch()`. A cold homepage is now 2 to 3 round trips, not 19.
  The secondary batch (updates, insights, partners, banner) and the plans block stay fail-soft.
- Templates: each asset fetch is retried (3 attempts, 4 s limit); a real 404 is not. The error now names the HTTP status.
- Router: stale-while-revalidate and stale-if-error. The edge copy is kept for a day and stamped with its render time:
  under 60 s it is served as is, up to 10 min it is served at once while a fresh render runs in the background, and when a
  render fails the last good copy (edge cache, then this isolate's memory) is served instead of the 503 page. Response
  header `x-lm-cache` says when a stale copy was used. The 503 page now carries `Retry-After: 3`.
- Test support: `test/support/d1-shim.js` batch returns rows for batched SELECTs, like D1.
- Tests: five new cases in `test/home-resilience.test.js` (round trips, per-read retry, no retry of SQL errors,
  stale-if-error, Retry-After).

## 2.6.1.0 - NOWPayments crypto gateway and payment gateway switch

Additive release. Stripe code paths are unchanged.

- Migration 0074: `payment_gateways` (Stripe seeded ON, NOWPayments seeded OFF), `payment_gateway_events`, `crypto_checkouts`.
- New: `worker/billing-nowpayments.js`, `billing-nowpayments-service.js`, `billing-gateways.js`, repositories `payment-gateways.js` and `crypto-checkouts.js`.
- Routes: `POST /api/billing/webhook/nowpayments` (never gated by the switch), `GET /api/organizations/:id/billing/gateways`, checkout accepts `gateway`, staff `GET` and `PUT /api/platform/saas/payment-gateways[/:gateway]`.
- Crypto subscriptions are prepaid periods; a lapsed period goes past_due and follows the existing grace lifecycle. No coupons, trials, pause or in-place plan change.
- `crypto_checkouts` added to the retained financial tables in the retention policy.
- Test change: the migration-numbering pins in `test/org-security-policy.test.js` and `test/synthetic-monitors-6-5a.test.js` now allow 0074.
- Optional `PAYMENT_GATEWAYS` var in wrangler.jsonc (e.g. `"stripe,nowpayments"`) overrides the database switch; empty keeps the staff switch.
- Not yet verified against a live or sandbox NOWPayments account.

## 2.6.0 — 2026-10-29 (release 2.6.0.24)
- Staff console and customer portal dashboards (including the CMS Features page) restyled to the public-site look: new palette, Instrument Sans / Bricolage Grotesque, gradient pill buttons. Layout and behavior unchanged.
- Staff login now uses the public-site auth shell and shows "Are you a customer? Log in here" (links to /app/login).
- Forgot password, reset password, verify email, invitation, 2FA enroll, 2FA-required and IP-denied pages moved to the same auth shell; their scripts write messages with textContent.
- No migration and no static file changes (asset-version lock unchanged).

## 2.3.5 — 2026-10-23
- Added Sprint 1.6 enforcement cutover/rollback runbook and unexplained-shadow-difference reporting script.
- Added Sprint 4.1 Stripe setup checklist, guarded test-clock preparation harness and go-live record template; these are preparation artifacts, not execution evidence.
- Added staff site-access operations page with organization/site selection, reason-confirmed bulk reactivation, per-site results, push-failure list and retry controls.
- Tenant-portal public service methods now evaluate billing access before entitlement checks so refused requests retain structured billing reason codes.
- Reworked test runners to try natural process exit first and use `--test-force-exit` only as a fallback; report files requiring the fallback.
- Added behavior-oriented access decision matrices and actual service-entrypoint tests.

## 2.6.0 — 2026-10-24 (release 2.6.0.3)
- Added super-admin revenue analytics (`REVENUE_ANALYTICS`, default off): monthly cohorts with NRR, GRR and logo churn, trial-to-paid and activation funnel, per-currency ARPA, deferred revenue from prepaid annual terms, and gross margin by plan tier. All figures are per currency; unknown stays unknown.
- Added an audited, spreadsheet-safe cohort CSV export and audited finance unit-cost settings (reason required), stored in the existing settings table.
- Integration review fixes over the first build: GRR no longer credits expansion; cohorts no longer add currencies together; same-day trial conversions are counted; deferred revenue excludes tax; analytics aggregate in SQL instead of reading whole ledger tables; the flag is declared in `wrangler.jsonc` and validated by `config-check.js`.
- No MRR/ARR job changes and no database migration.

## 2.6.0 — 2026-10-24 (release 2.6.0.4)
- Added public `/status`, `/security`, `/.well-known/security.txt`, `/changelog` and `/contact-sales` routes in the existing public-site renderer, all behind `PUBLIC_TRUST_PAGES` (`off` default: no behaviour change; `shadow`: noindex review pages; `on`: live).
- Added owner-configured `STATUS_PROVIDER_URL`, `SECURITY_CONTACT` and `SECURITY_TXT_EXPIRES`; production config-check requires all four settings.
- `/contact-sales` reuses the existing contact form and Turnstile configuration. No schema or migration changes.

## 2.6.0 — 2026-10-25 (release 2.6.0.5)
- Added `/legal` and eight `/legal/*` draft pages (terms, privacy, DPA, subprocessors, SLA, refunds, acceptable use, cookies) behind `PUBLIC_LEGAL_PAGES` (`off` default, `draft`, `on`). Draft pages are outlines with `[OPEN]` placeholders, watermarked DRAFT FOR COUNSEL, `noindex` and never cached; `on` publishes a page only with a recorded counsel approval for that market and page and counsel-supplied CMS text. No legal wording is shipped.
- Added `/docs` and `/openapi.json` (OpenAPI 3.1 for the `/api/v1/` API-key endpoints and webhook signing) behind the existing `PUBLIC_TRUST_PAGES` flag, plus `scripts/validate-openapi.mjs`.
- Added alert checks `webhook_lag` and `trial_expired_still_live` through the existing alert-state machinery (fire once, remind, resolve) and reconcile-drift, webhook-lag and expired-trial tiles on the staff alerts page.
- Production config-check requires `PUBLIC_LEGAL_PAGES` (and the market map and approvals when `on`). No database migration.

## 2.6.0 — 2026-10-25 (release 2.6.0.6)
- Added versioned Cloudflare WAF rate-limit rules (`config/cloudflare-waf-rate-limits.v1.json`) for staff and customer auth, invitations, billing and contact endpoints, and `scripts/cloudflare-waf-rate-limit-config.mjs` (dry-run default, `--diff`, explicit `--apply`, environment checks, plan-limit checks, rollback of managed rules only). Runbook in `docs/WAF_RATE_LIMITS.md`.
- Added `Retry-After` on the Worker's own 429 responses behind `RATE_LIMIT_RETRY_AFTER` (`off` default).
- Config-check requires the new settings in production. No database migration.

## 2.6.0 — 2026-10-25 (release 2.6.0.7)
- Added Cloudflare Access JWT verification for `/platform/*` and `/api/platform/*` behind `PLATFORM_ACCESS_JWT_MODE` (`off` default: no behaviour change; `shadow`: log reason codes only; `enforce`: 403 without a valid Access JWT, 503 when verification is unconfigured or the key set is unreachable). RS256 only, exact issuer and audience, expiry required, signature checked before claims, no token data logged. Staff sessions, 2FA and RBAC are unchanged and still apply.
- Added `config/cloudflare-access-policy.v1.json` (reviewed template with `[OPEN]` owner values; machine callers such as the Stripe webhook, CI release API and alert pinger stay outside Access), `scripts/cloudflare-access-config.mjs` (offline validation and plan; never calls Cloudflare) and `docs/CLOUDFLARE_ACCESS.md` (runbook, rollback, recovery).
- Production config-check now requires an explicit `PLATFORM_ACCESS_JWT_MODE`, and `CF_ACCESS_ISSUER` and `CF_ACCESS_AUD` once the mode is not `off`. No schema or migration changes.

## 2.6.0 — 2026-10-25 (release 2.6.0.8-pre, stage 1 of Round 6.3C)
- HSTS: `HSTS_PRELOAD` flag (default off, header unchanged), `worker/hsts.js`, preload-eligibility check and `scripts/hsts-preload-check.mjs`.
- CSP reporting: `CSP_REPORT_MODE` (default basic), `worker/csp-report.js`, review tool `scripts/csp-report-review.mjs`. `CSP_MODE` default NOT changed.
- Production config-check requires `HSTS_PRELOAD` and `CSP_REPORT_MODE`. No migration. Logpush, error tracking and tenant checks arrive in 2.6.0.8.

## 2.6.0 — 2026-10-25 (release 2.6.0.8)
- Round 6.3C complete (builds on the `_pre`, `_pre2` and `_pre3` packages): HSTS preload flag and eligibility check, CSP violation reporting and review procedure (`CSP_MODE` default NOT flipped), PII/secret scrubber (`worker/redact.js`), optional error tracking (`ERROR_TRACKING` off|shadow|on, `SENTRY_DSN` secret), log redaction (`LOG_REDACTION`), audit-row log stream (`AUDIT_LOG_STREAM`), Logpush plan and offline checker, production config-check rules for every new setting.
- Tenant repository: `TENANT_CSP_MODE` (`off` default, `report-only`) adds a report-only CSP to customer-site HTML pages that keeps Cloudflare Turnstile working; new Turnstile and CSP tests.
- All new behavior defaults to off. No database migration (highest stays 0070 control plane, 0008 tenant). Out of scope and untouched: WAF (6.3A) and Access (6.3B).

## 2.6.0 — 2026-10-25 (release 2.6.0.9)
- Round 6.4A: organization security policy. Migration `0072_org_security_policy` (table `organization_security_policies`). Org-wide 2FA requirement enforced at sign-in and on every customer session use behind `ORG_SECURITY_POLICY` (`off` default, `shadow`, `enforce`); owner-only change with a mandatory reason, every change and refusal audited; `GET`/`PUT /api/organizations/:id/security-policy`. Billing role and RBAC unchanged.
- Not built (later rounds): sessions list/revoke and audit CSV (6.4B); IP allowlist, lockout recovery and SSO stub (6.4C). `require_sso` and `ip_allowlist_json` are stored columns only.

## 2.6.0 — 2026-10-25 (release 2.6.0.10)
- Round 6.4B: organization session list and immediate revoke (`GET /api/organizations/:id/sessions`, `POST /api/organizations/:id/sessions/revoke`, flag `CUSTOMER_SESSION_ADMIN=off|shadow|on`, default off) and organization audit-log CSV (`GET /api/organizations/:id/audit-log.csv`, flag `CUSTOMER_AUDIT_CSV=off|on`, default off). Admin or owner only, org-scoped, audited. `revokeAllSessionsForUser()` is the reusable revoke core for SCIM deprovision (7.1C).
- No database migration (highest stays 0072 control plane, 0008 tenant). Not built (later round): IP allowlist, lockout recovery and SSO stub (6.4C). Policy schema and 2FA (6.4A) untouched.

## 2.6.0 — 2026-10-25 (release 2.6.0.11)
- Round 6.4C: organization IP allowlist, lockout protection and SSO requirement stub. IPv4, IPv6 and CIDR matching that fails closed (`worker/ip-allowlist.js`); the client address is `CF-Connecting-IP` only, other proxy headers are ignored. Enforced per organization on `/api/organizations/:id/*`, `/api/sites/:id` and `/app/*` behind `ORG_IP_ALLOWLIST` (`off` default, `shadow`, `enforce`), limited to plans with the new entitlement `security.ip_allowlist.enabled` (granted to no plan until the owner defines "business").
- Lockout protection: owner only, mandatory reason, audit row for every change and refusal; a new list must contain the owner's own current address; clearing never needs the entitlement. Recovery: staff `POST /api/platform/saas/organizations/:id/ip-allowlist/clear`, flag `shadow`/`off`, or a lapsed plan. `GET`/`PUT /api/organizations/:id/ip-allowlist`.
- SSO requirement stub behind `ORG_SSO_REQUIREMENT` (`off` default, `shadow`): stored and audited, never enforced (no IdP named, BLOCKED). `PUT /api/organizations/:id/sso-requirement`.
- No database migration (highest stays 0072 control plane, 0008 tenant). 2FA (6.4A) and sessions/CSV (6.4B) untouched. Not built (next round): synthetic monitors (6.5A).

## 2.6.0 — 2026-10-25 (release 2.6.0.12)
- Round 6.5A: synthetic monitors behind `SYNTHETIC_MONITORS` (`off` default, `shadow`, `on`). Four probes on the existing five-minute tick: customer sign-in (login, session check, logout), test-mode checkout session creation (nothing is paid; Skipped on a live Stripe key unless `SYNTHETIC_CHECKOUT_ALLOW_LIVE=yes`), canary customer site (HTTP 200 and an owner-chosen marker) and Cloudflare for SaaS domain-attach readiness (a readiness check, not a create-and-delete cycle). `worker/synthetic-monitors.js`, `worker/repositories/synthetic-monitors.js`.
- A probe is ok only when every step was confirmed: errors, timeouts, bad bodies and stale results are failures; not configured, skipped and blocked are separate states and never ok. Failures page through the existing alert channel and machinery (`synthetic_*` checks in `worker/alerts.js`: once, reminders, resolved).
- Probe state reuses `alert_state` (rows `probe:<monitor>`, hidden from the alert list). No database migration (highest stays 0072 control plane, 0008 tenant).
- Staff Alerts page gains a Synthetic monitors tile; an unprobed monitor reads Unknown, never ok. `config-check.js` validates the new settings and names coverage gaps when the flag is `on`, including login Turnstile on.
- Fixed the `sql-boundary` failure present on 2.6.0.11: the billing-config import moved out of `repositories/alert-state.js` into `worker/alerts.js`.
- New docs `docs/SYNTHETIC_MONITORS.md`. Not built (next round): runbooks and restore drill tooling (6.5B).

## 2.6.0 — release 2.6.0.13 (Round 6.5B)
- Added incident runbooks (`docs/RUNBOOKS.md`, `docs/runbooks/`): webhook backlog, Stripe outage (queue and retry, never fake success), D1 incident, Cloudflare incident, mass email failure, mistaken suspension (audited bulk reactivation, 100-site limit) and the restore drill. Static review only; NOT VERIFIED until exercised.
- Added restore drill tooling `scripts/restore-drill.mjs` (dry run by default; apply only into a `staging` database with `--confirm`) and `docs/RESTORE_DRILL_REPORT_TEMPLATE.md` (AT-15). Owner-run; the report always says NOT VERIFIED.
- The `bulk_reactivate` audit row now records the sorted, de-duplicated site ids in `resource_id` (bounded to 1000 characters). No behaviour change otherwise.
- No migration, no new Worker setting, no changed default.

## 2.6.0 — release 2.6.0.14 (Round 6.5C)
- Nightly load test with explicit pass thresholds: `node scripts/loadtest.mjs --nightly --thresholds config/loadtest-thresholds.v1.json`. A missed threshold exits 1; a scenario with nothing to evaluate exits 3; a run that sent nothing never passes. Thresholds are placeholders (`confirmed: false`). The scheduled workflow `.github/workflows/nightly-loadtest.yml` is off unless the repository variable `LOADTEST_NIGHTLY` is `on`.
- Read-only D1 size check `scripts/d1-size-check.mjs` and `config/d1-size-policy.v1.json`, with the plan to move high-volume tables in `docs/D1_SIZE_AND_TABLE_MOVE_PLAN.md`. Nothing is moved.
- Started the SOC 2 policy set as four drafts in `docs/compliance/` (Draft, not approved; no compliance claim).
- No migration, no Worker change, no new Worker setting, no changed default.

## 2.6.0 — 2026-10-25 (release 2.6.0.15)
- Added `scripts/phase6-gate.mjs` (33 static checks for 6.1A to 6.5C) and `scripts/phase6-at-report.mjs` (AT-1 to AT-15, one at a time, fake provider), plus AT-labelled tests for AT-5, AT-11, AT-12 and AT-13. No feature, flag, migration or Worker change. Release status: production candidate.

## 2.6.0 — release 2.6.0.16
- Added the customer authenticator enrollment page `/app/security/2fa` behind `CUSTOMER_2FA_ENROLL_PAGE` (default off). No migration, no API change.

## 2.6.0 — release 2.6.0.17
- Removed the dead hardcoded brand list, replaced brand examples in AI help, added a tenant wrangler template and a hardcoding gate.
- Added versioned password hashes with rehash on login behind `PASSWORD_HASH_FORMAT` (default `legacy`). No migration.

## 2.6.0 — release 2.6.0.19 (performance)
- Staff console and customer portal: shell CSS/JS moved out of every page into content-hashed, immutable files under `/_s/` (nonce-bearing external script; CSP unchanged).
- Staff and customer session lookups are one query each (was two). The page-chrome reads start right after the session is proven and overlap the page's own queries; dashboard and CRUD form option lookups run in parallel.
- Public site: `/static/css|js` referenced with `?v=` and cached immutably; `/static/*` is served by the assets layer without invoking the Worker (`run_worker_first` array, `public/_headers`). `check:asset-version` guards the token.
- D1 Sessions wrapper (`D1_READ_SESSIONS`, default `on`; a plain pass-through unless read replication is enabled) with a `lm_bm` bookmark cookie. Smart Placement enabled in wrangler config.
- No migration. Rollback: `run_worker_first: true`, remove `placement`, `D1_READ_SESSIONS=off`.
