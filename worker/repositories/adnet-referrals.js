// Partner Ads: SQL for partner referrals (ADS_DB). Two levels only: a partner is referred by at most one partner, and the referrer's own referrer never earns.
// Money-moving statements are guarded batches (a D1 batch is one transaction) and every credit is keyed by the referred earning, so a repeat does nothing.
import { auditStatement } from "./adnet.js";

const rows = async (stmt) => (await stmt.all()).results || [];
const one = (stmt) => stmt.first();
const changed = (r) => Number(r?.meta?.changes || 0);

// ---------- codes and relationships
export const profile = (db, id) => one(db.prepare(`SELECT id, display_name, email, status, referral_code, referred_by, referred_at, referral_rate_bps, referral_blocked, referral_review FROM adnet_partners WHERE id = ?`).bind(id));
export const byCode = (db, code) => one(db.prepare(`SELECT id, display_name, status, referral_blocked, signup_ip_hash FROM adnet_partners WHERE referral_code = ?`).bind(code));
/** Gives a partner their code once. Returns false when a code is already set or the code is taken (the caller tries another). */
export async function setCode(db, id, code) {
  try { return changed(await db.prepare(`UPDATE adnet_partners SET referral_code = ? WHERE id = ? AND referral_code IS NULL`).bind(code, id).run()) === 1; } catch (e) { if (/unique|constraint/i.test(String(e && e.message))) return false; throw e; }
}
export async function replaceCode(db, id, code, a) {
  const old = await profile(db, id); if (!old) return false;
  try {
    const r = await db.batch([db.prepare(`UPDATE adnet_partners SET referral_code = ? WHERE id = ?`).bind(code, id), auditStatement(db, { actorType: "staff", actorId: a.actorId, action: "referral.code_reset", entityType: "partner", entityId: id, oldValue: old.referral_code, newValue: code, requestId: a.requestId })]);
    return changed(r[0]) === 1;
  } catch (e) { if (/unique|constraint/i.test(String(e && e.message))) return false; throw e; }
}
/** Writes what sign-up learned: the network (to spot self-referral later) and, when valid, who referred the new partner. Never throws into registration. */
export async function recordSignup(db, { partnerId, ipHash, referrerId, review }) {
  const stmts = [db.prepare(`UPDATE adnet_partners SET signup_ip_hash = ?${referrerId ? ", referred_by = ?, referred_at = CURRENT_TIMESTAMP, referral_review = ?" : ""} WHERE id = ?`).bind(...[ipHash || null, ...(referrerId ? [referrerId, review ? 1 : 0] : []), partnerId])];
  if (referrerId) stmts.push(auditStatement(db, { actorType: "partner", actorId: partnerId, action: "referral.linked", entityType: "partner", entityId: partnerId, oldValue: null, newValue: referrerId, reason: review ? "held_for_review" : null }));
  await db.batch(stmts);
}

// ---------- partner views
export async function referrerTotals(db, id) {
  const [rel, com] = await Promise.all([
    one(db.prepare(`SELECT COUNT(*) AS referred, COALESCE(SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END), 0) AS approved, COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS waiting FROM adnet_partners WHERE referred_by = ?`).bind(id)),
    one(db.prepare(`SELECT COALESCE(SUM(CASE WHEN status = 'credited' THEN amount_micro END), 0) AS earned, COALESCE(SUM(CASE WHEN status = 'credited' AND created_at >= datetime('now', '-30 days') THEN amount_micro END), 0) AS last30, COALESCE(SUM(CASE WHEN status IN ('clawed_back', 'clawback_review') THEN amount_micro END), 0) AS clawed FROM adnet_referral_commissions WHERE referrer_id = ?`).bind(id))
  ]);
  return { referred: Number(rel?.referred || 0), approved: Number(rel?.approved || 0), waiting: Number(rel?.waiting || 0), earned: Number(com?.earned || 0), last30: Number(com?.last30 || 0), clawed: Number(com?.clawed || 0) };
}
export const listReferred = (db, referrerId, { limit, offset }) => rows(db.prepare(`SELECT p.id, p.display_name, p.status, p.referred_at, p.referral_review, COALESCE((SELECT SUM(c.amount_micro) FROM adnet_referral_commissions c WHERE c.referred_id = p.id AND c.referrer_id = ? AND c.status = 'credited'), 0) AS commission_micro FROM adnet_partners p WHERE p.referred_by = ? ORDER BY p.referred_at DESC, p.id LIMIT ? OFFSET ?`).bind(referrerId, referrerId, limit, offset));
export const listCommissions = (db, referrerId, { limit, offset }) => rows(db.prepare(`SELECT c.visit_id, c.referred_id, p.display_name AS referred_name, c.base_micro, c.rate_bps, c.amount_micro, c.status, c.reason, c.created_at FROM adnet_referral_commissions c LEFT JOIN adnet_partners p ON p.id = c.referred_id WHERE c.referrer_id = ? AND c.status != 'skipped' ORDER BY c.created_at DESC, c.visit_id LIMIT ? OFFSET ?`).bind(referrerId, limit, offset));

// ---------- the sweep (earnings that still need a commission decision, and commissions to take back)
export const listUndecided = (db, limit) => rows(db.prepare(`SELECT e.visit_id, e.partner_id AS referred_id, e.amount_micro, e.released_at, p.referred_by AS referrer_id, p.referred_at FROM adnet_earnings e JOIN adnet_partners p ON p.id = e.partner_id LEFT JOIN adnet_referral_commissions c ON c.visit_id = e.visit_id WHERE e.state = 'approved' AND p.referred_by IS NOT NULL AND p.referral_review = 0 AND c.visit_id IS NULL AND e.amount_micro > 0 AND e.campaign_id NOT IN ('adjustment', 'referral') ORDER BY e.released_at, e.visit_id LIMIT ?`).bind(limit));
export const creditedFor = async (db, referredId) => Number((await one(db.prepare(`SELECT COALESCE(SUM(amount_micro), 0) AS s FROM adnet_referral_commissions WHERE referred_id = ? AND status = 'credited'`).bind(referredId)))?.s || 0);
export const referrerState = (db, id) => one(db.prepare(`SELECT id, status, referral_rate_bps, referral_blocked FROM adnet_partners WHERE id = ?`).bind(id));

/** Records a looked-at earning that pays nothing, so it is never looked at again. */
export const recordSkipped = (db, c) => db.prepare(`INSERT OR IGNORE INTO adnet_referral_commissions (visit_id, referrer_id, referred_id, base_micro, rate_bps, amount_micro, status, reason) VALUES (?, ?, ?, ?, ?, 0, 'skipped', ?)`).bind(c.visitId, c.referrerId, c.referredId, c.baseMicro, c.rateBps, c.reason).run();

/**
 * Pays a commission into the referrer's available balance. It is payable like any other earning: a payout is built from earnings rows,
 * so the credit gets one (visit id "ref:<visit>", already approved), exactly as a staff credit does. One transaction; a repeat is refused by the primary key.
 */
export async function credit(db, c) {
  const ref = `ref:${c.visitId}`;
  try {
    await db.batch([
      db.prepare(`INSERT INTO adnet_referral_commissions (visit_id, referrer_id, referred_id, base_micro, rate_bps, amount_micro, status) VALUES (?, ?, ?, ?, ?, ?, 'credited')`).bind(c.visitId, c.referrerId, c.referredId, c.baseMicro, c.rateBps, c.amountMicro),
      db.prepare(`INSERT INTO adnet_ledger (partner_id, bucket, amount_micro, kind, visit_id, ref, reason, actor) VALUES (?, 'available', ?, 'adjustment', ?, ?, 'Referral commission', 'system')`).bind(c.referrerId, c.amountMicro, ref, ref),
      db.prepare(`INSERT INTO adnet_earnings (visit_id, partner_id, campaign_id, site_id, amount_micro, rate_rule, state, reason, released_at) VALUES (?, ?, 'referral', 'referral', ?, 'referral', 'approved', 'Referral commission', CURRENT_TIMESTAMP)`).bind(ref, c.referrerId, c.amountMicro)
    ]);
    return true;
  } catch (e) { if (/unique|constraint/i.test(String(e && e.message))) return false; throw e; }
}

export const listToClaw = (db, limit) => rows(db.prepare(`SELECT c.visit_id, c.referrer_id, c.amount_micro FROM adnet_referral_commissions c JOIN adnet_earnings e ON e.visit_id = c.visit_id WHERE c.status = 'credited' AND e.state = 'reversed' ORDER BY c.created_at LIMIT ?`).bind(limit));
export const refEarning = (db, visitId) => one(db.prepare(`SELECT state, payout_id FROM adnet_earnings WHERE visit_id = ?`).bind(`ref:${visitId}`));
/** Takes a commission back while it is still unpaid: the credit row is reversed and the balance drops, in one transaction. */
export async function clawBack(db, c) {
  const ref = `ref:${c.visit_id}`;
  const guard = `(SELECT state FROM adnet_earnings WHERE visit_id = ? AND payout_id IS NULL) = 'approved'`;
  const r = await db.batch([
    db.prepare(`INSERT INTO adnet_ledger (partner_id, bucket, amount_micro, kind, visit_id, ref, reason, actor) SELECT ?, 'available', ?, 'reversal', ?, ?, 'Referral commission reversed', 'system' WHERE ${guard}`).bind(c.referrer_id, -c.amount_micro, ref, ref, ref),
    db.prepare(`UPDATE adnet_earnings SET state = 'reversed', reversed_at = CURRENT_TIMESTAMP, reason = 'Referral commission reversed' WHERE visit_id = ? AND state = 'approved' AND payout_id IS NULL`).bind(ref),
    db.prepare(`UPDATE adnet_referral_commissions SET status = 'clawed_back', clawed_at = CURRENT_TIMESTAMP WHERE visit_id = ? AND status = 'credited' AND (SELECT state FROM adnet_earnings WHERE visit_id = ?) = 'reversed'`).bind(c.visit_id, ref)
  ]);
  return changed(r[2]) === 1;
}
export const markClawReview = (db, visitId) => db.prepare(`UPDATE adnet_referral_commissions SET status = 'clawback_review' WHERE visit_id = ? AND status = 'credited'`).bind(visitId).run();

// ---------- staff
export async function programTotals(db) {
  const [p, c] = await Promise.all([
    one(db.prepare(`SELECT COUNT(DISTINCT referred_by) AS referrers, COUNT(*) AS referred, COALESCE(SUM(CASE WHEN referral_review = 1 THEN 1 ELSE 0 END), 0) AS review FROM adnet_partners WHERE referred_by IS NOT NULL`)),
    one(db.prepare(`SELECT COALESCE(SUM(CASE WHEN status = 'credited' THEN amount_micro END), 0) AS paid, COALESCE(SUM(CASE WHEN status = 'credited' AND created_at >= datetime('now', '-30 days') THEN amount_micro END), 0) AS last30, COALESCE(SUM(CASE WHEN status = 'clawed_back' THEN amount_micro END), 0) AS clawed, COALESCE(SUM(CASE WHEN status = 'clawback_review' THEN 1 ELSE 0 END), 0) AS claw_review FROM adnet_referral_commissions`))
  ]);
  return { referrers: Number(p?.referrers || 0), referred: Number(p?.referred || 0), review: Number(p?.review || 0), paid: Number(c?.paid || 0), last30: Number(c?.last30 || 0), clawed: Number(c?.clawed || 0), clawReview: Number(c?.claw_review || 0) };
}
const like = (q) => `%${String(q).replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
export const listReferrers = (db, { q, limit, offset }) => rows(db.prepare(`SELECT p.id, p.display_name, p.email, p.status, p.referral_code, p.referral_rate_bps, p.referral_blocked,
    (SELECT COUNT(*) FROM adnet_partners r WHERE r.referred_by = p.id) AS referred,
    COALESCE((SELECT SUM(c.amount_micro) FROM adnet_referral_commissions c WHERE c.referrer_id = p.id AND c.status = 'credited'), 0) AS earned
    FROM adnet_partners p WHERE (p.referral_code IS NOT NULL OR EXISTS (SELECT 1 FROM adnet_partners r WHERE r.referred_by = p.id))${q ? ` AND (p.display_name LIKE ? ESCAPE '\\' OR p.email LIKE ? ESCAPE '\\' OR p.referral_code LIKE ? ESCAPE '\\')` : ""} ORDER BY earned DESC, referred DESC, p.created_at DESC LIMIT ? OFFSET ?`).bind(...(q ? [like(q), like(q), like(q)] : []), limit, offset));
export const listRelationships = (db, { q, review, limit, offset }) => rows(db.prepare(`SELECT p.id, p.display_name, p.email, p.status, p.referred_at, p.referral_review, p.referred_by, r.display_name AS referrer_name,
    COALESCE((SELECT SUM(c.amount_micro) FROM adnet_referral_commissions c WHERE c.referred_id = p.id AND c.status = 'credited'), 0) AS commission_micro
    FROM adnet_partners p LEFT JOIN adnet_partners r ON r.id = p.referred_by WHERE p.referred_by IS NOT NULL${review ? " AND p.referral_review = 1" : ""}${q ? ` AND (p.display_name LIKE ? ESCAPE '\\' OR p.email LIKE ? ESCAPE '\\' OR r.display_name LIKE ? ESCAPE '\\')` : ""} ORDER BY p.referral_review DESC, p.referred_at DESC LIMIT ? OFFSET ?`).bind(...(q ? [like(q), like(q), like(q)] : []), limit, offset));
export const listCommissionsStaff = (db, { status, limit, offset }) => rows(db.prepare(`SELECT c.visit_id, c.referrer_id, c.referred_id, c.base_micro, c.rate_bps, c.amount_micro, c.status, c.reason, c.created_at, a.display_name AS referrer_name, b.display_name AS referred_name FROM adnet_referral_commissions c LEFT JOIN adnet_partners a ON a.id = c.referrer_id LEFT JOIN adnet_partners b ON b.id = c.referred_id WHERE ${status ? "c.status = ?" : "c.status != 'skipped'"} ORDER BY c.created_at DESC, c.visit_id LIMIT ? OFFSET ?`).bind(...(status ? [status] : []), limit, offset));
export const referrerChoices = (db) => rows(db.prepare(`SELECT id, display_name FROM adnet_partners WHERE status = 'approved' AND referral_blocked = 0 AND referral_code IS NOT NULL ORDER BY display_name LIMIT 300`));

export async function setOverride(db, { id, rateBps, blocked }, a) {
  const old = await profile(db, id); if (!old) return false;
  await db.batch([
    db.prepare(`UPDATE adnet_partners SET referral_rate_bps = ?, referral_blocked = ? WHERE id = ?`).bind(rateBps, blocked ? 1 : 0, id),
    auditStatement(db, { actorType: "staff", actorId: a.actorId, action: "referral.override", entityType: "partner", entityId: id, oldValue: `${old.referral_rate_bps ?? "default"}/${old.referral_blocked ? "blocked" : "open"}`, newValue: `${rateBps ?? "default"}/${blocked ? "blocked" : "open"}`, requestId: a.requestId })
  ]);
  return true;
}
/** Decides a flagged relationship: approve (commission starts for earnings from now on and earlier ones too) or reject (the link is removed). */
export async function decideReview(db, { id, approve }, a) {
  const old = await profile(db, id); if (!old || !old.referred_by || !old.referral_review) return false;
  await db.batch([
    db.prepare(approve ? `UPDATE adnet_partners SET referral_review = 0 WHERE id = ? AND referral_review = 1` : `UPDATE adnet_partners SET referral_review = 0, referred_by = NULL, referred_at = NULL WHERE id = ? AND referral_review = 1`).bind(id),
    auditStatement(db, { actorType: "staff", actorId: a.actorId, action: approve ? "referral.review_approved" : "referral.review_rejected", entityType: "partner", entityId: id, oldValue: old.referred_by, newValue: approve ? old.referred_by : null, requestId: a.requestId })
  ]);
  return true;
}
/** Staff link, move or detach a partner's referrer. Two levels only and no loops: a partner cannot be referred by themselves or by someone they referred. */
export async function reassign(db, { id, referrerId, reason }, a) {
  const old = await profile(db, id); if (!old) return { ok: false, error: "unknown_partner" };
  if (referrerId) {
    if (referrerId === id) return { ok: false, error: "cannot_refer_self" };
    const ref = await profile(db, referrerId); if (!ref) return { ok: false, error: "unknown_referrer" };
    if (ref.referred_by === id) return { ok: false, error: "would_loop" };
  }
  await db.batch([
    db.prepare(referrerId ? `UPDATE adnet_partners SET referred_by = ?, referred_at = COALESCE(referred_at, CURRENT_TIMESTAMP), referral_review = 0 WHERE id = ?` : `UPDATE adnet_partners SET referred_by = NULL, referred_at = NULL, referral_review = 0 WHERE id = ?`).bind(...(referrerId ? [referrerId, id] : [id])),
    auditStatement(db, { actorType: "staff", actorId: a.actorId, action: referrerId ? "referral.reassigned" : "referral.detached", entityType: "partner", entityId: id, oldValue: old.referred_by, newValue: referrerId || null, reason, requestId: a.requestId })
  ]);
  return { ok: true };
}
export const getCommission = (db, visitId) => one(db.prepare(`SELECT * FROM adnet_referral_commissions WHERE visit_id = ?`).bind(visitId));
export const settleClaw = (db, visitId, a) => db.batch([
  db.prepare(`UPDATE adnet_referral_commissions SET status = 'clawed_back', clawed_at = CURRENT_TIMESTAMP WHERE visit_id = ? AND status = 'clawback_review'`).bind(visitId),
  auditStatement(db, { actorType: "staff", actorId: a.actorId, action: "referral.clawback_settled", entityType: "referral_commission", entityId: visitId, requestId: a.requestId })
]);
