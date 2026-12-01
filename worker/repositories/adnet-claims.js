// Partner Ads: traffic-quality claims. A partner says genuine visits were flagged as automated or not counted; staff answer once.
//   upheld + reinstate  the visits the engine flagged on its own judgement go back to qualified and are decided for earnings (see reinstateVisits)
//   declined            the partner can send ONE appeal (a second claim row pointing at the first); the appeal's answer is final
// Answering writes the audit row and the partner's notice in one batch. Evidence files are kept in adnet_claim_evidence.
const all = async (db, sql, ...a) => (await db.prepare(sql).bind(...a).all()).results || [];
export const CLAIM_OPEN_MAX = 5;
export const APPEAL_DAYS = 30;
/**
 * Reasons that came from the engine's own judgement of a visit, so a claim can overturn them. Policy rejections (a repeat visit, Tor, a
 * verified crawler, a country the campaign excludes, a source or network staff blocked, a staff rejection) are never reversed by a claim.
 */
export const REINSTATABLE_REASONS = ["low_engagement", "bot_score", "automation", "prefetch", "datacenter", "vpn_proxy"];
export const REINSTATE_MAX = 500;

/**
 * Inserts only while the partner has fewer than CLAIM_OPEN_MAX open claims (checked in the same statement), together with its evidence.
 * `appealOf` makes it the one appeal of a declined claim. Returns true when stored.
 */
export async function createClaim(db, c) {
  const claim = db.prepare(`INSERT INTO adnet_claims (id, partner_id, campaign_id, from_day, to_day, kind, message, visits_in_scope, appeal_of)
    SELECT ?, ?, ?, ?, ?, ?, ?, (SELECT COUNT(*) FROM adnet_visits v WHERE v.partner_id = ? AND v.status IN ('rejected', 'reversed', 'abandoned') AND v.clicked_at >= ? AND v.clicked_at < date(?, '+1 day') AND (? = '' OR v.campaign_id = ?)), ?
    WHERE (SELECT COUNT(*) FROM adnet_claims o WHERE o.partner_id = ? AND o.status = 'open') < ${CLAIM_OPEN_MAX}`)
    .bind(c.id, c.partnerId, c.campaignId || null, c.from, c.to, c.kind, c.message, c.partnerId, c.from, c.to, c.campaignId || "", c.campaignId || "", c.appealOf || null, c.partnerId);
  const evidence = (c.evidence || []).map((e) => db.prepare(`INSERT INTO adnet_claim_evidence (id, claim_id, partner_id, name, content_type, size, data_b64) SELECT ?, id, partner_id, ?, ?, ?, ? FROM adnet_claims WHERE id = ? AND partner_id = ?`)
    .bind(crypto.randomUUID(), e.name, e.type, e.size, e.b64, c.id, c.partnerId));
  try {
    const r = await db.batch([claim, ...evidence]);
    return Number(r[0]?.meta?.changes || 0) === 1;
  } catch (e) {
    if (/unique|constraint/i.test(String(e && e.message))) return false; // the appeal already exists
    throw e;
  }
}
export const notCountedIn = async (db, partnerId, from, to) => Number((await db.prepare(`SELECT COUNT(*) AS n FROM adnet_visits WHERE partner_id = ? AND status IN ('rejected', 'reversed', 'abandoned') AND clicked_at >= ? AND clicked_at < date(?, '+1 day')`).bind(partnerId, from, to).first()).n);
export const getClaim = (db, id) => db.prepare(`SELECT * FROM adnet_claims WHERE id = ?`).bind(id).first();
export const claimAppeal = (db, id) => db.prepare(`SELECT id, status FROM adnet_claims WHERE appeal_of = ?`).bind(id).first();
export const listPartnerClaims = async (db, partnerId) => {
  const rows = await all(db, `SELECT cl.*, (SELECT name FROM adnet_campaigns c WHERE c.id = cl.campaign_id) AS campaign_name,
      (SELECT id FROM adnet_claims a WHERE a.appeal_of = cl.id) AS appeal_id FROM adnet_claims cl WHERE cl.partner_id = ? ORDER BY cl.created_at DESC, cl.id LIMIT 50`, partnerId);
  const ev = await evidenceFor(db, rows.map((r) => r.id));
  return rows.map((r) => ({ ...r, evidence: ev.get(r.id) || [] }));
};
export const countOpenClaims = async (db) => Number((await db.prepare(`SELECT COUNT(*) AS n FROM adnet_claims WHERE status = 'open'`).first()).n);

/** The evidence files of several claims, without their contents: Map(claim id -> [{ id, name, content_type, size }]). */
export async function evidenceFor(db, claimIds) {
  const out = new Map();
  if (!claimIds.length) return out;
  for (const r of await all(db, `SELECT id, claim_id, name, content_type, size FROM adnet_claim_evidence WHERE claim_id IN (${claimIds.map(() => "?").join(",")}) ORDER BY created_at, id`, ...claimIds)) {
    if (!out.has(r.claim_id)) out.set(r.claim_id, []);
    out.get(r.claim_id).push(r);
  }
  return out;
}
export const getEvidence = (db, claimId, id) => db.prepare(`SELECT * FROM adnet_claim_evidence WHERE id = ? AND claim_id = ?`).bind(id, claimId).first();

export async function listClaims(db, { status, limit, offset }) {
  const w = status ? `WHERE cl.status = ?` : "", a = status ? [status] : [];
  const total = Number((await db.prepare(`SELECT COUNT(*) AS n FROM adnet_claims cl ${w}`).bind(...a).first()).n);
  const rows = await all(db, `SELECT cl.*, p.display_name AS partner_name, (SELECT name FROM adnet_campaigns c WHERE c.id = cl.campaign_id) AS campaign_name FROM adnet_claims cl JOIN adnet_partners p ON p.id = cl.partner_id ${w} ORDER BY (cl.status = 'open') DESC, cl.created_at DESC, cl.id LIMIT ? OFFSET ?`, ...a, limit, offset);
  const ev = await evidenceFor(db, rows.map((r) => r.id));
  return { rows: rows.map((r) => ({ ...r, evidence: ev.get(r.id) || [] })), total };
}

export async function decideClaim(db, { id, to, note, actorId, requestId, reinstate = false }) {
  const guard = `(SELECT COUNT(*) FROM adnet_claims WHERE id = ? AND status = 'open') = 1`;
  const r = await db.batch([
    db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, old_value, new_value, reason, request_id) SELECT 'staff', ?, ?, 'claim', ?, 'open', ?, ?, ? WHERE ${guard}`).bind(String(actorId), `claim.${to}`, id, to, note || null, requestId || null, id),
    db.prepare(`INSERT INTO adnet_notifications (id, partner_id, kind, title, body) SELECT ?, partner_id, ?, ?, ? FROM adnet_claims WHERE id = ? AND status = 'open'`).bind(crypto.randomUUID(), `claim.${to}`, to === "upheld" ? "Your traffic claim was upheld" : "Your traffic claim was answered", note || null, id),
    db.prepare(`UPDATE adnet_claims SET status = ?, staff_note = ?, decided_by = ?, decided_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'open'`).bind(to, note || null, String(actorId), id)
  ]);
  const ok = Number(r[2]?.meta?.changes || 0) === 1;
  return ok;
}

/**
 * Upheld claim, applied: the visits in the claim's partner, dates and campaign that the engine rejected on its own judgement go back to
 * 'qualified' (audited, one row per visit), at most REINSTATE_MAX at a time. Returns { ids } of the visits that moved. The caller then
 * decides their earnings (earnVisit), which applies the normal rate, agreement and budget rules: a reinstated visit earns exactly what
 * it would have earned the first time, no more.
 */
export async function reinstateVisits(db, claim, { actorId, requestId }) {
  const reasons = REINSTATABLE_REASONS.map(() => "?").join(",");
  const candidates = await all(db, `SELECT id FROM adnet_visits WHERE partner_id = ? AND status = 'rejected' AND reason IN (${reasons}) AND clicked_at >= ? AND clicked_at < date(?, '+1 day') AND (? = '' OR campaign_id = ?) ORDER BY clicked_at, id LIMIT ?`,
    claim.partner_id, ...REINSTATABLE_REASONS, claim.from_day, claim.to_day, claim.campaign_id || "", claim.campaign_id || "", REINSTATE_MAX);
  const moved = [];
  for (let i = 0; i < candidates.length; i += 40) {
    const chunk = candidates.slice(i, i + 40);
    const stmts = chunk.flatMap(({ id }) => [
      // The audit row is written only while the visit is still rejected for one of those reasons; the update has the same guard.
      db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, old_value, new_value, reason, request_id) SELECT 'staff', ?, 'visit.claim_reinstate', 'visit', ?, 'rejected', 'qualified', ?, ? WHERE (SELECT status FROM adnet_visits WHERE id = ?) = 'rejected'`)
        .bind(String(actorId), id, `claim ${claim.id}`, requestId || null, id),
      db.prepare(`UPDATE adnet_visits SET status = 'qualified', reason = NULL, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'rejected'`).bind(String(actorId), id)
    ]);
    const res = await db.batch(stmts);
    chunk.forEach(({ id }, k) => { if (Number(res[k * 2 + 1]?.meta?.changes || 0) === 1) moved.push(id); });
  }
  if (moved.length) {
    await db.batch([
      db.prepare(`UPDATE adnet_claims SET reinstated = ? WHERE id = ?`).bind(moved.length, claim.id),
      db.prepare(`INSERT INTO adnet_notifications (id, partner_id, kind, title, body) VALUES (?, ?, 'claim.reinstated', 'Visits were put back', ?)`).bind(crypto.randomUUID(), claim.partner_id, `${moved.length} visit${moved.length === 1 ? " was" : "s were"} counted again after your claim. Any earnings from them are decided under your current terms and appear under Earnings.`)
    ]);
  }
  return { ids: moved, more: candidates.length === REINSTATE_MAX };
}
