# v2.15.0 — Geo-aware public site

**Control plane only. Needs `migrations/0121_geo_aware_site.sql` applied before deploy (back up first). With no rule set, the site behaves exactly as before.**

- Per-country rules (allow list, deny list, bulk codes, `@EU`-style groups) on pages, banners and their individual slides, homepage sections, navigation links, the hero and the bar above the header.
- **Geo overrides**: a replacement header, bar, hero or footer for chosen countries, with a links editor in the Navigation links format, **Copy current links**, and a **Check a country** page.
- Restricted pages answer 404 and leave the sitemap; links to hidden pages and sections hide by themselves.
- Pages are cached per mentioned country plus one shared copy for all others; rules are cached about 30 seconds; unreadable rules mean an uncached page without rules, never a stale restricted one.
- The sign-in pages and the customer dashboard get the country's header and footer too; the aftermarket portal and host pass the visitor's country to the site load.
- If the first homepage banner is hidden for a country, the next live banner takes its place.
- Hero and bar rule boxes in Homepage settings carry hints, the list of groups and a summary of the saved rule.
- Cached pages carry a fingerprint of the rules in their key, and saves refresh the rules at once in the saving Worker, so a rule change cannot meet an old cached copy. Other Workers: within about 30 seconds.
- Not included: the tenant repository is unchanged. The staff preview of a draft homepage rail (`/?preview_rail=`) shows the default site, not a country's.
- Tests added (`test/geo-site.test.js`, `test/geo-cms.test.js`, `test/geo-gaps.test.js`) were written but not run by the author. Run the full suite before deploying. See `docs/GEO_AWARE_SITE.md`.
