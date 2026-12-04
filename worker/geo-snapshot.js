// =====================================================
// GEO SNAPSHOT: every country rule the public site needs, read in one fail-soft round trip and kept ~30 s per isolate.
//   * compileSnapshot(rows)   pure: rows from repositories/geo-rules.js -> lookups by id / key / slug + the countries any rule mentions.
//   * getSnapshot(env)        cached; "no such column/table" (migration 0121 not applied) means "no rules"; any other error serves the
//                             last good snapshot (stale-if-error); with none at all it answers { reliable: false } so the router
//                             renders without rules but never stores that page.
//   * geoContext(env, req)    the visitor's country, the cache bucket and the snapshot, in one object (`geo`) handed to the renderers.
//   * invalidateGeoSnapshot() forces the next read to reload (called after staff save a rule: instant in that isolate).
//   * snapshot.version        short fingerprint of every rule row; part of the page cache key, so a cached copy rendered under
//                             older rules can never be served after a rule changed (new rules = new keys).
// A site with no rules gets bucket "" everywhere: same cache keys and headers as before this feature existed.
// =====================================================
import { ruleOf, isOpenRule, countriesOf, visitorCountry, OTHER } from "./geo-rules.js";
import * as repo from "./repositories/geo-rules.js";

export const TTL_MS = 30 * 1000;
const MISSING = /no such (column|table)/i;

const rule = (row) => ruleOf(row?.geo_allow, row?.geo_deny);
const num = (v) => Number(v);

/** Pure. Short, stable fingerprint (FNV-1a, base 36) of the rule rows: any edit of a rule changes it. */
export function fingerprint(value) {
  const text = JSON.stringify(value) || "";
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36);
}

/** Pure. `rows` = the shape returned by repo.loadRuleRows(). Never throws on odd rows. */
export function compileSnapshot(rows = {}) {
  const r = { nav: [], sections: [], pages: [], ads: [], settings: {}, overrides: [], links: [], slides: [], ...rows };
  const snap = {
    nav: new Map(), sectionsById: new Map(), sectionsByKey: new Map(), pages: new Map(), ads: new Map(), slides: new Map(),
    hero: ruleOf(r.settings.hero_geo_allow, r.settings.hero_geo_deny),
    announce: ruleOf(r.settings.announce_geo_allow, r.settings.announce_geo_deny),
    overrides: [], countries: new Set(), empty: true, version: ""
  };
  for (const x of r.nav) snap.nav.set(num(x.id), rule(x));
  for (const x of r.sections) { const ru = rule(x); snap.sectionsById.set(num(x.id), ru); if (x.section_key) snap.sectionsByKey.set(String(x.section_key), ru); }
  for (const x of r.pages) snap.pages.set(String(x.slug), rule(x));
  for (const x of r.ads) snap.ads.set(num(x.id), rule(x));
  for (const x of r.slides) snap.slides.set(`${num(x.ad_id)}|${x.slide_key}`, rule(x));
  const byOverride = new Map();
  for (const l of r.links) { const k = num(l.override_id); if (!byOverride.has(k)) byOverride.set(k, []); byOverride.get(k).push({ ...l, rule: rule(l) }); }
  for (const o of r.overrides) snap.overrides.push({ ...o, id: num(o.id), rule: rule(o), links: byOverride.get(num(o.id)) || [] });
  const all = [snap.hero, snap.announce, ...snap.nav.values(), ...snap.sectionsById.values(), ...snap.pages.values(), ...snap.ads.values(), ...snap.slides.values(),
    ...snap.overrides.map((o) => o.rule), ...snap.overrides.flatMap((o) => o.links.map((l) => l.rule))];
  snap.countries = countriesOf(all);
  snap.empty = snap.overrides.length === 0 && all.every((x) => isOpenRule(x));
  snap.version = snap.empty ? "" : fingerprint(r);
  return snap;
}

export const EMPTY_SNAPSHOT = Object.freeze(compileSnapshot({}));

// One cache per deployment: keyed by the assets binding (stable per deployment, a fresh object per test env, the same key the router's
// last-good page memory uses), else by the database binding. A wrapped or re-created database handle therefore keeps the last good rules.
const stores = new WeakMap();
const fallbackStore = { at: 0, snap: null, inflight: null, gen: 0 };
function storeFor(env) {
  const owner = env && typeof env.ASSETS === "object" && env.ASSETS ? env.ASSETS : env && typeof env.LUMMET_DB === "object" && env.LUMMET_DB ? env.LUMMET_DB : null;
  if (!owner) return fallbackStore;
  let s = stores.get(owner);
  if (!s) { s = { at: 0, snap: null, inflight: null, gen: 0 }; stores.set(owner, s); }
  return s;
}
export function _resetGeoSnapshot(env) { const s = storeFor(env); s.at = 0; s.snap = null; s.inflight = null; }
/** Staff just saved something a rule may depend on: the next page render in this isolate reads the rules again (the last good copy
 *  is kept as the stale-if-error answer). Other isolates pick the change up within TTL_MS. Never throws. */
export function invalidateGeoSnapshot(env) { try { const s = storeFor(env); s.at = 0; s.gen += 1; } catch (_) { /* nothing cached */ } }

/** -> { snap, reliable }. Never throws. */
export async function getSnapshot(env, { now = Date.now() } = {}) {
  const s = storeFor(env);
  if (s.snap && now - s.at < TTL_MS) return { snap: s.snap, reliable: true };
  if (!s.inflight) {
    const gen = s.gen;
    s.inflight = (async () => {
      try {
        s.snap = compileSnapshot(await repo.loadRuleRows(env)); s.at = gen === s.gen ? now : 0; // saved while reading: read again next time
      } catch (err) {
        if (MISSING.test(String(err?.message || err))) { s.snap = EMPTY_SNAPSHOT; s.at = now; } // migration 0121 not applied: no rules
        else console.error(JSON.stringify({ at: "geo-snapshot", error: String(err?.message || err), stale: Boolean(s.snap) }));
      } finally { s.inflight = null; }
    })();
  }
  await s.inflight;
  return s.snap ? { snap: s.snap, reliable: true } : { snap: EMPTY_SNAPSHOT, reliable: false };
}

/** The cache bucket of a visitor: "" when no rule exists, else their country if some rule mentions it, else OTHER. */
export const bucketOf = (snap, country) => (!snap || snap.empty ? "" : snap.countries.has(country) ? country : OTHER);

/**
 * What the renderers receive as `geo`.
 *   active    some rule exists (the page depends on the visitor's country)
 *   reliable  false only when the rules could not be read at all: render without them, do not store the page
 *   country   the country to EVALUATE rules with: the bucket, so a copy cached for a bucket can never differ from a fresh render
 *   visitor   the real country (for display and diagnostics only)
 *   version   fingerprint of the rules (part of the cache key; "" when no rule exists)
 */
export async function geoContext(env, request) {
  const { snap, reliable } = await getSnapshot(env);
  const visitor = visitorCountry(request);
  const bucket = bucketOf(snap, visitor);
  return { active: !snap.empty, reliable, snap, visitor, bucket, country: bucket || visitor, version: snap.empty ? "" : snap.version };
}
