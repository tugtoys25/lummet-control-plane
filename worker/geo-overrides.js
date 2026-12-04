// =====================================================
// GEO OVERRIDES (staff side): validation and orchestration for the "Geo overrides" screen. SQL lives in repositories/geo-rules.js.
// An override is a copy of the header links, the above-header bar, the hero or the footer that visitors from chosen countries see
// instead of the default. One target per override; the target is locked after creation. A blank text field keeps the default's
// value; a link placement the override defines replaces the default placement. Link rows use exactly the format of Navigation links
// (placement, label, link, show-when, status, order) plus optional country rules of their own.
// =====================================================
import { parseCountryList, countryListError, formatCountryList } from "./geo-rules.js";
import { TARGETS, PLACEMENTS, checkCountry } from "./geo-site.js";
import * as repo from "./repositories/geo-rules.js";
import { invalidateGeoSnapshot } from "./geo-snapshot.js";

export const TARGET_LABELS = {
  header: "Header links (menu and buttons)",
  announce: "Bar above the header",
  hero: "Homepage hero",
  footer: "Footer (links and text)"
};
export const TARGET_COLUMNS = {
  header: [],
  announce: ["announce_text", "announce_link_text", "announce_url"],
  hero: ["hero_eyebrow", "hero_title", "hero_subtitle", "hero_cta_primary_label", "hero_cta_primary_href", "hero_cta_secondary_label", "hero_cta_secondary_href", "hero_background"],
  footer: ["footer_text", "footer_copyright", "footer_note"]
};
const ALL_COLUMNS = Object.values(TARGET_COLUMNS).flat();
export const PLACEMENT_LABELS = { header: "Header menu", header_cta: "Header buttons", footer_platform: "Footer: Platform column", footer_company: "Footer: Company column", footer_legal: "Footer: bottom bar (legal)" };
export const SHOW_WHEN = ["always", "has_brands", "has_updates", "has_publications", "has_partners", "has_faq", "has_contact"];
export const MAX_LINKS = 60;

const LINK = /^(?:\/(?!\/)[^\s]*|#[\w-]+|https:\/\/[^\s]+|mailto:[^\s]+)$/i;
const SHOW_WHEN_OK = (v) => SHOW_WHEN.includes(v) || /^(page|form):[a-z0-9][a-z0-9-]{0,63}$/i.test(v);

/**
 * Normalises one override before it is saved (config.beforeSave === "geo_override"). `values` is changed in place.
 * Creation: the target must be one of TARGETS. Update: the stored target wins (it is locked). Text fields of other targets are cleared.
 * "Show this version in" must name at least one country; groups such as @EU are expanded by the field itself.
 */
export async function prepareOverrideValues(env, values, id = null) {
  let target = String(values.target || "");
  if (id) {
    const stored = await repo.targetOf(env, id);
    if (!stored) return { ok: false, status: 404, error: "not_found", message: "Not found." };
    target = stored;
  }
  if (!TARGETS.includes(target)) return { ok: false, status: 422, error: "validation_error", message: "Choose what this override replaces." };
  values.target = target;
  if (!parseCountryList(values.geo_allow).codes.length) return { ok: false, status: 422, error: "validation_error", message: "Name at least one country in “Show this version in” (for example DE, AT or @EU)." };
  const keep = new Set(TARGET_COLUMNS[target]);
  for (const col of ALL_COLUMNS) if (!keep.has(col) && col in values) values[col] = null;
  if (target === "hero" && !String(values.hero_title || "").trim() && !String(values.hero_subtitle || "").trim() && !String(values.hero_eyebrow || "").trim() && !String(values.hero_cta_primary_label || "").trim() && !String(values.hero_cta_secondary_label || "").trim() && !String(values.hero_background || "").trim()) {
    return { ok: false, status: 422, error: "validation_error", message: "Fill at least one hero field; blank fields keep the default hero." };
  }
  return { ok: true };
}

/** Link-rows form -> { ok, errors, links }. Fields: count, then l<i>_placement|label|href|show|status|sort|allow|deny. A row with no label and no link is ignored. */
export function parseLinkForm(form, target) {
  const errors = []; const links = [];
  const allowed = PLACEMENTS[target];
  if (!allowed) return { ok: false, errors: ["This override has no links (header and footer overrides do)."], links };
  const count = Math.min(200, Math.max(0, Math.floor(Number(form?.count)) || 0));
  for (let i = 0; i < count; i++) {
    const f = (k) => String(form?.[`l${i}_${k}`] ?? "").trim();
    const label = f("label"), href = f("href");
    if (!label && !href) continue;
    const row = links.length + 1;
    const placement = f("placement");
    if (!allowed.includes(placement)) { errors.push(`Link ${row}: choose where it goes.`); continue; }
    if (!label || label.length > 80) { errors.push(`Link ${row}: the label is required (80 characters at most).`); continue; }
    if (!href || href.length > 2048 || !LINK.test(href)) { errors.push(`Link ${row} (${label}): the link must be /path, /#section, https:// or mailto:.`); continue; }
    const show = f("show") || "always";
    if (!SHOW_WHEN_OK(show)) { errors.push(`Link ${row} (${label}): unknown “Show when” value.`); continue; }
    const status = f("status") === "draft" ? "draft" : "published";
    const sortRaw = f("sort"); const sort = sortRaw === "" ? (i + 1) * 10 : Number(sortRaw);
    if (!Number.isFinite(sort)) { errors.push(`Link ${row} (${label}): the order must be a number.`); continue; }
    const out = { placement, label, href, visible_when: show, status, sort_order: Math.round(sort), geo_allow: "", geo_deny: "" };
    for (const [k, name] of [["allow", "Only show in"], ["deny", "Never show in"]]) {
      const bad = countryListError(`Link ${row} (${label}) · ${name}`, f(k));
      if (bad) errors.push(bad); else out[`geo_${k}`] = formatCountryList(parseCountryList(f(k)).codes);
    }
    links.push(out);
  }
  if (links.length > MAX_LINKS) errors.push(`At most ${MAX_LINKS} links per override.`);
  return { ok: errors.length === 0, errors, links };
}

export async function saveLinks(env, id, form) {
  const target = await repo.targetOf(env, id);
  if (!target) return { ok: false, status: 404, errors: ["Not found."] };
  const parsed = parseLinkForm(form, target);
  if (!parsed.ok) return { ok: false, status: 422, errors: parsed.errors };
  await repo.replaceLinks(env, id, parsed.links);
  invalidateGeoSnapshot(env);
  return { ok: true, count: parsed.links.length };
}

/** "Copy current links": the published default links of every placement this override has no links for yet. Existing override links are kept. */
export async function copyCurrentLinks(env, id) {
  const target = await repo.targetOf(env, id);
  if (!target) return { ok: false, status: 404, error: "not_found" };
  const placements = PLACEMENTS[target];
  if (!placements) return { ok: false, status: 422, error: "no_links" };
  const have = await repo.linksOfOverride(env, id);
  const taken = new Set(have.map((l) => l.placement));
  const fresh = await repo.defaultLinks(env, placements.filter((p) => !taken.has(p)));
  if (!fresh.length) return { ok: true, copied: 0 };
  const keep = have.map((l) => ({ placement: l.placement, label: l.label, href: l.href, visible_when: l.visible_when, status: l.status, sort_order: l.sort_order, geo_allow: l.geo_allow, geo_deny: l.geo_deny }));
  const copies = fresh.map((l) => ({ placement: l.placement, label: l.label, href: l.href, visible_when: l.visible_when || "always", status: "published", sort_order: l.sort_order, geo_allow: l.geo_allow || "", geo_deny: l.geo_deny || "" }));
  await repo.replaceLinks(env, id, [...keep, ...copies]);
  invalidateGeoSnapshot(env);
  return { ok: true, copied: copies.length };
}

/** The "check a country" card: what a visitor from `input` sees, element by element. */
export async function checkCountryCard(env, input) {
  const parsed = parseCountryList(input);
  if (!parsed.ok || parsed.codes.length !== 1) return { ok: false, error: "Enter one country code, for example DE." };
  const listed = await repo.listRuledElements(env);
  return { ok: true, country: parsed.codes[0], rows: checkCountry(parsed.codes[0], listed) };
}
