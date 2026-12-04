// =====================================================
// GEO SITE: pure helpers that apply the compiled rules (worker/geo-snapshot.js) to what the public pages are about to show.
// Every helper takes `geo` (see geoContext) first. With no `geo`, or none active, each one returns its input unchanged, so
// the site behaves exactly as before until staff set a rule.
// Overrides: one target per override (header | announce | hero | footer). The first published match by sort_order wins; a blank
// text field keeps the default's value; a link placement the override defines replaces the default placement. A matching override
// also wins over a restriction on the default element ("show THIS to country X instead").
// =====================================================
import { ruleAllows, ruleOf, describeRule } from "./geo-rules.js";

export const NO_GEO = Object.freeze({ active: false, reliable: true, snap: null, visitor: "", bucket: "", country: "" });
export const TARGETS = ["header", "announce", "hero", "footer"];
export const PLACEMENTS = { header: ["header", "header_cta"], footer: ["footer_platform", "footer_company", "footer_legal"] };

const on = (geo) => Boolean(geo && geo.active && geo.snap);
const ok = (geo, rule) => !rule || ruleAllows(rule, geo.country);
const filled = (v) => v !== undefined && v !== null && String(v).trim() !== "";

/** Default navigation links (rows with their id) a visitor's country may see. */
export function filterNav(geo, links) {
  return on(geo) ? links.filter((l) => ok(geo, geo.snap.nav.get(Number(l.id)))) : links;
}
/** Homepage section rows (with id) the visitor's country may see. */
export function filterSections(geo, rows) {
  return on(geo) ? rows.filter((r) => ok(geo, geo.snap.sectionsById.get(Number(r.id)))) : rows;
}
/** Anchor rows (section_key only): a link to a hidden section is hidden with it. */
export function filterAnchors(geo, rows) {
  return on(geo) ? rows.filter((r) => ok(geo, geo.snap.sectionsByKey.get(String(r.section_key)))) : rows;
}
export function pageAllowed(geo, slug) {
  return !on(geo) || ok(geo, geo.snap.pages.get(String(slug)));
}
/** The set of published page slugs without the ones restricted for this visitor (links to them then hide by themselves). */
export function allowedSlugs(geo, slugs) {
  return on(geo) ? new Set([...slugs].filter((s) => pageAllowed(geo, s))) : slugs;
}
export function adAllowed(geo, adId) {
  return !on(geo) || ok(geo, geo.snap.ads.get(Number(adId)));
}
/** Advertisements (rows with their id, in order) a visitor's country may see. */
export function allowedAds(geo, ads) {
  return on(geo) ? ads.filter((a) => adAllowed(geo, a.id)) : ads;
}

/**
 * The homepage banner for this visitor. Without an active rule: the first live advertisement, exactly as before. With rules: the first
 * live advertisement the visitor's country may see AND that still has something to show for it (a banner whose every slide is
 * restricted is skipped), so hiding one banner lets the next one take its place. At most `max` are tried (one read each).
 *   load(ad)   -> { slides, settings }      render({ ad, slides, settings }) -> html ("" = nothing to show)
 * -> { ad, html } or null. Never throws for a failed read of one banner: that banner is skipped.
 */
export async function pickBanner(geo, ads, { load, render, max = 4 }) {
  const list = ads || [];
  if (!on(geo)) {
    const ad = list[0];
    if (!ad) return null;
    const html = render({ ad, ...(await load(ad)) });
    return html ? { ad, html } : null;
  }
  for (const ad of allowedAds(geo, list).slice(0, max)) {
    let loaded = { slides: [], settings: {} };
    try { loaded = await load(ad); } catch (_) { /* one unreadable banner must not hide the next */ }
    const html = render({ ad, ...loaded });
    if (html) return { ad, html };
  }
  return null;
}

/** First published override of a target that matches the visitor's country, or null. */
export function pickOverride(geo, target) {
  if (!on(geo)) return null;
  return geo.snap.overrides.find((o) => o.target === target && o.status !== "draft" && ruleAllows(o.rule, geo.country)) || null;
}

/** Header and footer link lists with the matching overrides applied. Links must already have passed filterNav. */
export function applyOverrideLinks(geo, links) {
  if (!on(geo)) return links;
  let out = links;
  for (const target of ["header", "footer"]) {
    const o = pickOverride(geo, target);
    if (!o) continue;
    const allowed = PLACEMENTS[target];
    const mine = o.links.filter((l) => allowed.includes(l.placement));
    const defined = new Set(mine.map((l) => l.placement));
    if (!defined.size) continue;
    out = out.filter((l) => !defined.has(l.placement)).concat(mine.filter((l) => ruleAllows(l.rule, geo.country)).map((l) => ({ placement: l.placement, label: l.label, href: l.href, visible_when: l.visible_when || "always" })));
  }
  return out;
}

const OVERRIDE_SETTINGS = {
  hero: { hero_eyebrow: "hero_eyebrow", hero_title: "hero_title", hero_subtitle: "hero_subtitle", hero_cta_primary_label: "hero_cta_primary_label", hero_cta_primary_href: "hero_cta_primary_href", hero_cta_secondary_label: "hero_cta_secondary_label", hero_cta_secondary_href: "hero_cta_secondary_href", hero_background: "hero_background" },
  announce: { announce_text: "announce_text", announce_link_text: "announce_link_text", announce_url: "announce_url" },
  footer: { footer_text: "footer_text", footer_copyright: "footer_copyright", footer_note: "footer_note" }
};

/** Site settings as this visitor should see them: hero, announcement bar and footer text overridden or hidden. Returns a copy. */
export function applySettings(geo, settings) {
  if (!on(geo)) return settings;
  const out = { ...settings };
  for (const target of ["hero", "announce", "footer"]) {
    const o = pickOverride(geo, target);
    if (o) { for (const [col, key] of Object.entries(OVERRIDE_SETTINGS[target])) if (filled(o[col])) out[key] = o[col]; continue; }
    if (target === "hero" && !ok(geo, geo.snap.hero)) out.hero_title = ""; // no title = no hero
    if (target === "announce" && !ok(geo, geo.snap.announce)) out.announce_text = ""; // no text = no bar
  }
  return out;
}

/**
 * What a country sees: for the staff "check a country" card. `listed` is repositories/geo-rules.js listRuledElements().
 * -> [{ group, name, state: "shown" | "hidden" | "override", rule }]
 */
export function checkCountry(country, listed) {
  const c = String(country || "").trim().toUpperCase();
  const rows = [];
  const add = (group, name, allow, deny) => { const r = ruleOf(allow, deny); rows.push({ group, name, state: ruleAllows(r, c) ? "shown" : "hidden", rule: describeRule(r) }); };
  for (const x of listed.nav) add(`Link (${x.placement})`, x.name, x.geo_allow, x.geo_deny);
  for (const x of listed.sections) add("Homepage section", x.name, x.geo_allow, x.geo_deny);
  for (const x of listed.pages) add("Page", x.name, x.geo_allow, x.geo_deny);
  for (const x of listed.ads) add("Banner", x.name, x.geo_allow, x.geo_deny);
  for (const x of listed.slides) add("Banner slide", x.name, x.geo_allow, x.geo_deny);
  const s = listed.settings || {};
  if (s.hero_geo_allow || s.hero_geo_deny) add("Hero", "Homepage hero", s.hero_geo_allow, s.hero_geo_deny);
  if (s.announce_geo_allow || s.announce_geo_deny) add("Above-header bar", "Announcement bar", s.announce_geo_allow, s.announce_geo_deny);
  const seen = new Set();
  for (const o of [...listed.overrides].filter((x) => x.status === "published").sort((a, b) => a.sort_order - b.sort_order || a.id - b.id)) {
    const r = ruleOf(o.geo_allow, o.geo_deny);
    if (!ruleAllows(r, c) || seen.has(o.target)) continue;
    seen.add(o.target); rows.push({ group: "Override", name: `${o.name} (${o.target})`, state: "override", rule: describeRule(r) });
  }
  return rows;
}
