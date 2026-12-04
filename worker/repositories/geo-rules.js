// Geo-aware public site (migration 0121): every query for country rules and geo overrides lives here.
//   * loadRuleRows(env)      one round trip with every rule the public pages need (read by worker/geo-snapshot.js).
//   * staff functions        overrides, their links, "copy the current links", and the rows behind the "check a country" card.
// Public reads are retried like the rest of the public site (readWithRetry). A database without migration 0121 raises "no such
// column / table": the snapshot treats that as "no rules", so the site keeps serving exactly as before.
import { readWithRetry } from "./public-site.js";

const db = (env) => env.LUMMET_DB;
// D1 accepts an unbound statement in batch(); binding nothing explicitly keeps every statement in the same shape (and lets the SQLite test shim see it is a SELECT).
const unbound = (env, sql) => db(env).prepare(sql).bind();
const has = (col) => `(COALESCE(${col}_allow, '') != '' OR COALESCE(${col}_deny, '') != '')`;
const parse = (s, d) => { try { const v = JSON.parse(s); return v && typeof v === "object" ? v : d; } catch (_) { return d; } };

export const SETTING_KEYS = ["hero_geo_allow", "hero_geo_deny", "announce_geo_allow", "announce_geo_deny"];

const RULE_STATEMENTS = [
  `SELECT id, geo_allow, geo_deny FROM lummet_nav_links WHERE ${has("geo")}`,
  `SELECT id, section_key, geo_allow, geo_deny FROM lummet_homepage_sections WHERE ${has("geo")}`,
  `SELECT id, slug, geo_allow, geo_deny FROM lummet_pages WHERE ${has("geo")}`,
  `SELECT id, geo_allow, geo_deny FROM lummet_advertisements WHERE ${has("geo")}`,
  `SELECT key, value FROM lummet_site_settings WHERE key IN (${SETTING_KEYS.map((k) => `'${k}'`).join(", ")})`,
  `SELECT * FROM lummet_geo_overrides WHERE status = 'published' ORDER BY sort_order, id`,
  `SELECT l.* FROM lummet_geo_override_links l JOIN lummet_geo_overrides o ON o.id = l.override_id
     WHERE l.status = 'published' AND o.status = 'published' ORDER BY l.placement, l.sort_order, l.id`,
  `SELECT ad_id, slide_key, data_json FROM lummet_ad_slides WHERE data_json LIKE '%"geo_allow"%' OR data_json LIKE '%"geo_deny"%'`
];

/** Every rule the public pages need, in one D1 round trip. Rows only for elements that have a rule. */
export async function loadRuleRows(env) {
  const [nav, sections, pages, ads, settings, overrides, links, slides] = await readWithRetry("geo-rules", async () => {
    const res = await db(env).batch(RULE_STATEMENTS.map((sql) => unbound(env, sql)));
    if (!Array.isArray(res) || res.length !== RULE_STATEMENTS.length) throw new Error("D1 batch returned an unexpected number of results (geo rules)");
    return res.map((r) => (r && r.results) || []);
  }, { attempts: 2, timeoutMs: 2500 });
  const slideRules = [];
  for (const r of slides) {
    const d = parse(r.data_json, {});
    if (d.geo_allow || d.geo_deny) slideRules.push({ ad_id: r.ad_id, slide_key: r.slide_key, geo_allow: d.geo_allow || "", geo_deny: d.geo_deny || "" });
  }
  const setting = {};
  for (const r of settings) setting[r.key] = r.value || "";
  return { nav, sections, pages, ads, settings: setting, overrides, links, slides: slideRules };
}

// ---- staff: overrides ----------------------------------------------------------------------------------------------------

export async function targetOf(env, id) {
  const row = await db(env).prepare("SELECT target FROM lummet_geo_overrides WHERE id = ?").bind(id).first();
  return row ? row.target : null;
}

export async function linksOfOverride(env, id) {
  const { results } = await db(env).prepare("SELECT * FROM lummet_geo_override_links WHERE override_id = ? ORDER BY placement, sort_order, id").bind(id).all();
  return results || [];
}

/** Replace every link of one override atomically. `links`: validated rows from worker/geo-overrides.js. */
export async function replaceLinks(env, id, links) {
  await db(env).batch([
    db(env).prepare("DELETE FROM lummet_geo_override_links WHERE override_id = ?").bind(id),
    ...links.map((l) => db(env).prepare(
      `INSERT INTO lummet_geo_override_links (override_id, placement, label, href, visible_when, status, sort_order, geo_allow, geo_deny)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(id, l.placement, l.label, l.href, l.visible_when, l.status, l.sort_order, l.geo_allow || null, l.geo_deny || null)),
    db(env).prepare("UPDATE lummet_geo_overrides SET updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(id)
  ]);
}

/** The links visitors see today for some placements (published default links), in their stored order. */
export async function defaultLinks(env, placements) {
  if (!placements.length) return [];
  const { results } = await db(env).prepare(
    `SELECT placement, label, href, visible_when, status, sort_order, geo_allow, geo_deny FROM lummet_nav_links
     WHERE status = 'published' AND placement IN (${placements.map(() => "?").join(",")}) ORDER BY placement, sort_order, id`
  ).bind(...placements).all();
  return results || [];
}

export async function purgeLinks(env, id) {
  await db(env).prepare("DELETE FROM lummet_geo_override_links WHERE override_id = ?").bind(id).run();
}

// ---- staff: the "check a country" card -----------------------------------------------------------------------------------

/** Everything that has a rule, with a name staff recognise. */
export async function listRuledElements(env) {
  const [nav, sections, pages, ads, settings, overrides, slides] = await db(env).batch([
    unbound(env, `SELECT id, placement, label AS name, geo_allow, geo_deny FROM lummet_nav_links WHERE ${has("geo")} ORDER BY placement, sort_order`),
    unbound(env, `SELECT id, title AS name, geo_allow, geo_deny FROM lummet_homepage_sections WHERE ${has("geo")} ORDER BY sort_order`),
    unbound(env, `SELECT id, title AS name, geo_allow, geo_deny FROM lummet_pages WHERE ${has("geo")} ORDER BY title`),
    unbound(env, `SELECT id, name, geo_allow, geo_deny FROM lummet_advertisements WHERE ${has("geo")} ORDER BY name`),
    unbound(env, `SELECT key, value FROM lummet_site_settings WHERE key IN (${SETTING_KEYS.map((k) => `'${k}'`).join(", ")})`),
    unbound(env, "SELECT id, name, target, status, sort_order, geo_allow, geo_deny FROM lummet_geo_overrides ORDER BY target, sort_order, id"),
    unbound(env, `SELECT s.ad_id, s.slide_key, s.data_json, a.name AS ad_name FROM lummet_ad_slides s JOIN lummet_advertisements a ON a.id = s.ad_id
      WHERE s.data_json LIKE '%"geo_allow"%' OR s.data_json LIKE '%"geo_deny"%'`)
  ]);
  const setting = {};
  for (const r of settings.results || []) setting[r.key] = r.value || "";
  const slideRows = [];
  for (const r of slides.results || []) {
    const d = parse(r.data_json, {});
    if (d.geo_allow || d.geo_deny) slideRows.push({ name: `${r.ad_name}: ${d.title || d.alt || r.slide_key}`, geo_allow: d.geo_allow || "", geo_deny: d.geo_deny || "" });
  }
  return { nav: nav.results || [], sections: sections.results || [], pages: pages.results || [], ads: ads.results || [], settings: setting, overrides: overrides.results || [], slides: slideRows };
}
