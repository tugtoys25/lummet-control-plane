# Geo-aware public site (v2.15.0)

## Rule model (built)
Every geo-aware element has two country lists: **allowed** (empty = everyone) and **restricted** (always wins). Both empty = everyone, which is today's behaviour, so nothing changes until staff set a rule. Staff enter codes in bulk (commas, spaces, new lines) and groups (`@EU`, `@EEA`, `@NORDIC`, `@GCC`, `@DACH`, `@BENELUX`); groups are expanded to explicit codes on save. Visitor country comes from `request.cf.country`, else `CF-IPCountry`; unknown = `XX`.

## Done in this patch (foundation only, no behaviour change yet)
- `migrations/0121_geo_aware_site.sql`: `geo_allow`/`geo_deny` on nav links, homepage sections, pages, advertisements; tables `lummet_geo_overrides` and `lummet_geo_override_links` (same fields as nav links).
- `worker/geo-rules.js`: parsing, validation, visitor country, rule evaluation, plain-words description (pure, no SQL).
- `test/geo-rules.test.js` (written, not run).

## Next (not built)
1. `worker/repositories/geo-rules.js` + `worker/geo-snapshot.js`: one fail-soft read of all rules, kept ~30 s per isolate, stale-if-error.
2. Page cache: add the visitor's country bucket to the cache key (only countries some rule mentions, plus one "other"); render with the bucket so a cached copy can never leak another country's content. No rules = same keys as today.
3. Apply rules: banners (whole banner and per slide, via `slidesOf`), homepage sections (also hiding nav anchors to them), hero, above-header bar, header/footer links, CMS pages (404 for restricted countries, nav links to them auto-hide).
4. Overrides: new "Geo overrides" staff screen (target header / bar / hero / footer, same link format, "copy current" button); first published match wins.
5. Staff forms: countries field type on pages, advertisements, sections, nav links; per-slide inputs in the slider editor; hero/bar rules in Homepage settings; "check a country" card.
6. Tests for all of the above, `CHANGELOG`, release notes.

## Status after the exploration pass
Done: the design below, and `worker/repositories/geo-rules.js` (the one-round-trip rules read `loadRuleRows`, and the staff queries for overrides, their links, copy-current links and the check-a-country card). It passes `node --check` only; it is not wired into anything yet, so the site behaves exactly as before. No test was written or run for it.
Not started: everything in the Next list below.

### Where each rule has to be applied (found in the code)
- `worker/public-site/router.js`: `cacheKeyFor(url)` and the `outbound()` cache headers. Add the country bucket here. `loadSite(env, url)` is called 3 times in this file (404 page, render, form POST) and also from `worker/site-chrome.js`, `worker/aftermarket-portal.js`, `worker/aftermarket-host.js`.
- `worker/public-site/context.js` `loadSite`: header/footer links (`byPlacement`), anchors (`liveAnchors`), announcement bar (`announce`), footer copyright/note/text. Page slugs live in `counts.pageSlugs`, so removing a restricted slug from a copy of `counts` makes `isLiveHref` hide every link to that page automatically.
- `worker/public-site/home.js` `buildHome`: section rows (`rows`), hero (`settings.hero_*`), classic banner (`banner`).
- `worker/banner-slots.js` `loadPageBanners`, `worker/ad-slider.js` `slidesOf` / `validateSlider` / `SLIDE_FIELDS`: whole-banner and per-slide rules.
- `worker/public-site/pages.js` `cmsPage` (return null so the router answers 404), `worker/public-site/sitemap.js` (skip restricted pages).
- Staff: `worker/cms-resources.js` (new field type `countries` on pages, advertisements, homepage_sections, nav_links, plus a `geo_overrides` resource), `worker/cms.js` `validateAndCoerce` / `SITE_SETTING_KEYS`, `worker/views/pages/cms.js` (`renderField`, settings page), `worker/views/pages/ad-slider-client.js` (per-slide inputs), `worker/views/layout.js` (nav entry), `worker/index.js` (routes ~5864-6090).

### Decisions made
1. Public reads must stay fail-soft before migration 0121 is applied. Do NOT add `geo_*` columns to the existing public queries (`SQL_NAV`, `listLiveSlots`, ...). Read all rules in one separate query batch (`worker/repositories/geo-rules.js`); "no such column" means "no rules", not an error.
2. `worker/geo-snapshot.js`: cached ~30 s per isolate, stale-if-error. If rules can never be read, render without rules but do not store the page in the Cache API or the in-isolate memory.
3. Cache key gets the bucket from `countriesOf(all rules)`: the visitor country if some rule mentions it, otherwise `OTHER`. No rules = identical keys and headers to today. When rules exist, send `cache-control: private, max-age=30` so no shared cache can serve another country's copy.
4. Slide rules go inside `lummet_ad_slides.data_json` as `geo_allow` / `geo_deny` strings (no schema change). `slidesOf(..., country)` filters only when a country is passed (the editor preview passes none).
5. Hero and announcement-bar rules are `lummet_site_settings` keys: `hero_geo_allow`, `hero_geo_deny`, `announce_geo_allow`, `announce_geo_deny`.
6. Overrides: one target per override (header, announce, hero, footer). First published match by `sort_order` wins; an override must name at least one country; a blank text field keeps the default; a placement with links in the override replaces the default placement. Target is locked after creation; fields of other targets are not saved.
7. Staff links editor is a plain server-rendered form (no script) with a "Copy current links" POST, so it stays inside the CSP and SQL-boundary rules (no `.prepare(` outside `worker/repositories/`, see `test/sql-boundary.test.js`).

## Next (in order)
1. `worker/geo-snapshot.js` (cache, bucket, `geoContext`) and `worker/geo-site.js` (pure apply helpers). The repository is done.
2. Router cache bucket + `loadSite` geo option; then banners/slides, sections + anchors, hero, bar, header/footer, pages + sitemap.
3. Overrides: resource, links panel, copy-current, "check a country" card, nav entry.
4. Staff forms: `countries` field type, slider per-slide inputs, hero/bar settings with validation.
5. Tests (`test/geo-site.test.js`, `test/geo-cms.test.js`), `CHANGELOG`, release notes.
6. Not touched on purpose: `603077bd-phase4-storefront-content-seo.patch` is a different project (TypeScript storefront) and does not apply to this repository.

## Status after the build pass (this patch applies on top of foundation + notes patches)

### Done (written, syntax-checked with `node --check` only; NO test written or run for it)
- `worker/geo-snapshot.js`: compiled rules, 30 s per-isolate cache, stale-if-error, "no such column/table" = no rules, country bucket, `geoContext`.
- `worker/geo-site.js`: pure apply helpers (nav, sections, anchors, pages, banners, hero/bar/footer settings, header/footer override links, `checkCountry`).
- Public wiring: router (bucket in cache key, `private, max-age=30` when rules exist, unreadable rules = render without rules and store nowhere, POST/404 also geo-aware), `loadSite` (links, anchors, page slugs, bar, hero, footer text, overrides), `buildHome` (sections, classic banner), `loadPageBanners` (whole banner + per-slide), `slidesOf`/`renderAdSlider`/`validateSlider` (per-slide `geo_allow`/`geo_deny`), `cmsPage` (404) and sitemap. `SQL_NAV` now also selects `id`.
- Staff: `countries` field type (pages, advertisements, sections, nav links), hero/bar rules in Homepage settings (validated, nothing saved on a bad code), per-slide inputs in the slider editor, `geo_overrides` resource (target locked after creation, at least one country, other targets' text cleared), links editor with "Copy current links", "Check a country" page, nav entry, routes in `worker/index.js`.
- `test/admin-shell.test.js`: added `/cms/geo_overrides` to the expected nav list.

### Not done
1. Tests: `test/geo-site.test.js` (snapshot, helpers, router cache buckets, banners/slides, sections/anchors, hero/bar/header/footer overrides, pages 404 + sitemap) and `test/geo-cms.test.js` (countries field, settings validation, override save rules, links editor, copy current, check card).
2. CHANGELOG entry and release notes.
3. Never executed: nothing has been run, so expect to fix small mistakes on the first test run.
4. Known gaps: `worker/site-chrome.js` (private app pages) still shows the default header/footer; the classic homepage banner takes only the first active ad, so if geo hides it no other ad replaces it; Homepage settings shows the four new rule keys as plain text boxes without hints; settings page route and `test/sql-boundary.test.js` not checked against the new code.

## Status after the test pass
- Tests written (not run by the author): `test/geo-site.test.js` (snapshot, helpers, router cache buckets, links, sections and anchors, pages and sitemap, hero, bar, header and footer overrides, banners and slides) and `test/geo-cms.test.js` (countries field, hero and bar rules, override validation and locked target, links form, copy current links, check a country, deletion, screens).
- `worker/repositories/geo-rules.js` now binds its batch statements explicitly (`prepare(sql).bind()`), which D1 accepts and the SQLite test shim needs to tell a SELECT from a write.
- CHANGELOG 2.15.0 and `RELEASE_NOTES_v2.15.0.md` added.
- Still open: the known gaps listed above. If a first test run fails, check selectors first (the tests look for unique probe labels such as "Geo Probe Menu" in the rendered HTML), then the settings save route.

## Status after the follow-up pass (v3: the known gaps are closed)

| Gap | What was done |
|---|---|
| Private app pages and sign-in pages showed the default header and footer | `applySiteChrome(response, env, request)` reads the visitor's country (`geoContext`) and passes `{ geo }` to `injectSiteChrome` and `loadSite`. `injectSiteChrome(html, env, url)` without the option still gives the default chrome. If rules exist and the response said `public` or `s-maxage`, it is changed to `private, max-age=30`; `private` and `no-store` are left as they are. |
| Aftermarket portal and host called `loadSite` without geo | `baseUrlOf` (portal) and `lummetBase` (host) pass `geoContext(env, request)`. |
| Classic homepage banner took only the first live ad | `loadHomeSecondary` also returns `banners` (every live ad, in order; `banner` is still the first). `pickBanner` (worker/geo-site.js) takes the first live ad the country may see that still has something to show, trying at most four (one read each, `loadAdSliderOf`). Without rules the first ad shows exactly as before. |
| Hero and bar rule boxes were plain boxes | `geoRuleField` (views/pages/cms.js): label, placeholder, hint, list of groups, "Saved rule today" summary, links to Check a country and Geo overrides. |
| Caching trade-off | See below. |

### Caching, exactly
- With rules, every page is rendered per **bucket** (a country some rule mentions, or one shared "other"), stored once per bucket by the Worker (Cache API plus in-isolate memory) and sent to the visitor with `private, max-age=30`. The Worker's own edge copy is therefore not weakened: only browsers and any shared cache in front of the Worker are told not to share the page, which is required for correctness (the same URL gives different pages in different countries).
- **New:** the key also carries `gv=<fingerprint of every rule row>`. Any change to a rule, an override or an override link gives a new key, so a copy rendered under older rules (even one stored seconds ago) can never be served after the change. Old copies simply age out.
- **New:** `invalidateGeoSnapshot(env)` is called after every save that can change a rule (any CMS create, update or delete, Homepage settings, override links and "Copy current links", the slider editor). The next page render in that Worker reads the rules again; the last good snapshot is kept as the stale-if-error answer. A read that was already running while the save happened is not trusted for the full TTL.
- Other Workers (other Cloudflare locations) read the rules again after `TTL_MS` (30 s), so a rule change is visible everywhere within about 30 seconds, and immediately where it was saved.
- Pages that never touch a rule cannot be told apart from pages that do without evaluating every element for every country, so with any rule set all public pages use the private header. This is deliberate.

### Still not covered (on purpose)
- The staff preview of a draft homepage rail (`/?preview_rail=<id>`) shows the default site.
- The tenant repository is unchanged.
- Nothing in this pass was executed, including `test/geo-gaps.test.js` and `test/sql-boundary.test.js` (no file gained a direct `.prepare(` call; counted by hand).

## Editor fix (after v4)
- New override form: the replacement fields of all targets are on the form; a small script (nonce, no inline handlers) shows the group of the chosen target. Without script all groups show and the server clears the fields of the other targets, so nothing breaks.
- A refused save (new or edit) renders the form again with the typed values (`renderCmsForm(..., prefill)`, geo overrides only). The target of an existing override stays the stored one.
- Links editor: one card per link (`.gl-row`), fields `l<i>_placement|label|href|show|status|sort|allow|deny` unchanged, so saving is unchanged; blank rows sit in a `<details>` block (open when a part has no links yet).
- Checked by `test/geo-override-editor.test.js`: each kind of override created the way staff create it (bar, hero, footer, header links) is shown to the right country only, including lowest-order-wins, Except in, and drafts.
