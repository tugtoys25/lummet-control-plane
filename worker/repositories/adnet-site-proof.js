// Partner Ads: SQL for site ownership proof and the live snippet's landing counts (ADS_DB).
import { auditStatement } from "./adnet.js";

const rows = async (stmt) => (await stmt.all()).results || [];
const one = (stmt) => stmt.first();
const changed = (r) => Number(r?.meta?.changes || 0);
export const MAX_PATHS_PER_DAY = 25;

/** Gives the site its proof token and public key once (a repeat or a race keeps the first ones). Returns { proof_token, public_key } or null for an unknown site. */
export async function ensureKeys(db, siteId, make) {
  const cur = await one(db.prepare(`SELECT proof_token, public_key FROM adnet_sites WHERE id = ?`).bind(siteId));
  if (!cur) return null;
  if (cur.proof_token && cur.public_key) return cur;
  const { token, publicKey } = make();
  await db.prepare(`UPDATE adnet_sites SET proof_token = COALESCE(proof_token, ?), public_key = COALESCE(public_key, ?) WHERE id = ?`).bind(token, publicKey, siteId).run();
  return one(db.prepare(`SELECT proof_token, public_key FROM adnet_sites WHERE id = ?`).bind(siteId));
}
/** A new token: the old DNS record, file and meta tag stop working, so their results and the verified stamp are cleared. The public key stays (the snippet keeps working). */
export async function rotateToken(db, siteId, token, a) {
  await db.batch([
    db.prepare(`UPDATE adnet_sites SET proof_token = ?, proof_verified_at = NULL, proof_method = NULL WHERE id = ?`).bind(token, siteId),
    db.prepare(`DELETE FROM adnet_site_proofs WHERE site_id = ? AND method IN ('dns_txt', 'html_file', 'meta_tag')`).bind(siteId),
    auditStatement(db, { actorType: "staff", actorId: a.actorId, action: "site.proof_token_rotated", entityType: "site", entityId: siteId, requestId: a.requestId })
  ]);
}
export const listProofs = (db, siteId) => rows(db.prepare(`SELECT method, status, detail, checked_at, passed_at, fail_streak FROM adnet_site_proofs WHERE site_id = ?`).bind(siteId));
/**
 * Stores the latest result for one method. passed_at keeps the time of the FIRST pass (a later failure does not erase that the method once worked, so a re-check keeps
 * watching it), fail_streak counts failures in a row. A pass also stamps the site the first time (and remembers how) and clears "proof lost".
 * Returns true when this is a NEW pass (so staff are told once).
 */
export async function saveProof(db, siteId, method, status, detail) {
  const before = await one(db.prepare(`SELECT status FROM adnet_site_proofs WHERE site_id = ? AND method = ?`).bind(siteId, method));
  const passed = status === "passed";
  await db.batch([
    db.prepare(`INSERT INTO adnet_site_proofs (site_id, method, status, detail, checked_at, passed_at, fail_streak) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, ${passed ? "CURRENT_TIMESTAMP" : "NULL"}, ${passed ? 0 : 1})
      ON CONFLICT(site_id, method) DO UPDATE SET status = excluded.status, detail = excluded.detail, checked_at = CURRENT_TIMESTAMP,
        passed_at = CASE WHEN excluded.status = 'passed' THEN COALESCE(adnet_site_proofs.passed_at, CURRENT_TIMESTAMP) ELSE adnet_site_proofs.passed_at END,
        fail_streak = CASE WHEN excluded.status = 'passed' THEN 0 ELSE adnet_site_proofs.fail_streak + 1 END`).bind(siteId, method, status, String(detail || "").slice(0, 200)),
    // The verified stamp is for the methods that always count. The live snippet only counts under one policy, so it is stamped by stampVerified once the policy says so.
    ...(passed && method !== "snippet" ? [db.prepare(`UPDATE adnet_sites SET proof_verified_at = COALESCE(proof_verified_at, CURRENT_TIMESTAMP), proof_method = COALESCE(proof_method, ?), proof_lost_at = NULL WHERE id = ?`).bind(method, siteId)] : [])
  ]);
  return passed && (!before || before.status !== "passed");
}
export const siteByPublicKey = (db, key) => one(db.prepare(`SELECT id, host, status, tenant_id, (SELECT status FROM adnet_site_proofs WHERE site_id = adnet_sites.id AND method = 'snippet') AS snippet_status FROM adnet_sites WHERE public_key = ?`).bind(key));

/** Counts one landing. Only the first MAX_PATHS_PER_DAY different paths of a site are kept per day, so nobody can fill the table with made-up paths. */
export async function recordLanding(db, siteId, day, path) {
  const up = await db.prepare(`UPDATE adnet_site_landings SET hits = hits + 1 WHERE site_id = ? AND day = ? AND path = ?`).bind(siteId, day, path).run();
  if (changed(up) === 1) return true;
  const ins = await db.prepare(`INSERT INTO adnet_site_landings (site_id, day, path, hits) SELECT ?, ?, ?, 1 WHERE (SELECT COUNT(*) FROM adnet_site_landings WHERE site_id = ? AND day = ?) < ?`).bind(siteId, day, path, siteId, day, MAX_PATHS_PER_DAY).run();
  return changed(ins) === 1;
}
export async function landingSummary(db, siteId) {
  const r = await one(db.prepare(`SELECT COALESCE(SUM(hits), 0) AS hits, COUNT(DISTINCT path) AS paths, MAX(day) AS last_day FROM adnet_site_landings WHERE site_id = ? AND day >= date('now', '-7 days')`).bind(siteId));
  return { hits: Number(r?.hits || 0), paths: Number(r?.paths || 0), lastDay: r?.last_day || null };
}
export const pruneLandings = (db) => db.prepare(`DELETE FROM adnet_site_landings WHERE day < date('now', '-90 days')`).run();

/** Staff approved a site without a passing proof. */
export const recordOverride = (db, siteId, reason, a) => db.batch([
  db.prepare(`UPDATE adnet_sites SET proof_override_reason = ? WHERE id = ?`).bind(reason, siteId),
  auditStatement(db, { actorType: "staff", actorId: a.actorId, action: "site.proof_overridden", entityType: "site", entityId: siteId, reason, requestId: a.requestId })
]);

// ---------- the daily re-check: a site we do not host must keep proving it, or a removed record quietly stops meaning anything
export const RECHECK_AFTER_HOURS = 20;
export const LOST_AFTER_FAILURES = 3;
/** Methods that once passed on an approved site we do not host and are due again (not checked for 20 hours), oldest first. The snippet is not re-checked here: it reports by itself. */
export const recheckDue = (db, limit) => rows(db.prepare(`SELECT p.site_id, s.host, s.name, p.method FROM adnet_site_proofs p JOIN adnet_sites s ON s.id = p.site_id
  WHERE s.status = 'approved' AND s.tenant_id IS NULL AND p.method IN ('dns_txt', 'html_file', 'meta_tag') AND p.passed_at IS NOT NULL AND p.checked_at <= datetime('now', '-${RECHECK_AFTER_HOURS} hours')
  ORDER BY p.checked_at, p.site_id LIMIT ?`).bind(limit));
/** True when no counting method (DNS, file, meta) is still passing and at least one has failed LOST_AFTER_FAILURES times in a row. */
export async function proofLost(db, siteId) {
  const r = await one(db.prepare(`SELECT SUM(CASE WHEN status = 'passed' THEN 1 ELSE 0 END) AS ok, MAX(CASE WHEN passed_at IS NOT NULL THEN fail_streak ELSE 0 END) AS worst FROM adnet_site_proofs WHERE site_id = ? AND method IN ('dns_txt', 'html_file', 'meta_tag')`).bind(siteId));
  return Number(r?.ok || 0) === 0 && Number(r?.worst || 0) >= LOST_AFTER_FAILURES;
}
/** Stamps "proof lost" once (returns true the first time, so staff are told once). */
export async function markProofLost(db, siteId) { const r = await db.prepare(`UPDATE adnet_sites SET proof_lost_at = CURRENT_TIMESTAMP WHERE id = ? AND proof_lost_at IS NULL`).bind(siteId).run(); return changed(r) === 1; }
/** The site is switched off by the system because its proof is gone (site_proof_recheck_action = disable). Guarded: only an approved site, and the audit row is written only if the change is. */
export async function disableForLostProof(db, siteId) {
  const r = await db.batch([
    db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, old_value, new_value, reason) SELECT 'system', 'proof-recheck', 'site.disabled', 'site', ?, 'approved', 'disabled', 'Ownership proof is gone (three daily re-checks failed)' WHERE (SELECT status FROM adnet_sites WHERE id = ?) = 'approved'`).bind(siteId, siteId),
    db.prepare(`UPDATE adnet_sites SET status = 'disabled' WHERE id = ? AND status = 'approved'`).bind(siteId)
  ]);
  return changed(r[1]) === 1;
}

// ---------- sites added by a partner who needs promotion
export const SITE_STATES = ["pending", "approved", "disabled"];
export const countOwnedSites = async (db, partnerId) => Number((await one(db.prepare(`SELECT COUNT(*) AS n FROM adnet_sites WHERE owner_partner_id = ? AND merged_into IS NULL`).bind(partnerId)))?.n || 0);
export const listOwnedSites = (db, partnerId) => rows(db.prepare(`SELECT id, name, host, status, merged_into, proof_verified_at, proof_method, proof_lost_at, created_at FROM adnet_sites WHERE owner_partner_id = ? ORDER BY created_at DESC LIMIT 100`).bind(partnerId));
export const getOwnedSite = (db, partnerId, siteId) => one(db.prepare(`SELECT * FROM adnet_sites WHERE id = ? AND owner_partner_id = ?`).bind(siteId, partnerId));
/** A partner adds a site. Returns false when the address is already taken (any partner, any staff entry) or the partner is at the limit. The limit is checked in the same statement, so two quick posts cannot both pass it. */
export async function createOwnedSite(db, { id, partnerId, name, host, limit }) {
  try {
    const r = await db.batch([
      db.prepare(`INSERT INTO adnet_sites (id, name, host, owner_partner_id) SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM adnet_sites WHERE owner_partner_id = ? AND merged_into IS NULL) < ?`).bind(id, name, host, partnerId, partnerId, limit),
      db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, new_value) SELECT 'partner', ?, 'site.create_by_partner', 'site', ?, ? WHERE EXISTS (SELECT 1 FROM adnet_sites WHERE id = ?)`).bind(partnerId, id, host, id)
    ]);
    return changed(r[0]) === 1 ? "created" : "limit";
  } catch (e) { if (/unique|constraint/i.test(String(e?.message))) return "taken"; throw e; }
}
/** Staff-side consent for a site whose owner proved control: written once, by the system, saying how. */
export async function recordProofConsent(db, siteId, method) {
  const note = `Ownership proven automatically (${method})`;
  // The history row goes first and carries the same guard as the update (consent not recorded yet), so neither depends on a row counter between statements.
  const r = await db.batch([
    db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, new_value, reason) SELECT 'system', 'site-proof', 'site.consent', 'site', ?, 'recorded', ? WHERE (SELECT owner_consent_at FROM adnet_sites WHERE id = ?) IS NULL AND EXISTS (SELECT 1 FROM adnet_sites WHERE id = ?)`).bind(siteId, note, siteId, siteId),
    db.prepare(`UPDATE adnet_sites SET owner_consent_at = CURRENT_TIMESTAMP, owner_consent_note = ? WHERE id = ? AND owner_consent_at IS NULL`).bind(note, siteId)
  ]);
  return changed(r[1]) === 1;
}
/** The active key of an outside site that lives only inside lummet-ads (its secret is never shown). */
export const ownsActiveKey = async (db, siteId) => !!(await one(db.prepare(`SELECT 1 AS x FROM adnet_site_integrations WHERE site_id = ? AND status = 'active'`).bind(siteId)));

// ---------- the owner's own management (partners who need promotion)
export const MAX_OWNED_PAGES = 100;
const uid = () => crypto.randomUUID();
const stripWww = (h) => String(h || "").toLowerCase().replace(/^www\./, "");
/** Is this address (or its www / non-www twin) already a site, or a reserved redirect domain? Checked before a partner adds a site. */
export async function hostTaken(db, host) {
  const bare = stripWww(host);
  const s = await one(db.prepare(`SELECT 1 AS x FROM adnet_sites WHERE lower(host) IN (?, ?)`).bind(bare, `www.${bare}`));
  if (s) return true;
  return !!(await one(db.prepare(`SELECT 1 AS x FROM adnet_domains WHERE lower(hostname) IN (?, ?)`).bind(bare, `www.${bare}`)));
}
/** A partner adds a page of their own site (the page campaigns can promote). The page limit is checked in the same statement. Returns "created" | "exists" | "limit". */
export async function addOwnedPage(db, { siteId, partnerId, path, title, kind }) {
  try {
    const id = uid();
    const r = await db.batch([
      db.prepare(`INSERT INTO adnet_site_pages (id, site_id, path, title, kind) SELECT ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM adnet_site_pages WHERE site_id = ?) < ?`).bind(id, siteId, path, title, kind, siteId, MAX_OWNED_PAGES),
      db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, new_value) SELECT 'partner', ?, 'page.add_by_owner', 'site', ?, ? WHERE EXISTS (SELECT 1 FROM adnet_site_pages WHERE id = ?)`).bind(partnerId, siteId, path, id)
    ]);
    return changed(r[0]) === 1 ? "created" : "limit";
  } catch (e) { if (/unique|constraint/i.test(String(e?.message))) return "exists"; throw e; }
}
export const setOwnedPageStatus = async (db, { siteId, pageId, status, partnerId }) => {
  const guard = `id = ? AND site_id = ? AND status <> ?`;
  const r = await db.batch([
    db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, new_value) SELECT 'partner', ?, 'page.status_by_owner', 'site', ?, ? WHERE EXISTS (SELECT 1 FROM adnet_site_pages WHERE ${guard})`).bind(partnerId, siteId, status, pageId, siteId, status),
    db.prepare(`UPDATE adnet_site_pages SET status = ? WHERE ${guard}`).bind(status, pageId, siteId, status)
  ]);
  return changed(r[1]) === 1;
};
/** What happened on a partner-owned site: promotion campaigns and the visits they sent, by outcome (last 30 days). The promoter's identity is never included. */
export async function promotionSummary(db, siteId) {
  const [c, v, byPage] = await Promise.all([
    one(db.prepare(`SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active FROM adnet_campaigns WHERE site_id = ?`).bind(siteId)),
    one(db.prepare(`SELECT COUNT(*) AS clicks, SUM(CASE WHEN status = 'qualified' THEN 1 ELSE 0 END) AS qualified, SUM(CASE WHEN status = 'in_review' THEN 1 ELSE 0 END) AS in_review,
      SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) AS rejected, SUM(CASE WHEN landed_at IS NOT NULL THEN 1 ELSE 0 END) AS landed
      FROM adnet_visits WHERE site_id = ? AND clicked_at >= datetime('now', '-30 days')`).bind(siteId)),
    rows(db.prepare(`SELECT destination_path AS path, COUNT(*) AS clicks, SUM(CASE WHEN status = 'qualified' THEN 1 ELSE 0 END) AS qualified FROM adnet_visits WHERE site_id = ? AND clicked_at >= datetime('now', '-30 days') GROUP BY destination_path ORDER BY clicks DESC LIMIT 10`).bind(siteId))
  ]);
  const n = (x) => Number(x || 0);
  return { campaigns: n(c?.total), activeCampaigns: n(c?.active), clicks: n(v?.clicks), landed: n(v?.landed), qualified: n(v?.qualified), inReview: n(v?.in_review), rejected: n(v?.rejected), topPages: byPage.map((p) => ({ path: p.path, clicks: n(p.clicks), qualified: n(p.qualified) })) };
}
/** The owner takes back a site that is still waiting (nothing was ever promoted on it). Returns true when it was removed. */
export async function removePendingOwnedSite(db, { siteId, partnerId }) {
  const guard = `id = ? AND owner_partner_id = ? AND status = 'pending' AND NOT EXISTS (SELECT 1 FROM adnet_campaigns WHERE site_id = ?)`;
  const r = await db.batch([
    db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, old_value) SELECT 'partner', ?, 'site.removed_by_owner', 'site', ?, host FROM adnet_sites WHERE ${guard}`).bind(partnerId, siteId, siteId, partnerId, siteId),
    db.prepare(`DELETE FROM adnet_site_proofs WHERE site_id = ? AND EXISTS (SELECT 1 FROM adnet_sites WHERE ${guard})`).bind(siteId, siteId, partnerId, siteId),
    db.prepare(`DELETE FROM adnet_site_landings WHERE site_id = ? AND EXISTS (SELECT 1 FROM adnet_sites WHERE ${guard})`).bind(siteId, siteId, partnerId, siteId),
    db.prepare(`DELETE FROM adnet_site_pages WHERE site_id = ? AND EXISTS (SELECT 1 FROM adnet_sites WHERE ${guard})`).bind(siteId, siteId, partnerId, siteId),
    db.prepare(`DELETE FROM adnet_sites WHERE ${guard}`).bind(siteId, partnerId, siteId)
  ]);
  return changed(r[4]) === 1;
};
/** A notice in the partner's own Notifications page (and the daily email), once per id. */
export const notifyPartner = (db, { id, partnerId, kind, title, body }) => db.prepare(`INSERT OR IGNORE INTO adnet_notifications (id, partner_id, kind, title, body) VALUES (?, ?, ?, ?, ?)`).bind(id || uid(), partnerId, kind, String(title).slice(0, 160), body ? String(body).slice(0, 500) : null).run();
export const ownerOf = (db, siteId) => one(db.prepare(`SELECT owner_partner_id FROM adnet_sites WHERE id = ?`).bind(siteId));

// ---------- phase 26 additions: auto-approve, owner reminders, the owner's landings export, staff take-over
/** The owner's daily landing counts (newest first), for the CSV export. At most `days` days and 2500 rows. */
export const landingsByDay = (db, siteId, days = 90) => rows(db.prepare(`SELECT day, path, hits FROM adnet_site_landings WHERE site_id = ? AND day >= date('now', ?) ORDER BY day DESC, hits DESC, path LIMIT 2500`).bind(siteId, `-${Math.max(1, Math.min(90, Number(days) || 90))} days`));
/**
 * Approves a site because its owner proved control (setting site_auto_approve). Guarded in SQL: only a site we do not host, still pending, whose owner consent is recorded.
 * The history row carries the same guard, so it exists only if the change happened. Returns true when the site was approved by this call.
 */
export async function autoApprove(db, siteId, method) {
  const guard = `id = ? AND status = 'pending' AND tenant_id IS NULL AND owner_consent_at IS NOT NULL`;
  const r = await db.batch([
    db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, old_value, new_value, reason) SELECT 'system', 'site-proof', 'site.approved', 'site', ?, 'pending', 'approved', ? WHERE EXISTS (SELECT 1 FROM adnet_sites WHERE ${guard})`).bind(siteId, `Approved automatically: ownership proven (${method})`, siteId),
    db.prepare(`UPDATE adnet_sites SET status = 'approved' WHERE ${guard}`).bind(siteId)
  ]);
  return changed(r[1]) === 1;
}
export const getSiteRow = (db, siteId) => one(db.prepare(`SELECT * FROM adnet_sites WHERE id = ?`).bind(siteId));
/** Staff take over a site a partner added: the partner no longer owns it (it leaves their My sites). Needs a written reason, kept in the history. Returns true when it changed. */
export async function takeOverSite(db, { siteId, reason, actorId, requestId }) {
  const guard = `id = ? AND owner_partner_id IS NOT NULL`;
  const r = await db.batch([
    db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, old_value, reason, request_id) SELECT 'staff', ?, 'site.taken_over', 'site', ?, owner_partner_id, ?, ? FROM adnet_sites WHERE ${guard}`).bind(String(actorId), siteId, reason, requestId || null, siteId),
    db.prepare(`UPDATE adnet_sites SET owner_partner_id = NULL WHERE ${guard}`).bind(siteId)
  ]);
  return changed(r[1]) === 1;
}
export const REMIND_AFTER_DAYS = 3;
export const REMIND_UNTIL_DAYS = 60;
/** Sites a partner added that are still waiting, have no passing proof and are old enough for a reminder (and not older than REMIND_UNTIL_DAYS). */
export const unprovenOwnedSites = (db, limit = 40) => rows(db.prepare(`SELECT id, host, owner_partner_id FROM adnet_sites WHERE owner_partner_id IS NOT NULL AND tenant_id IS NULL AND status = 'pending' AND proof_verified_at IS NULL
  AND created_at <= datetime('now', '-${REMIND_AFTER_DAYS} days') AND created_at >= datetime('now', '-${REMIND_UNTIL_DAYS} days') ORDER BY created_at LIMIT ?`).bind(limit));
/** Pending sites we do not host that have a passing proof of one of `methods`, oldest first. The tick settles them (consent, and approval when site_auto_approve is on). */
export const provenPendingSites = (db, methods, limit = 20) => methods.length ? rows(db.prepare(`SELECT s.id, MIN(p.method) AS method FROM adnet_sites s JOIN adnet_site_proofs p ON p.site_id = s.id AND p.status = 'passed' AND p.method IN (${methods.map(() => "?").join(",")})
  WHERE s.tenant_id IS NULL AND s.status = 'pending' GROUP BY s.id ORDER BY s.created_at LIMIT ?`).bind(...methods, limit)) : Promise.resolve([]);
/** Stamps "ownership proven" for a method that counts under the current policy (the live snippet, under required_or_snippet). Keeps the first stamp. */
export const stampVerified = (db, siteId, method) => db.prepare(`UPDATE adnet_sites SET proof_verified_at = COALESCE(proof_verified_at, CURRENT_TIMESTAMP), proof_method = COALESCE(proof_method, ?), proof_lost_at = NULL WHERE id = ?`).bind(method, siteId).run();
