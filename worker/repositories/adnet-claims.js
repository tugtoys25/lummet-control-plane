// Partner Ads: traffic-quality claims. A partner says genuine visits were flagged as automated or not counted; staff answer once.
// A claim changes nothing about a visit or an earning by itself. Answering writes the audit row and the partner's notice in one batch.
const all = async (db, sql, ...a) => (await db.prepare(sql).bind(...a).all()).results || [];
export const CLAIM_OPEN_MAX = 5;

/** Inserts only while the partner has fewer than CLAIM_OPEN_MAX open claims (checked in the same statement). Returns true when stored. */
export async function createClaim(db, c) {
  const r = await db.prepare(`INSERT INTO adnet_claims (id, partner_id, campaign_id, from_day, to_day, kind, message, visits_in_scope)
    SELECT ?, ?, ?, ?, ?, ?, ?, (SELECT COUNT(*) FROM adnet_visits v WHERE v.partner_id = ? AND v.status IN ('rejected', 'reversed', 'abandoned') AND v.clicked_at >= ? AND v.clicked_at < date(?, '+1 day') AND (? = '' OR v.campaign_id = ?))
    WHERE (SELECT COUNT(*) FROM adnet_claims o WHERE o.partner_id = ? AND o.status = 'open') < ${CLAIM_OPEN_MAX}`)
    .bind(c.id, c.partnerId, c.campaignId || null, c.from, c.to, c.kind, c.message, c.partnerId, c.from, c.to, c.campaignId || "", c.campaignId || "", c.partnerId).run();
  return Number(r?.meta?.changes || 0) === 1;
}
export const notCountedIn = async (db, partnerId, from, to) => Number((await db.prepare(`SELECT COUNT(*) AS n FROM adnet_visits WHERE partner_id = ? AND status IN ('rejected', 'reversed', 'abandoned') AND clicked_at >= ? AND clicked_at < date(?, '+1 day')`).bind(partnerId, from, to).first()).n);
export const getClaim = (db, id) => db.prepare(`SELECT * FROM adnet_claims WHERE id = ?`).bind(id).first();
export const listPartnerClaims = (db, partnerId) => all(db, `SELECT cl.*, (SELECT name FROM adnet_campaigns c WHERE c.id = cl.campaign_id) AS campaign_name FROM adnet_claims cl WHERE cl.partner_id = ? ORDER BY cl.created_at DESC LIMIT 50`, partnerId);
export const countOpenClaims = async (db) => Number((await db.prepare(`SELECT COUNT(*) AS n FROM adnet_claims WHERE status = 'open'`).first()).n);
export async function listClaims(db, { status, limit, offset }) {
  const w = status ? `WHERE cl.status = ?` : "", a = status ? [status] : [];
  const total = Number((await db.prepare(`SELECT COUNT(*) AS n FROM adnet_claims cl ${w}`).bind(...a).first()).n);
  const rows = await all(db, `SELECT cl.*, p.display_name AS partner_name, (SELECT name FROM adnet_campaigns c WHERE c.id = cl.campaign_id) AS campaign_name FROM adnet_claims cl JOIN adnet_partners p ON p.id = cl.partner_id ${w} ORDER BY (cl.status = 'open') DESC, cl.created_at DESC LIMIT ? OFFSET ?`, ...a, limit, offset);
  return { rows, total };
}
export async function decideClaim(db, { id, to, note, actorId, requestId }) {
  const guard = `(SELECT COUNT(*) FROM adnet_claims WHERE id = ? AND status = 'open') = 1`;
  const r = await db.batch([
    db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, old_value, new_value, reason, request_id) SELECT 'staff', ?, ?, 'claim', ?, 'open', ?, ?, ? WHERE ${guard}`).bind(String(actorId), `claim.${to}`, id, to, note || null, requestId || null, id),
    db.prepare(`INSERT INTO adnet_notifications (id, partner_id, kind, title, body) SELECT ?, partner_id, ?, ?, ? FROM adnet_claims WHERE id = ? AND status = 'open'`).bind(crypto.randomUUID(), `claim.${to}`, to === "upheld" ? "Your traffic claim was upheld" : "Your traffic claim was answered", note || null, id),
    db.prepare(`UPDATE adnet_claims SET status = ?, staff_note = ?, decided_by = ?, decided_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'open'`).bind(to, note || null, String(actorId), id)
  ]);
  return Number(r[2]?.meta?.changes || 0) === 1;
}
