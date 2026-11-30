// =====================================================
// HOMEPAGE RAILS
//
// A rail is a horizontal, scroll-snapping strip that holds several homepage sections side by side instead of one under another,
// so a long homepage gets shorter. Staff choose which sections go in a rail and in what order (Content > Homepage rails, or from a
// section's own edit page). A rail takes effect only when published; until then every section stays where it was.
//
// Pure functions here; SQL is in repositories/home-rails.js; the strip's HTML is public/templates/components/section-rail.html and
// its behaviour public/static/js/rail.js.
// =====================================================

export const PANEL_WIDTHS = { full: "Full width (one section at a time)", wide: "Wide (the next one peeks in)", half: "Half (two side by side on large screens)", third: "Third (three side by side on large screens)" };
export const POSITIONS = { first_member: "Where its first section was", by_order: "By the sort order number below" };
const RESERVED = new Set(["hero", "plans", "top", "main", "content"]);

/** A rail key is an anchor id: lowercase letters, digits and dashes. */
export const normalizeRailKey = (v) => String(v ?? "").toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);

/** Staff input for the sections of a rail -> { ok, errors, keys } (order kept, duplicates dropped, at most 24). */
export function validateRailItems(input) {
  const errors = []; const raw = Array.isArray(input) ? input : [];
  if (raw.length > 24) errors.push("At most 24 sections in one rail.");
  const keys = [];
  for (const k of raw.slice(0, 24)) {
    const key = String(k ?? "");
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(key)) { errors.push("One of the sections is not valid. Reload the page."); continue; }
    if (!keys.includes(key)) keys.push(key);
  }
  return { ok: errors.length === 0, errors, keys };
}

/**
 * Run before a rail is saved from the generic form. Staff never type the rail key: it is made from the title when the rail is created
 * (title "More to read" -> more-to-read; a number is added if that anchor is taken) and never changes afterwards, so links and the banners
 * placed around the rail keep working when the title is edited. `existingKey` is the key of the rail being edited (none when creating);
 * `taken(key)` says whether a key is already used by a homepage section, another rail, or the page itself.
 */
export async function prepareRailValues(values, { existingKey = "", taken }) {
  values.title = String(values.title ?? "").trim();
  if (!values.title) return { ok: false, status: 422, error: "validation_error", message: "Title is required." };
  if (existingKey) values.rail_key = existingKey;
  else {
    const base = normalizeRailKey(values.title) || "rail";
    let key = base;
    for (let n = 2; RESERVED.has(key) || await taken(key); n++) { key = `${base.slice(0, 44)}-${n}`; if (n > 99) return { ok: false, status: 422, error: "validation_error", message: "Could not make a unique anchor from this title. Change the title slightly." }; }
    values.rail_key = key;
  }
  if (!Object.hasOwn(PANEL_WIDTHS, values.panel_width)) values.panel_width = "wide";
  if (!Object.hasOwn(POSITIONS, values.position)) values.position = "first_member";
  for (const f of ["show_arrows", "show_chips"]) if (values[f] !== "no") values[f] = "yes";
  if (values.status !== "published") values.status = "draft";
  return { ok: true };
}

const label = (s) => String(s.title || s.eyebrow || s.key || "").slice(0, 60);

/**
 * Compose the homepage's block list. `sections` is the finished vertical list; `rails` the published rails (repositories/home-rails.js);
 * `sortOf` maps a section key to its sort order. A rail needs at least one of its sections to be on the page (live); sections that are
 * not (unpublished, emptied, dropped by the liveness pass) are simply not in the strip. With no rails the list is returned untouched.
 */
export function applyRails(sections, rails, sortOf = new Map()) {
  if (!rails?.length) return sections;
  const byKey = new Map(sections.map((s) => [s.key, s]));
  const used = new Set(); const blocks = [];
  for (const rail of rails) {
    const panels = rail.keys.map((k) => byKey.get(k)).filter((s) => s && !used.has(s.key));
    if (!panels.length) continue;
    panels.forEach((p) => used.add(p.key));
    const key = byKey.has(rail.rail_key) ? `rail-${rail.rail_key}` : rail.rail_key; // never clash with a section's anchor
    blocks.push({
      rail, firstAt: Math.min(...panels.map((p) => sections.indexOf(p))),
      block: { key, kind: "rail", is_rail: true, bg: "default", title: rail.title, eyebrow: rail.subtitle || "", body_html: "", panels,
        panel_class: `rail-w-${Object.hasOwn(PANEL_WIDTHS, rail.panel_width) ? rail.panel_width : "wide"}`,
        show_arrows: rail.show_arrows !== "no", show_chips: rail.show_chips !== "no" && panels.length > 1,
        chips: panels.map((p, i) => ({ index: i, label: label(p) })) }
    });
  }
  const out = [];
  const firstMember = new Map(blocks.filter((b) => b.rail.position !== "by_order").map((b) => [b.firstAt, b]));
  sections.forEach((s, i) => {
    if (firstMember.has(i)) out.push(firstMember.get(i).block);
    if (!used.has(s.key)) out.push(s);
  });
  // rails placed by sort order go before the first block whose own sort order is higher (blocks without one inherit the previous one's)
  let prev = -Infinity; const eff = out.map((b) => { const v = sortOf.get(b.key); if (Number.isFinite(v)) prev = v; else if (b.is_rail) { const first = b.panels && sortOf.get(b.panels[0].key); if (Number.isFinite(first)) prev = first; } return prev; });
  for (const { rail, block } of blocks.filter((b) => b.rail.position === "by_order")) {
    let at = eff.findIndex((v) => v > Number(rail.sort_order));
    if (at < 0) at = out.length;
    out.splice(at, 0, block); eff.splice(at, 0, Number(rail.sort_order));
  }
  return out;
}
