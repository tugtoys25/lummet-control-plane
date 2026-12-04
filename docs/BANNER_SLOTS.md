# Banner slots: one reusable banner, shown wherever staff choose

A **banner** is an advertisement (Content > Advertisements) with slides, settings and numbers (see `AD_SLIDER.md`). A **slot** says where one banner is shown. A banner can have many slots and can be reused anywhere; only banners with status **active**, inside their dates, with at least one usable picture are shown.

## Where banners can go
| Place | What it does |
|---|---|
| Above the header | very top of the page, above the announcement bar and header |
| Below the header | directly under the header, before the page content |
| Above the footer | end of the page content |
| Behind the homepage hero | a quiet backdrop (picture only, not a link, no text) behind the hero |
| Above / below / behind a homepage section | by section key; "behind" is the same backdrop treatment |

Each place can be limited to **one kind of page** (every page, homepage, content pages, insights list, insight articles, brands, brand pages, updates, update pages, pricing, partners, trust) or to **a path**: `/pricing` (exact) or `/insights/*` (everything below). Page-wide places also have a width (page width or full width) and an order (lower first).

## How staff use it
- **From the banner:** edit the advertisement, then **Where it shows**: add places, choose location, section, pages or path, width and order, **Save places**.
- **From a homepage section:** edit the section, then **Banners around this section**: pick an existing banner, or choose **Create a new banner...** (it is created as a draft; open it, add a picture, set it active), for above, below and behind; **Save banners for this section**.
- **From a page's own editor:** edit a content page, an insight, an update, a brand or an author: the **Banners on this page** card picks (or quick-creates) the banner above the header, below it, and above the footer, for exactly that page. These are slots for that page's path (`/insights/<slug>` etc.) and follow the page if its slug changes; deleting the page removes them.
- **Usage at a glance:** the Advertisements list shows where each banner is placed ("2 places", "Not placed yet"), the Homepage sections list shows the rail and banners of each section, the Homepage rails list shows how many sections each holds, and the lists of pages, insights, updates, brands and authors show how many banners each carries.
- Placement field of an advertisement: **Wherever I place it** (reusable) or **Classic: homepage, under the hero** (the old single placement, unchanged and still shown once).

## Behaviour and safety
- One fail-soft read per page (1.5 s limit): if the tables are missing or the database is slow the page renders without banners. Pages without any slot load no banner CSS or script.
- Backdrops are decorative: `aria-hidden`, no links, no controls. Each banner has a setting **When used behind a section or the hero**: *Lighten* (default: the picture is faded and the section keeps its normal dark text) or *Darken* (the picture is darkened and headings that sit directly on it turn white; cards, buttons and panels keep their own colours).; they still rotate (not for visitors who ask for reduced motion) and are counted.
- Routes (staff, audit-logged, same-origin): `POST /cms/advertisements/:id/slots`, `POST /cms/homepage_sections/:id/banners`, `POST /cms/advertisements/quick`. Permissions: advertisements update / create, homepage_sections update.
- Deleting a banner deletes its places; deleting a section removes the banners around it. Changing a section's key unlinks its banners (the editor says so).
- Migration `0114_banner_slots.sql` (additive, idempotent). It also moves the old placements homepage_hero / homepage_sidebar / homepage_footer to "slots": they were selectable but never drawn anywhere, so nothing changes on the site.

## Files
New: `worker/banner-slots.js`, `worker/repositories/banner-slots.js`, `worker/views/pages/banner-slots-panels.js`, `worker/views/pages/banner-slots-client.js`, `migrations/0114_banner_slots.sql`, `test/banner-slots.test.js`.
Changed: `worker/public-site/render.js`, `public/templates/layout/base.html`, `public/templates/pages/home.html`, `worker/ad-slider.js` (background mode), `public/static/css/ad-slider.css`, `public/static/js/ad-slider.js`, `worker/index.js`, `worker/cms.js`, `worker/cms-resources.js`, `worker/views/pages/cms.js`, `worker/views/pages/ad-slider-panel.js`.
