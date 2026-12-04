// Homepage rails (migration 0115): horizontal strips of homepage sections. All SQL for them lives here.
const db = (env) => env.LUMMET_DB;

/** Published rails with their sections' keys in order: [{ id, rail_key, title, ..., keys: [...] }], rails by sort order.
 *  One statement (one round trip): the homepage starts it alongside its other reads, so it adds no waiting. */
export async function loadPublishedRails(env, { includeId = 0 } = {}) {
  const { results } = await db(env).prepare(`SELECT r.id, r.rail_key, r.title, r.subtitle, r.panel_width, r.show_arrows, r.show_chips, r.position, r.sort_order, i.section_key
    FROM lummet_homepage_rails r LEFT JOIN lummet_homepage_rail_items i ON i.rail_id = r.id
    WHERE r.status = 'published' OR r.id = ? ORDER BY r.sort_order, r.id, i.position, i.section_key`).bind(Number(includeId) || 0).all(); // includeId: staff preview of one draft rail
  const rails = new Map();
  for (const row of results || []) {
    const { section_key, ...rail } = row;
    if (!rails.has(rail.id)) rails.set(rail.id, { ...rail, keys: [] });
    if (section_key) rails.get(rail.id).keys.push(section_key);
  }
  return [...rails.values()];
}

export async function railKeyOf(env, id) {
  return (await db(env).prepare("SELECT rail_key FROM lummet_homepage_rails WHERE id = ?").bind(id).first())?.rail_key || null;
}
/** A key is taken when a homepage section or another rail already uses it (the anchor ids must stay unique). */
export async function keyTaken(env, key) {
  return Boolean(await db(env).prepare("SELECT 1 AS ok FROM lummet_homepage_sections WHERE section_key = ? UNION ALL SELECT 1 FROM lummet_homepage_rails WHERE rail_key = ? LIMIT 1").bind(key, key).first());
}
export async function railChoices(env) {
  const { results } = await db(env).prepare("SELECT id, title, status FROM lummet_homepage_rails ORDER BY sort_order, id").all();
  return results || [];
}
export async function itemsOfRail(env, railId) {
  const { results } = await db(env).prepare("SELECT section_key FROM lummet_homepage_rail_items WHERE rail_id = ? ORDER BY position, section_key").bind(railId).all();
  return (results || []).map((r) => r.section_key);
}
/** Every section staff could put in a rail, with the rail it is in now (if any). */
export async function sectionsWithRail(env) {
  const { results } = await db(env).prepare(`SELECT s.section_key, s.title, s.kind, s.status, i.rail_id, r.title AS rail_title
    FROM lummet_homepage_sections s LEFT JOIN lummet_homepage_rail_items i ON i.section_key = s.section_key LEFT JOIN lummet_homepage_rails r ON r.id = i.rail_id
    WHERE s.section_key IS NOT NULL AND s.section_key <> '' ORDER BY s.sort_order, s.id`).all();
  return results || [];
}
export async function railOfSection(env, sectionKey) {
  return (await db(env).prepare("SELECT rail_id FROM lummet_homepage_rail_items WHERE section_key = ?").bind(sectionKey).first())?.rail_id || null;
}
export async function sectionKeyExists(env, key) {
  return Boolean(await db(env).prepare("SELECT 1 AS ok FROM lummet_homepage_sections WHERE section_key = ?").bind(key).first());
}
export async function sectionKeysThatExist(env, keys) {
  if (!keys.length) return new Set();
  const { results } = await db(env).prepare(`SELECT section_key FROM lummet_homepage_sections WHERE section_key IN (${keys.map(() => "?").join(",")})`).bind(...keys).all();
  return new Set((results || []).map((r) => r.section_key));
}
export async function railExists(env, id) {
  return Boolean(await db(env).prepare("SELECT 1 AS ok FROM lummet_homepage_rails WHERE id = ?").bind(id).first());
}

/** Replace the sections of one rail atomically. A section that was in another rail is moved (it can only be in one). */
export async function replaceItems(env, railId, keys) {
  await db(env).batch([
    db(env).prepare("DELETE FROM lummet_homepage_rail_items WHERE rail_id = ?").bind(railId),
    ...(keys.length ? [db(env).prepare(`DELETE FROM lummet_homepage_rail_items WHERE section_key IN (${keys.map(() => "?").join(",")})`).bind(...keys)] : []),
    ...keys.map((k, i) => db(env).prepare("INSERT INTO lummet_homepage_rail_items (rail_id, section_key, position) VALUES (?, ?, ?)").bind(railId, k, i))
  ]);
}
/** Put one section at the end of a rail, or take it out of any rail (railId null). */
export async function setSectionRail(env, sectionKey, railId) {
  const stmts = [db(env).prepare("DELETE FROM lummet_homepage_rail_items WHERE section_key = ?").bind(sectionKey)];
  if (railId) stmts.push(db(env).prepare("INSERT INTO lummet_homepage_rail_items (rail_id, section_key, position) SELECT ?, ?, COALESCE(MAX(position) + 1, 0) FROM lummet_homepage_rail_items WHERE rail_id = ?").bind(railId, sectionKey, railId));
  await db(env).batch(stmts);
}

/** A section's key was changed in the editor: its rail membership and its banners follow it. */
export async function renameSectionKey(env, oldKey, newKey) {
  await db(env).batch([
    db(env).prepare("UPDATE lummet_homepage_rail_items SET section_key = ? WHERE section_key = ?").bind(newKey, oldKey),
    db(env).prepare("UPDATE lummet_banner_slots SET target = ? WHERE target = ? AND location IN ('section_before', 'section_after', 'section_background')").bind(newKey, oldKey)
  ]);
}
export async function sectionKeyById(env, id) {
  return (await db(env).prepare("SELECT section_key FROM lummet_homepage_sections WHERE id = ?").bind(id).first())?.section_key || null;
}
export async function purgeRail(env, railId, railKey) {
  await db(env).batch([
    db(env).prepare("DELETE FROM lummet_homepage_rail_items WHERE rail_id = ?").bind(railId),
    db(env).prepare("DELETE FROM lummet_banner_slots WHERE target = ? AND location IN ('section_before', 'section_after', 'section_background')").bind(railKey)
  ]);
}
export async function purgeSectionFromRails(env, sectionKey) {
  await db(env).prepare("DELETE FROM lummet_homepage_rail_items WHERE section_key = ?").bind(sectionKey).run();
}

// ---- usage, for the staff lists ---------------------------------------------------------------------------------------------------
/** Map<section key, rail title> */
export async function railTitlesBySection(env) {
  const { results } = await db(env).prepare("SELECT i.section_key, r.title, r.status FROM lummet_homepage_rail_items i JOIN lummet_homepage_rails r ON r.id = i.rail_id").all();
  return new Map((results || []).map((r) => [r.section_key, r.status === "published" ? r.title : `${r.title} (draft)`]));
}
/** Map<rail id, number of sections> */
export async function sectionCountPerRail(env) {
  const { results } = await db(env).prepare("SELECT rail_id, COUNT(*) AS n FROM lummet_homepage_rail_items GROUP BY rail_id").all();
  return new Map((results || []).map((r) => [r.rail_id, r.n]));
}
export async function railKeysById(env) {
  const { results } = await db(env).prepare("SELECT id, rail_key FROM lummet_homepage_rails").all();
  return new Map((results || []).map((r) => [r.id, r.rail_key]));
}
