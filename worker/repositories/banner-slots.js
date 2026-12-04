// Banner slots (migration 0114): where each banner is shown. All SQL for them lives here.
const db = (env) => env.LUMMET_DB;
const parse = (s, d) => { try { const v = JSON.parse(s); return v && typeof v === "object" ? v : d; } catch (_) { return d; } };

/** Slots of live banners that could apply to a page of this type; the caller filters path scopes. */
export async function listLiveSlots(env, scopeKey, day) {
  const { results } = await db(env).prepare(`SELECT s.id AS slot_id, s.ad_id, s.location, s.target, s.scope, s.scope_value, s.width, s.sort_order,
      a.name, a.image_url, a.link_url, a.alt_text, t.settings_json
    FROM lummet_banner_slots s
    JOIN lummet_advertisements a ON a.id = s.ad_id
    LEFT JOIN lummet_ad_settings t ON t.ad_id = a.id
    WHERE a.status = 'active' AND (a.start_date IS NULL OR a.start_date <= ?) AND (a.end_date IS NULL OR a.end_date >= ?)
      AND (s.scope = 'all' OR s.scope = ? OR s.scope = 'path')
    ORDER BY s.sort_order, s.id`).bind(day, day, scopeKey).all();
  return (results || []).map((r) => ({ ...r, settings: parse(r.settings_json, {}) }));
}

/** Slides of several banners at once: Map<adId, slide[]> (same shape as repositories/ad-slider.js toSlide). */
export async function slidesForAds(env, ids) {
  const out = new Map();
  if (!ids.length) return out;
  const { results } = await db(env).prepare(`SELECT ad_id, slide_key, position, data_json, start_at, end_at FROM lummet_ad_slides WHERE ad_id IN (${ids.map(() => "?").join(",")}) ORDER BY ad_id, position, id`).bind(...ids).all();
  for (const r of results || []) {
    if (!out.has(r.ad_id)) out.set(r.ad_id, []);
    out.get(r.ad_id).push({ ...parse(r.data_json, {}), key: r.slide_key, position: r.position, start_at: r.start_at || "", end_at: r.end_at || "" });
  }
  return out;
}

export async function slotsOfAd(env, adId) {
  const { results } = await db(env).prepare("SELECT id, location, target, scope, scope_value, width, sort_order FROM lummet_banner_slots WHERE ad_id = ? ORDER BY sort_order, id").bind(adId).all();
  return results || [];
}

/** Replace every slot of one banner atomically. */
export async function replaceSlotsOfAd(env, adId, slots) {
  await db(env).batch([
    db(env).prepare("DELETE FROM lummet_banner_slots WHERE ad_id = ?").bind(adId),
    ...slots.map((s) => db(env).prepare("INSERT INTO lummet_banner_slots (ad_id, location, target, scope, scope_value, width, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(adId, s.location, s.target || "", s.scope, s.scope_value || "", s.width, s.sort_order || 0))
  ]);
}

/** Section slots for one homepage section: { section_before: adId|null, ... }. */
export async function slotsOfSection(env, sectionKey) {
  const { results } = await db(env).prepare("SELECT location, ad_id FROM lummet_banner_slots WHERE target = ? AND location IN ('section_before', 'section_after', 'section_background') ORDER BY sort_order, id").bind(sectionKey).all();
  const out = {};
  for (const r of results || []) if (!(r.location in out)) out[r.location] = r.ad_id;
  return out;
}

/** Set (or clear, with null) the banner above / below / behind one homepage section. Other slots of the same banner are untouched. */
export async function setSectionSlots(env, sectionKey, picks) {
  const stmts = [db(env).prepare("DELETE FROM lummet_banner_slots WHERE target = ? AND location IN ('section_before', 'section_after', 'section_background')").bind(sectionKey)];
  for (const [location, adId] of Object.entries(picks)) {
    if (adId) stmts.push(db(env).prepare("INSERT INTO lummet_banner_slots (ad_id, location, target, scope, scope_value, width, sort_order) VALUES (?, ?, ?, 'home', '', 'contained', 0)").bind(adId, location, sectionKey));
  }
  await db(env).batch(stmts);
}

/** For the pickers: every banner, newest first. */
export async function bannerChoices(env) {
  const { results } = await db(env).prepare("SELECT id, name, status FROM lummet_advertisements ORDER BY updated_at DESC, id DESC LIMIT 300").all();
  return results || [];
}
export async function adIdsThatExist(env, ids) {
  if (!ids.length) return new Set();
  const { results } = await db(env).prepare(`SELECT id FROM lummet_advertisements WHERE id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all();
  return new Set((results || []).map((r) => r.id));
}
export async function homepageSectionChoices(env) {
  const { results } = await db(env).prepare("SELECT section_key, title FROM lummet_homepage_sections ORDER BY sort_order, title").all();
  return (results || []).filter((r) => r.section_key);
}
export async function sectionExists(env, id) {
  return (await db(env).prepare("SELECT section_key FROM lummet_homepage_sections WHERE id = ?").bind(id).first())?.section_key || null;
}

/** A new, empty banner for quick-create from a picker. Draft: nothing is shown until staff add a picture and set it active. */
export async function createDraftBanner(env, name) {
  const row = await db(env).prepare("INSERT INTO lummet_advertisements (name, placement, status, sort_order) VALUES (?, 'slots', 'draft', 0) RETURNING id").bind(name).first();
  return row?.id || null;
}

export async function purgeSlotsOfAd(env, adId) {
  await db(env).prepare("DELETE FROM lummet_banner_slots WHERE ad_id = ?").bind(adId).run();
}
export async function purgeSlotsOfSection(env, sectionKey) {
  await db(env).prepare("DELETE FROM lummet_banner_slots WHERE target = ? AND location IN ('section_before', 'section_after', 'section_background')").bind(sectionKey).run();
}

// ---- banners on one specific page (exact path), set from the page's own editor ----------------------------------------------------
export const PAGE_LOCATIONS = ["above_header", "below_header", "above_footer"];
const inList = (xs) => xs.map(() => "?").join(",");

/** { above_header: adId, ... } for the slots that name exactly this path. */
export async function slotsOfPath(env, path) {
  const { results } = await db(env).prepare(`SELECT location, ad_id FROM lummet_banner_slots WHERE scope = 'path' AND scope_value = ? AND location IN (${inList(PAGE_LOCATIONS)}) ORDER BY sort_order, id`).bind(path, ...PAGE_LOCATIONS).all();
  const out = {};
  for (const r of results || []) if (!(r.location in out)) out[r.location] = r.ad_id;
  return out;
}
/** Set (or clear, with null) the banner above the header / below it / above the footer on exactly this path. Slots for other paths are untouched. */
export async function setPathSlots(env, path, picks) {
  const stmts = [db(env).prepare(`DELETE FROM lummet_banner_slots WHERE scope = 'path' AND scope_value = ? AND location IN (${inList(PAGE_LOCATIONS)})`).bind(path, ...PAGE_LOCATIONS)];
  for (const [location, adId] of Object.entries(picks)) if (adId && PAGE_LOCATIONS.includes(location)) stmts.push(db(env).prepare("INSERT INTO lummet_banner_slots (ad_id, location, target, scope, scope_value, width, sort_order) VALUES (?, ?, '', 'path', ?, 'contained', 0)").bind(adId, location, path));
  await db(env).batch(stmts);
}
/** A page's slug changed: its banners follow it. */
export async function renamePath(env, oldPath, newPath) {
  await db(env).prepare("UPDATE lummet_banner_slots SET scope_value = ? WHERE scope = 'path' AND scope_value = ?").bind(newPath, oldPath).run();
}
export async function purgePath(env, path) {
  await db(env).prepare("DELETE FROM lummet_banner_slots WHERE scope = 'path' AND scope_value = ?").bind(path).run();
}

// ---- usage, for the staff lists ---------------------------------------------------------------------------------------------------
/** Map<adId, number of places> */
export async function placesPerAd(env) {
  const { results } = await db(env).prepare("SELECT ad_id, COUNT(*) AS n FROM lummet_banner_slots GROUP BY ad_id").all();
  return new Map((results || []).map((r) => [r.ad_id, r.n]));
}
/** Map<section key or rail key, number of banners above / below / behind it> */
export async function bannersPerTarget(env) {
  const { results } = await db(env).prepare("SELECT target, COUNT(*) AS n FROM lummet_banner_slots WHERE target <> '' AND location IN ('section_before', 'section_after', 'section_background') GROUP BY target").all();
  return new Map((results || []).map((r) => [r.target, r.n]));
}
/** Map<exact path, number of banners> */
export async function bannersPerPath(env) {
  const { results } = await db(env).prepare("SELECT scope_value, COUNT(*) AS n FROM lummet_banner_slots WHERE scope = 'path' GROUP BY scope_value").all();
  return new Map((results || []).map((r) => [r.scope_value, r.n]));
}

/** The slug of a CMS record. `table` is always a table name from cms-resources.js (never request input). */
export async function slugOfRecord(env, table, id) {
  return (await db(env).prepare(`SELECT slug FROM ${table} WHERE id = ?`).bind(id).first())?.slug || "";
}
