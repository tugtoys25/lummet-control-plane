# Homepage rails: sections side by side in a horizontal strip

A long homepage can be shortened by putting several sections in a **rail**: one horizontal, scroll-snapping strip (swipe on phones, arrows and jump buttons on desktop) instead of one section under another. It is entirely **opt-in and additive**: with no published rail the homepage is exactly what it was, byte for byte.

## How staff use it
1. **Content > Homepage rails > New**: just a title (and optional subtitle). Nothing to type or look up: the page anchor is made from the title automatically ("More to read" -> `/#more-to-read`, with a number added if that anchor is taken) and never changes when the title is edited. After **Create** the rail opens on its own page, where its sections are picked from a list. Options: **status** (draft = nothing changes), panel width (wide / full / half / third), arrow buttons and jump buttons on or off, and where the strip sits (where its first section was, or by sort order).
2. Open the rail, **Sections in this rail**: add sections, put them in order (the first one is the first panel), **Save sections**. Or open any homepage section and use **Horizontal rail** to put it at the end of a rail.
3. **Preview before publishing:** on the rail's page, *Preview on the homepage (staff only)* opens the homepage with that rail shown as if published (saved changes only). The preview is private to signed-in staff with access to rails, never cached or indexed, and shows a notice bar; anyone else is sent to the normal homepage.
4. Set the rail's status to **published**. Its sections move out of the vertical list into the strip. Set it back to draft (or delete the rail) and every section returns to where it was.

A section belongs to at most one rail (choosing one from another rail moves it). Sections that are not shown on the homepage are left out of the strip. A rail with nothing to show is not drawn.

## Banners keep working
- Banners above, below or behind a **section** still show, now inside that section's panel (above, below, behind).
- Banners above, below or behind the **whole strip**: the rail's edit page has the same "Banners around this rail" card.
- Banners for pages, header and footer are unaffected.

## Behaviour
- Native scrolling with CSS scroll-snap; `rail.js` adds arrows (disabled at the ends), jump buttons (the current panel is highlighted) and makes a link such as `/#how` scroll the strip to that section. Without JavaScript the strip still scrolls and every panel is in the HTML.
- The strip is a labelled, keyboard-focusable region (arrow keys scroll it). Reduced-motion visitors get jumps instead of smooth gliding.
- FAQ structured data still includes FAQ sections that live in a rail.
- Reading the rails is one extra statement started in parallel with the homepage's other reads, and fail-soft: if the tables are missing the page is the normal vertical page. Pages without a published rail load no rail CSS or script.
- Renaming a section's key keeps its place in a rail and its banners. Deleting a section removes it from its rail; deleting a rail returns its sections to the vertical list.

## Technical
- Migration `0115_homepage_rails.sql` (two new tables, additive, idempotent).
- Routes (staff, audit-logged, same-origin): `POST /cms/homepage_rails/:id/items`, `POST /cms/homepage_sections/:id/rail`, `POST /cms/homepage_rails/:id/banners`. Permissions: `homepage_rails` / `homepage_sections` update. New staff roles need `homepage_rails` granted like any other CMS resource.
- New: `worker/home-rails.js`, `worker/repositories/home-rails.js`, `worker/views/pages/rail-panels.js`, `worker/views/pages/rail-client.js`, `public/templates/components/section-rail.html`, `public/static/css/rail.css`, `public/static/js/rail.js`, `test/home-rails.test.js`.
- Changed: `worker/public-site/home.js`, `worker/public-site/data.js`, `worker/public-site/render.js`, `worker/banner-slots.js`, `worker/cms.js` (save hook, rename and delete cleanup), `worker/cms-resources.js`, `worker/index.js`, `worker/views/layout.js`, `worker/views/pages/cms.js`, `worker/views/pages/banner-slots-panels.js` and `banner-slots-client.js` (banner card reused for rails), `public/templates/pages/home.html`, `public/templates/layout/base.html`, `test/admin-shell.test.js`.
