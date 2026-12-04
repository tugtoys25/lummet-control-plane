// =====================================================
// BANNER SLOTS (lummet.com public site)
//
// A banner is an advertisement (see ad-slider.js). A slot says where one banner is shown. Staff manage slots from two places:
//   * the banner's own edit page ("Where it shows"): any location, any kind of page, or an exact path;
//   * a homepage section's edit page: pick (or quick-create) the banner above, below or behind that section.
// Public pages ask this module for everything their banners need in one fail-soft read (renderPage in public-site/render.js).
//
// Locations: above_header, below_header, above_footer (page-wide) · hero_background (homepage) · section_before / section_after /
// section_background (a homepage section, by its key). "Background" draws the banner behind the content as a quiet backdrop.
// SQL lives in repositories/banner-slots.js (and repositories/ad-slider.js for settings).
// =====================================================

import * as repo from "./repositories/banner-slots.js";
import { renderAdSlider, slidesOf, normalizeSettings } from "./ad-slider.js";
import { PAGE_ALIASES } from "./public-site/links.js";
import { NO_GEO, adAllowed } from "./geo-site.js";

export const LOCATIONS = {
  above_header: "Above the header (very top of the page)",
  below_header: "Below the header",
  above_footer: "Above the footer (end of the page content)",
  hero_background: "Behind the homepage hero",
  section_before: "Above a homepage section",
  section_after: "Below a homepage section",
  section_background: "Behind a homepage section"
};
export const SECTION_LOCATIONS = ["section_before", "section_after", "section_background"];
const HOME_ONLY = ["hero_background", ...SECTION_LOCATIONS];
export const SCOPES = {
  all: "Every page",
  home: "Homepage",
  page: "Every content page",
  insights: "Insights list",
  insight: "Every insight article",
  brands: "Brands list",
  brand: "Every brand page",
  updates: "Updates list",
  update: "Every update",
  pricing: "Pricing",
  partners: "Partners",
  trust: "Trust",
  path: "One exact page or section of the site (a path)"
};
export const WIDTHS = { contained: "Page width", full: "Full width" };

/** The page type a public template stands for (they share the names). */
export const scopeOf = (template) => (Object.hasOwn(SCOPES, template) && template !== "all" && template !== "path" ? template : "");

const PATH = /^\/[A-Za-z0-9/_.~-]{0,160}\*?$/;
export function pathMatches(pattern, path) {
  if (!PATH.test(pattern || "")) return false;
  return pattern.endsWith("*") ? path.startsWith(pattern.slice(0, -1)) : path === pattern;
}

/** Staff input -> { ok, errors, slots }. Unknown values are refused, not guessed. */
export function validateSlots(input) {
  const errors = []; const list = Array.isArray(input) ? input : [];
  if (list.length > 40) errors.push("At most 40 places per banner.");
  const slots = list.slice(0, 40).map((raw, i) => {
    const n = i + 1; const o = raw && typeof raw === "object" ? raw : {};
    const location = String(o.location || ""); let scope = String(o.scope || "all"); let scope_value = ""; let target = "";
    if (!Object.hasOwn(LOCATIONS, location)) { errors.push(`Place ${n}: choose where it shows.`); return null; }
    if (HOME_ONLY.includes(location)) scope = "home";
    if (!Object.hasOwn(SCOPES, scope)) { errors.push(`Place ${n}: choose which pages.`); return null; }
    if (scope === "path") {
      scope_value = String(o.scope_value || "").trim();
      if (!PATH.test(scope_value)) { errors.push(`Place ${n}: the path must start with / and may end with * (for example /insights/* ).`); return null; }
    }
    if (SECTION_LOCATIONS.includes(location)) {
      target = String(o.target || "").trim();
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(target)) { errors.push(`Place ${n}: choose the homepage section.`); return null; }
    }
    const width = Object.hasOwn(WIDTHS, o.width) ? o.width : "contained";
    const sort = Number(o.sort_order); const sort_order = Number.isFinite(sort) ? Math.min(999, Math.max(-999, Math.round(sort))) : 0;
    return { location, target, scope, scope_value, width, sort_order };
  });
  return { ok: errors.length === 0, errors, slots: slots.filter(Boolean) };
}

export const NO_BANNERS = Object.freeze({ has: false, page: { above_header: "", below_header: "", above_footer: "" }, hero_background: "", hero_tone: "", sections: {} });

const wrap = (html, slot) => (slot.width === "full" ? `<div class="banner-slot banner-slot--full">${html}</div>` : `<div class="container banner-slot">${html}</div>`);

/** Everything the page's banners need, as ready HTML. Never throws: a page always renders, with or without banners. */
export async function loadPageBanners(env, { template, path, now = new Date(), geo = NO_GEO }) {
  const out = { has: false, page: { above_header: "", below_header: "", above_footer: "" }, hero_background: "", hero_tone: "", sections: {} };
  try {
    const scopeKey = scopeOf(template);
    const day = now.toISOString().slice(0, 10);
    const country = geo.active ? geo.country : null; // geo-aware: a banner (or a slide of it) restricted for this visitor's country is left out
    const rows = (await repo.listLiveSlots(env, scopeKey, day)).filter((r) => (r.scope === "path" ? pathMatches(r.scope_value, path) : true)).filter((r) => adAllowed(geo, r.ad_id));
    if (!rows.length) return out;
    const slides = await repo.slidesForAds(env, [...new Set(rows.map((r) => r.ad_id))]);
    for (const r of rows) {
      const ad = { id: r.ad_id, name: r.name, image_url: r.image_url, link_url: r.link_url, alt_text: r.alt_text };
      const stored = slides.get(r.ad_id) || [];
      if (!slidesOf(ad, stored, now.getTime(), country).length) continue; // nothing usable to show
      const background = r.location === "hero_background" || r.location === "section_background";
      const html = renderAdSlider({ ad, slides: stored, settings: r.settings, now: now.getTime(), label: r.name, mode: background ? "background" : "inline", country });
      if (!html) continue;
      out.has = true;
      const tone = normalizeSettings(r.settings).bg_tone; // light: a faded picture behind the section's own (dark) text · dark: a darkened picture, section headings turn white
      const backdrop = `<div class="ad-bg ad-bg--${tone}">${html}</div>`;
      if (r.location === "hero_background") { out.hero_background += backdrop; out.hero_tone = `bg-tone-${tone}`; }
      else if (r.location in out.page) out.page[r.location] += wrap(html, r);
      else if (SECTION_LOCATIONS.includes(r.location)) {
        const sec = (out.sections[r.target] ||= { before: "", after: "", background: "", tone: "" });
        if (r.location === "section_before") sec.before += wrap(html, r); else if (r.location === "section_after") sec.after += wrap(html, r); else { sec.background += backdrop; sec.tone = `bg-tone-${tone}`; }
      }
    }
  } catch (err) {
    console.error(JSON.stringify({ at: "banner-slots", error: String(err?.message || err) })); // tables missing, database slow...: show the page without banners
    return { ...NO_BANNERS, page: { ...NO_BANNERS.page } };
  }
  return out;
}

/** Put each section's banners onto the objects the homepage template loops over (also the sections inside a horizontal rail). */
export function decorateSections(sections, banners) {
  const one = (s) => {
    const b = banners.sections[s.key];
    const out = b ? { ...s, banner_before: b.before, banner_after: b.after, banner_bg: b.background, banner_bg_class: b.tone || "bg-tone-light" } : s;
    return s.panels ? { ...out, panels: s.panels.map(one) } : out;
  };
  return (sections || []).map(one);
}

// ---- banners set from a page's own editor (pages, insights, updates, brands, authors) ----------------------------------------------
export const PAGE_LOCATION_LABELS = { above_header: "Above the header (very top of the page)", below_header: "Below the header", above_footer: "Above the footer (end of the page content)" };
const PAGE_PATHS = {
  pages: (slug) => (PAGE_ALIASES.has(slug) ? `/${slug}` : `/p/${slug}`),
  publications: (slug) => `/insights/${slug}`,
  updates: (slug) => `/updates/${slug}`,
  brands: (slug) => `/brands/${slug}`,
  authors: (slug) => `/authors/${slug}`
};
export const hasPageBanners = (resourceKey) => Object.hasOwn(PAGE_PATHS, resourceKey);
/** The public path of a CMS record ("" when it has none yet). The editor's banners are slots for exactly this path. */
export function pagePathFor(resourceKey, slug) {
  const s = String(slug ?? "");
  return hasPageBanners(resourceKey) && /^[A-Za-z0-9][A-Za-z0-9_.~-]{0,120}$/.test(s) ? PAGE_PATHS[resourceKey](s) : "";
}
