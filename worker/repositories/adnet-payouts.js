// Partner Ads, phase 5: SQL for payout methods, payment profiles, payout requests, partner two-factor, adjustments, statements and
// reconciliation (all in ADS_DB). Every statement that moves money is part of one guarded batch (a D1 batch is one transaction): each
// statement re-checks the state it expects, so two requests that arrive together cannot both succeed and a stale one does nothing.
import { auditStatement } from "./adnet.js";

const rows = async (stmt) => (await stmt.all()).results || [];
const changed = (r) => Number(r?.meta?.changes || 0);
const num = (v) => Number(v || 0);

// ---------- payout methods
// `users` = partners with active payment details on the method (what an uninstall keeps working).
export const listMethods = (db, { activeOnly = false } = {}) => rows(db.prepare(`SELECT m.*, (SELECT COUNT(*) FROM adnet_payment_profiles f WHERE f.method_id = m.id AND f.status = 'active') AS users FROM adnet_payout_methods m ${activeOnly ? "WHERE m.status = 'active'" : ""} ORDER BY m.sort, m.name`));
export const getMethod = (db, id) => db.prepare(`SELECT * FROM adnet_payout_methods WHERE id = ?`).bind(id).first();
export const getMethodByCode = (db, code) => db.prepare(`SELECT * FROM adnet_payout_methods WHERE code = ?`).bind(code).first();
export const hasActiveProfileOnMethod = async (db, partnerId, methodId) => !!(await db.prepare(`SELECT 1 AS x FROM adnet_payment_profiles WHERE partner_id = ? AND method_id = ? AND status = 'active' LIMIT 1`).bind(partnerId, methodId).first());
export async function createMethod(db, m, a) {
  const id = crypto.randomUUID();
  try {
    await db.batch([
      db.prepare(`INSERT INTO adnet_payout_methods (id, code, name, kind, fields, min_micro, fee_note, instructions, sort, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, m.code, m.name, m.kind, JSON.stringify(m.fields), m.minMicro ?? null, m.feeNote || null, m.instructions || null, m.sort || 0, String(a.actorId)),
      auditStatement(db, { actorType: "staff", actorId: a.actorId, action: "payout_method.create", entityType: "payout_method", entityId: id, newValue: `${m.code} ${m.name}`, requestId: a.requestId })
    ]);
    return id;
  } catch (e) { if (/unique|constraint/i.test(String(e?.message))) return null; throw e; }
}
export async function updateMethod(db, id, m, a) {
  const r = await db.batch([
    db.prepare(`UPDATE adnet_payout_methods SET name = ?, min_micro = ?, fee_note = ?, instructions = ?, sort = ? WHERE id = ?`).bind(m.name, m.minMicro ?? null, m.feeNote || null, m.instructions || null, m.sort || 0, id),
    auditStatement(db, { actorType: "staff", actorId: a.actorId, action: "payout_method.update", entityType: "payout_method", entityId: id, newValue: `${m.name} min=${m.minMicro ?? "-"}`, requestId: a.requestId })
  ]);
  return changed(r[0]) === 1;
}
export async function setMethodStatus(db, id, to, a) {
  const from = to === "retired" ? "active" : "retired";
  const r = await db.batch([
    db.prepare(`UPDATE adnet_payout_methods SET status = ? WHERE id = ? AND status = ?`).bind(to, id, from),
    db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, old_value, new_value, request_id) SELECT 'staff', ?, 'payout_method.status', 'payout_method', ?, ?, ?, ? WHERE (SELECT status FROM adnet_payout_methods WHERE id = ?) = ? AND (SELECT changes()) = 1`).bind(String(a.actorId), id, from, to, a.requestId || null, id, to)
  ]);
  return changed(r[0]) === 1;
}

/**
 * Install / uninstall, at any time. "uninstall" stops offering the method to partners who do not use it yet; partners with active details on it
 * keep using it. "install" offers it again (and brings a retired method back). False when there was nothing to change.
 */
export async function setMethodAvailability(db, id, to, a) {
  const install = to === "install";
  const r = await db.batch([
    db.prepare(install ? `UPDATE adnet_payout_methods SET accepting_new = 1, status = 'active' WHERE id = ? AND (accepting_new = 0 OR status = 'retired')` : `UPDATE adnet_payout_methods SET accepting_new = 0 WHERE id = ? AND accepting_new = 1`).bind(id),
    db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, old_value, new_value, request_id) SELECT 'staff', ?, 'payout_method.availability', 'payout_method', ?, ?, ?, ? WHERE (SELECT changes()) = 1`).bind(String(a.actorId), id, install ? "uninstalled" : "installed", install ? "installed" : "uninstalled", a.requestId || null)
  ]);
  return changed(r[0]) === 1;
}

// ---------- payment profiles (never edited: add a new one, retire the old one)
export const listProfiles = (db, partnerId, { activeOnly = false } = {}) => rows(db.prepare(
  `SELECT f.*, m.name AS method_name, m.status AS method_status FROM adnet_payment_profiles f JOIN adnet_payout_methods m ON m.id = f.method_id WHERE f.partner_id = ? ${activeOnly ? "AND f.status = 'active'" : ""} ORDER BY f.status, f.created_at DESC LIMIT 50`).bind(partnerId));
export const getProfile = (db, id, partnerId) => db.prepare(`SELECT f.*, m.name AS method_name FROM adnet_payment_profiles f JOIN adnet_payout_methods m ON m.id = f.method_id WHERE f.id = ? AND f.partner_id = ?`).bind(id, partnerId).first();
export const countActiveProfiles = async (db, partnerId) => num((await db.prepare(`SELECT COUNT(*) AS n FROM adnet_payment_profiles WHERE partner_id = ? AND status = 'active'`).bind(partnerId).first()).n);
export async function createProfile(db, p, { requestId }) {
  await db.batch([
    db.prepare(`INSERT INTO adnet_payment_profiles (id, partner_id, method_id, label, hint, details_enc, details_iv, usable_after) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(p.id, p.partnerId, p.methodId, p.label, p.hint, p.enc, p.iv, p.usableAfter),
    db.prepare(`INSERT INTO adnet_notifications (id, partner_id, kind, title, body) VALUES (?, ?, 'payment.profile_added', 'Payment details added', ?)`).bind(crypto.randomUUID(), p.partnerId, `New payment details (${p.hint || p.label}) were added to your account. If this was not you, change your password and contact us now.`),
    auditStatement(db, { actorType: "partner", actorId: p.partnerId, action: "payment_profile.add", entityType: "payment_profile", entityId: p.id, newValue: `${p.methodId} ${p.hint}`, requestId })
  ]);
}
export async function retireProfile(db, id, partnerId, { requestId }) {
  const r = await db.batch([
    db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, old_value, new_value, request_id) SELECT 'partner', ?, 'payment_profile.retire', 'payment_profile', ?, 'active', 'retired', ? WHERE EXISTS (SELECT 1 FROM adnet_payment_profiles WHERE id = ? AND partner_id = ? AND status = 'active')`).bind(partnerId, id, requestId || null, id, partnerId),
    db.prepare(`UPDATE adnet_payment_profiles SET status = 'retired', retired_at = CURRENT_TIMESTAMP WHERE id = ? AND partner_id = ? AND status = 'active'`).bind(id, partnerId)
  ]);
  return changed(r[1]) === 1;
}

// ---------- partner two-factor
export const getMfa = (db, partnerId) => db.prepare(`SELECT * FROM adnet_partner_mfa WHERE partner_id = ?`).bind(partnerId).first();
/** Starts (or restarts) enrolment. Never replaces a factor that is already switched on. */
export async function startMfa(db, partnerId, { enc, iv }, { requestId }) {
  const r = await db.batch([
    db.prepare(`INSERT INTO adnet_partner_mfa (partner_id, secret_enc, secret_iv, pending) VALUES (?, ?, ?, 1) ON CONFLICT(partner_id) DO UPDATE SET secret_enc = excluded.secret_enc, secret_iv = excluded.secret_iv, created_at = CURRENT_TIMESTAMP WHERE adnet_partner_mfa.pending = 1`).bind(partnerId, enc, iv),
    auditStatement(db, { actorType: "partner", actorId: partnerId, action: "mfa.start", entityType: "partner", entityId: partnerId, requestId })
  ]);
  return changed(r[0]) === 1;
}
export async function enableMfa(db, partnerId, { requestId }) {
  const r = await db.batch([
    db.prepare(`UPDATE adnet_partner_mfa SET pending = 0, enabled_at = CURRENT_TIMESTAMP WHERE partner_id = ? AND pending = 1`).bind(partnerId),
    db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, new_value, request_id) SELECT 'partner', ?, 'mfa.enable', 'partner', ?, 'enabled', ? WHERE (SELECT changes()) = 1`).bind(partnerId, partnerId, requestId || null),
    db.prepare(`INSERT INTO adnet_notifications (id, partner_id, kind, title, body) SELECT ?, ?, 'mfa.enabled', 'Two-factor sign-in is on', 'You now need your authenticator app to change payment details and request payouts.' WHERE (SELECT changes()) = 1`).bind(crypto.randomUUID(), partnerId)
  ]);
  return changed(r[0]) === 1;
}
/** A code can be used once: the same code inside 90 seconds is refused. Returns true when this use was recorded. */
export async function recordMfaUse(db, partnerId, code, nowStr, windowStartStr) {
  return changed(await db.prepare(`UPDATE adnet_partner_mfa SET last_code = ?, last_used_at = ? WHERE partner_id = ? AND pending = 0 AND (last_code IS NULL OR last_code != ? OR last_used_at IS NULL OR last_used_at < ?)`).bind(code, nowStr, partnerId, code, windowStartStr).run()) === 1;
}
/** Removes a factor (the partner turning it off, or staff resetting a lost one). The audit row says who and why. */
export async function removeMfa(db, partnerId, { actor, reason, requestId }) {
  const r = await db.batch([
    db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, old_value, new_value, reason, request_id) SELECT ?, ?, 'mfa.remove', 'partner', ?, 'enabled', 'off', ?, ? WHERE EXISTS (SELECT 1 FROM adnet_partner_mfa WHERE partner_id = ?)`).bind(actor.type, String(actor.id), partnerId, reason || null, requestId || null, partnerId),
    db.prepare(`DELETE FROM adnet_partner_mfa WHERE partner_id = ?`).bind(partnerId)
  ]);
  return changed(r[1]) === 1;
}

/** Writes one history row (for things that are not part of a batch, such as a staff member viewing payment details). */
export const logEvent = (db, e) => auditStatement(db, e).run();

// ---------- payout requests
export const getPayout = (db, id) => db.prepare(`SELECT r.*, p.display_name, p.email, p.status AS partner_status FROM adnet_payout_requests r LEFT JOIN adnet_partners p ON p.id = r.partner_id WHERE r.id = ?`).bind(id).first();
export const getPartnerPayout = (db, id, partnerId) => db.prepare(`SELECT * FROM adnet_payout_requests WHERE id = ? AND partner_id = ?`).bind(id, partnerId).first();
export const livePayoutOf = (db, partnerId) => db.prepare(`SELECT id, status FROM adnet_payout_requests WHERE partner_id = ? AND live = 1`).bind(partnerId).first();
export const listPartnerPayouts = (db, partnerId, limit = 50) => rows(db.prepare(`SELECT id, status, amount_micro, item_count, method_name, payee_hint, requested_at, paid_at, paid_date, txn_ref, closed_reason FROM adnet_payout_requests WHERE partner_id = ? ORDER BY requested_at DESC, id DESC LIMIT ?`).bind(partnerId, limit));
/** Available money that a payout could cover right now (approved earnings not yet in a payout), and how many earnings that is. */
export async function payableNow(db, partnerId) {
  const r = await db.prepare(`SELECT COALESCE(SUM(amount_micro), 0) AS s, COUNT(*) AS n FROM adnet_earnings WHERE partner_id = ? AND state = 'approved' AND payout_id IS NULL AND amount_micro > 0`).bind(partnerId).first();
  return { micro: num(r.s), count: num(r.n) };
}

const payoutWhere = ({ status, q, from, to, partnerId }) => {
  const where = []; const args = [];
  if (status) { where.push(`r.status = ?`); args.push(status); }
  if (partnerId) { where.push(`r.partner_id = ?`); args.push(partnerId); }
  if (from) { where.push(`r.requested_at >= ?`); args.push(`${from} 00:00:00`); }
  if (to) { where.push(`r.requested_at < datetime(?, '+1 day')`); args.push(`${to} 00:00:00`); }
  if (q) { const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`; where.push(`(p.email LIKE ? ESCAPE '\\' OR p.display_name LIKE ? ESCAPE '\\' OR r.txn_ref LIKE ? ESCAPE '\\' OR r.id LIKE ? ESCAPE '\\')`); args.push(like, like, like, like); }
  return { sql: where.length ? `WHERE ${where.join(" AND ")}` : "", args };
};
export async function listPayouts(db, filters, { limit, offset }) {
  const w = payoutWhere(filters);
  const total = num((await db.prepare(`SELECT COUNT(*) AS n FROM adnet_payout_requests r LEFT JOIN adnet_partners p ON p.id = r.partner_id ${w.sql}`).bind(...w.args).first()).n);
  const list = await rows(db.prepare(`SELECT r.id, r.partner_id, r.status, r.amount_micro, r.item_count, r.method_name, r.payee_hint, r.requested_at, r.approved_by, r.paid_by, r.paid_at, r.txn_ref, p.display_name, p.email
    FROM adnet_payout_requests r LEFT JOIN adnet_partners p ON p.id = r.partner_id ${w.sql} ORDER BY r.requested_at DESC, r.id DESC LIMIT ? OFFSET ?`).bind(...w.args, limit, offset));
  return { total, rows: list };
}
export async function payoutCounts(db) {
  const r = await rows(db.prepare(`SELECT status, COUNT(*) AS n, COALESCE(SUM(amount_micro), 0) AS s FROM adnet_payout_requests GROUP BY status`));
  return Object.fromEntries(r.map((x) => [x.status, { n: num(x.n), micro: num(x.s) }]));
}
export const payoutItemsSummary = async (db, id) => { const r = await db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(amount_micro), 0) AS s FROM adnet_payout_items WHERE payout_id = ?`).bind(id).first(); return { count: num(r.n), micro: num(r.s) }; };
export const listPayoutItems = (db, id, { limit, offset }) => rows(db.prepare(`SELECT i.visit_id, i.amount_micro, e.campaign_id, e.released_at FROM adnet_payout_items i LEFT JOIN adnet_earnings e ON e.visit_id = i.visit_id WHERE i.payout_id = ? ORDER BY e.released_at, i.visit_id LIMIT ? OFFSET ?`).bind(id, limit, offset));

/**
 * Creates a payout request that covers the partner's oldest available earnings (as many as fit in `capMicro` and `maxItems`) and moves that
 * amount from available to in_payout, all in ONE batch:
 *   payout row (guarded; the unique index allows one open payout per partner) -> items -> earnings.payout_id -> amount -> ledger reserve
 *   (only if the amount is at least the minimum and no more than the ledger's available balance) -> audit and notification (only if reserved).
 * Returns { ok: true } or { ok: false, error }. When the money could not be reserved the payout is closed at once ("aborted") and the earnings freed.
 */
export async function createPayout(db, p, { requestId }) {
  const id = p.id; const mine = `EXISTS (SELECT 1 FROM adnet_payout_requests WHERE id = ?)`;
  const reserved = `EXISTS (SELECT 1 FROM adnet_ledger WHERE ref = ? AND kind = 'payout_reserve' AND bucket = 'available')`;
  let r;
  try {
    r = await db.batch([
      db.prepare(`INSERT INTO adnet_payout_requests (id, partner_id, method_id, profile_id, method_name, payee_enc, payee_iv, payee_hint)
        SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT status FROM adnet_partners WHERE id = ?) = 'approved'
          AND EXISTS (SELECT 1 FROM adnet_payment_profiles WHERE id = ? AND partner_id = ? AND method_id = ? AND status = 'active' AND usable_after <= ?)
          AND EXISTS (SELECT 1 FROM adnet_payout_methods WHERE id = ? AND status = 'active')`)
        .bind(id, p.partnerId, p.methodId, p.profileId, p.methodName, p.payeeEnc, p.payeeIv, p.payeeHint, p.partnerId, p.profileId, p.partnerId, p.methodId, p.nowStr, p.methodId),
      db.prepare(`INSERT INTO adnet_payout_items (payout_id, visit_id, amount_micro)
        SELECT ?, visit_id, amount_micro FROM (SELECT visit_id, amount_micro, SUM(amount_micro) OVER (ORDER BY released_at, visit_id) AS run FROM adnet_earnings WHERE partner_id = ? AND state = 'approved' AND payout_id IS NULL AND amount_micro > 0)
        WHERE run <= ? AND ${mine} ORDER BY run LIMIT ?`).bind(id, p.partnerId, p.capMicro, id, p.maxItems),
      db.prepare(`UPDATE adnet_earnings SET payout_id = ? WHERE state = 'approved' AND payout_id IS NULL AND visit_id IN (SELECT visit_id FROM adnet_payout_items WHERE payout_id = ?)`).bind(id, id),
      db.prepare(`UPDATE adnet_payout_requests SET amount_micro = (SELECT COALESCE(SUM(amount_micro), 0) FROM adnet_payout_items WHERE payout_id = ?), item_count = (SELECT COUNT(*) FROM adnet_payout_items WHERE payout_id = ?) WHERE id = ?`).bind(id, id, id),
      db.prepare(`INSERT INTO adnet_ledger (partner_id, bucket, amount_micro, kind, ref, actor) SELECT partner_id, 'available', -amount_micro, 'payout_reserve', id, ? FROM adnet_payout_requests
        WHERE id = ? AND amount_micro > 0 AND amount_micro >= ? AND amount_micro <= (SELECT COALESCE(SUM(amount_micro), 0) FROM adnet_ledger WHERE partner_id = ? AND bucket = 'available')`).bind(`partner:${p.partnerId}`, id, p.minMicro, p.partnerId),
      db.prepare(`INSERT INTO adnet_ledger (partner_id, bucket, amount_micro, kind, ref, actor) SELECT partner_id, 'in_payout', amount_micro, 'payout_reserve', id, ? FROM adnet_payout_requests WHERE id = ? AND ${reserved}`).bind(`partner:${p.partnerId}`, id, id),
      db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, old_value, new_value, request_id) SELECT 'partner', ?, 'payout.request', 'payout', ?, NULL, 'requested', ? WHERE ${reserved}`).bind(p.partnerId, id, requestId || null, id),
      db.prepare(`INSERT INTO adnet_notifications (id, partner_id, kind, title, body) SELECT ?, partner_id, 'payout.requested', 'Payout requested', 'Your payout request was received. We will let you know when it is approved and paid.' FROM adnet_payout_requests WHERE id = ? AND ${reserved}`).bind(crypto.randomUUID(), id, id)
    ]);
  } catch (e) {
    if (/unique|constraint/i.test(String(e?.message))) return { ok: false, error: "payout_already_open" };
    throw e;
  }
  if (changed(r[0]) !== 1) return { ok: false, error: "not_allowed" };
  if (changed(r[4]) === 1) return { ok: true };
  // The earnings or balance changed between the check and the reservation: close the payout at once and free its earnings.
  await db.batch([
    db.prepare(`UPDATE adnet_earnings SET payout_id = NULL WHERE payout_id = ? AND NOT ${reserved}`).bind(id, id),
    db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, old_value, new_value, reason, request_id) SELECT 'system', 'payouts', 'payout.aborted', 'payout', ?, 'requested', 'cancelled', 'below_minimum_or_balance_changed', ? WHERE NOT ${reserved}`).bind(id, requestId || null, id),
    db.prepare(`UPDATE adnet_payout_requests SET status = 'cancelled', live = 0, closed_by = 'system', closed_at = CURRENT_TIMESTAMP, closed_reason = 'below_minimum_or_balance_changed' WHERE id = ? AND status = 'requested' AND NOT ${reserved}`).bind(id, id)
  ]);
  return { ok: false, error: "below_minimum" };
}

/**
 * One guarded step of the payout state machine (see TRANSITIONS). The audit row, the notification, the ledger rows, the freeing of
 * earnings and the status change are ONE batch and all depend on the payout still being in an expected status, so a second click does nothing.
 * `a` = { name, t, actor: {type, id}, requestId, reason, ref, paidDate, notice: {title, body}, dualMicro }.
 */
export async function transitionPayout(db, id, a) {
  const t = a.t; const actorKey = String(a.actor.id);
  let cond = `id = ? AND status IN (${t.from.map(() => "?").join(",")})`; const condArgs = [id, ...t.from];
  if (t.needsPartnerApproved) cond += ` AND EXISTS (SELECT 1 FROM adnet_partners p WHERE p.id = adnet_payout_requests.partner_id AND p.status = 'approved')`;
  if (t.pays) { cond += ` AND amount_micro = (SELECT COALESCE(SUM(amount_micro), 0) FROM adnet_payout_items WHERE payout_id = adnet_payout_requests.id) AND NOT (amount_micro >= ? AND approved_by = ?)`; condArgs.push(a.dualMicro, actorKey); }
  const here = `EXISTS (SELECT 1 FROM adnet_payout_requests WHERE ${cond})`;
  const stmts = [
    db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, old_value, new_value, reason, request_id) SELECT ?, ?, ?, 'payout', id, status, ?, ?, ? FROM adnet_payout_requests WHERE ${cond}`).bind(a.actor.type, actorKey, `payout.${a.name}`, t.to, a.reason || a.ref || null, a.requestId || null, ...condArgs)
  ];
  if (a.notice) stmts.push(db.prepare(`INSERT INTO adnet_notifications (id, partner_id, kind, title, body) SELECT ?, partner_id, ?, ?, ? FROM adnet_payout_requests WHERE ${cond}`).bind(crypto.randomUUID(), `payout.${t.to}`, a.notice.title, a.notice.body || null, ...condArgs));
  if (t.releases) {
    stmts.push(
      db.prepare(`INSERT INTO adnet_ledger (partner_id, bucket, amount_micro, kind, ref, reason, actor) SELECT partner_id, 'in_payout', -amount_micro, 'payout_release', id, ?, ? FROM adnet_payout_requests WHERE ${cond}`).bind(a.reason || null, `${a.actor.type}:${actorKey}`, ...condArgs),
      db.prepare(`INSERT INTO adnet_ledger (partner_id, bucket, amount_micro, kind, ref, reason, actor) SELECT partner_id, 'available', amount_micro, 'payout_release', id, ?, ? FROM adnet_payout_requests WHERE ${cond}`).bind(a.reason || null, `${a.actor.type}:${actorKey}`, ...condArgs),
      db.prepare(`UPDATE adnet_earnings SET payout_id = NULL WHERE payout_id = ? AND ${here}`).bind(id, ...condArgs)
    );
  }
  if (t.pays) stmts.push(
    db.prepare(`INSERT INTO adnet_ledger (partner_id, bucket, amount_micro, kind, ref, reason, actor) SELECT partner_id, 'in_payout', -amount_micro, 'payout_paid', id, ?, ? FROM adnet_payout_requests WHERE ${cond}`).bind(a.ref, `${a.actor.type}:${actorKey}`, ...condArgs),
    db.prepare(`INSERT INTO adnet_ledger (partner_id, bucket, amount_micro, kind, ref, reason, actor) SELECT partner_id, 'paid', amount_micro, 'payout_paid', id, ?, ? FROM adnet_payout_requests WHERE ${cond}`).bind(a.ref, `${a.actor.type}:${actorKey}`, ...condArgs)
  );
  const sets = { approve: [`approved_by = ?`, `approved_at = CURRENT_TIMESTAMP`], processing: [`processing_by = ?`, `processing_at = CURRENT_TIMESTAMP`], paid: [`paid_by = ?`, `paid_at = CURRENT_TIMESTAMP`, `paid_date = ?`, `txn_ref = ?`] }[a.name] || [`closed_by = ?`, `closed_at = CURRENT_TIMESTAMP`, `closed_reason = ?`];
  const setArgs = a.name === "paid" ? [actorKey, a.paidDate, a.ref] : a.name === "approve" || a.name === "processing" ? [actorKey] : [`${a.actor.type}:${actorKey}`, a.reason || null];
  stmts.push(db.prepare(`UPDATE adnet_payout_requests SET status = ?, live = ?, ${sets.join(", ")} WHERE ${cond}`).bind(t.to, ["requested", "approved", "processing"].includes(t.to) ? 1 : 0, ...setArgs, ...condArgs));
  try { const r = await db.batch(stmts); return { ok: changed(r[r.length - 1]) === 1 }; } catch (e) {
    if (/unique|constraint/i.test(String(e?.message))) return { ok: false, error: "transaction_reference_already_used" };
    throw e;
  }
}

// ---------- adjustments (a correction is a new ledger row; a clawback can take the available balance below zero)
// A credit (positive adjustment) must be payable: payouts are built from earnings rows, so a credit gets one (visit id "adj:<ref>", already
// approved and released). Without it the partner would see money in the available balance that no payout could ever cover.
export async function addAdjustment(db, { partnerId, amountMicro, reason, actorId, requestId }) {
  const id = crypto.randomUUID();
  await db.batch([
    db.prepare(`INSERT INTO adnet_ledger (partner_id, bucket, amount_micro, kind, ref, reason, actor) VALUES (?, 'available', ?, 'adjustment', ?, ?, ?)`).bind(partnerId, amountMicro, id, reason, `staff:${actorId}`),
    ...(amountMicro > 0 ? [db.prepare(`INSERT INTO adnet_earnings (visit_id, partner_id, campaign_id, site_id, amount_micro, rate_rule, state, reason, released_at) VALUES (?, ?, 'adjustment', 'adjustment', ?, 'adjustment', 'approved', ?, CURRENT_TIMESTAMP)`).bind(`adj:${id}`, partnerId, amountMicro, reason)] : []),
    db.prepare(`INSERT INTO adnet_notifications (id, partner_id, kind, title, body) VALUES (?, ?, 'ledger.adjustment', 'Your balance was adjusted', 'Your earnings balance was adjusted by our finance team. See your statement for the amount and reason.')`).bind(crypto.randomUUID(), partnerId),
    auditStatement(db, { actorType: "staff", actorId, action: "ledger.adjust", entityType: "partner", entityId: partnerId, newValue: String(amountMicro), reason, requestId })
  ]);
  return id;
}

// ---------- statements and reports
const OWED = `('pending', 'available', 'in_payout')`;
export async function statement(db, partnerId, { start, end }) {
  const one = async (sql, ...args) => num((await db.prepare(sql).bind(partnerId, ...args).first()).s);
  const opening = await one(`SELECT COALESCE(SUM(amount_micro), 0) AS s FROM adnet_ledger WHERE partner_id = ? AND bucket IN ${OWED} AND at < ?`, start);
  const earned = await one(`SELECT COALESCE(SUM(amount_micro), 0) AS s FROM adnet_ledger WHERE partner_id = ? AND kind = 'earn' AND at >= ? AND at < ?`, start, end);
  const reversals = await one(`SELECT COALESCE(SUM(amount_micro), 0) AS s FROM adnet_ledger WHERE partner_id = ? AND kind = 'reversal' AND at >= ? AND at < ?`, start, end);
  const adjustments = await one(`SELECT COALESCE(SUM(amount_micro), 0) AS s FROM adnet_ledger WHERE partner_id = ? AND kind = 'adjustment' AND at >= ? AND at < ?`, start, end);
  const paid = await one(`SELECT COALESCE(SUM(amount_micro), 0) AS s FROM adnet_ledger WHERE partner_id = ? AND kind = 'payout_paid' AND bucket = 'paid' AND at >= ? AND at < ?`, start, end);
  const closing = await one(`SELECT COALESCE(SUM(amount_micro), 0) AS s FROM adnet_ledger WHERE partner_id = ? AND bucket IN ${OWED} AND at < ?`, end);
  const payouts = await rows(db.prepare(`SELECT id, status, amount_micro, method_name, payee_hint, requested_at, paid_at, paid_date, txn_ref FROM adnet_payout_requests WHERE partner_id = ? AND ((requested_at >= ? AND requested_at < ?) OR (paid_at >= ? AND paid_at < ?)) ORDER BY requested_at, id LIMIT 200`).bind(partnerId, start, end, start, end));
  return { opening, earned, reversals, adjustments, paid, closing, consistent: opening + earned + reversals + adjustments - paid === closing, payouts };
}
export async function payoutReport(db, { from, to }) {
  const a = `${from} 00:00:00`, b = `${to} 23:59:59`;
  const byStatus = await rows(db.prepare(`SELECT status, COUNT(*) AS n, COALESCE(SUM(amount_micro), 0) AS s FROM adnet_payout_requests WHERE requested_at >= ? AND requested_at <= ? GROUP BY status ORDER BY status`).bind(a, b));
  const paidByMethod = await rows(db.prepare(`SELECT method_name, COUNT(*) AS n, COALESCE(SUM(amount_micro), 0) AS s FROM adnet_payout_requests WHERE status = 'paid' AND paid_at >= ? AND paid_at <= ? GROUP BY method_name ORDER BY s DESC`).bind(a, b));
  const liab = await rows(db.prepare(`SELECT bucket, COALESCE(SUM(amount_micro), 0) AS s FROM adnet_ledger GROUP BY bucket`));
  const owed = Object.fromEntries(liab.map((x) => [x.bucket, num(x.s)]));
  return { byStatus: byStatus.map((x) => ({ status: x.status, n: num(x.n), micro: num(x.s) })), paidByMethod: paidByMethod.map((x) => ({ method: x.method_name, n: num(x.n), micro: num(x.s) })), owed: { pending: owed.pending || 0, available: owed.available || 0, in_payout: owed.in_payout || 0, paid: owed.paid || 0 } };
}
export const listLedgerRange = (db, { partnerId, from, to, limit }) => rows(db.prepare(`SELECT l.id, l.at, l.partner_id, p.display_name, l.bucket, l.amount_micro, l.kind, l.visit_id, l.campaign_id, l.ref, l.reason FROM adnet_ledger l LEFT JOIN adnet_partners p ON p.id = l.partner_id
  WHERE (? IS NULL OR l.partner_id = ?) AND (? IS NULL OR l.at >= ?) AND (? IS NULL OR l.at < datetime(?, '+1 day')) ORDER BY l.id LIMIT ?`).bind(partnerId, partnerId, from ? `${from} 00:00:00` : null, from ? `${from} 00:00:00` : null, to ? `${to} 00:00:00` : null, to ? `${to} 00:00:00` : null, limit));

/**
 * Does the ledger agree with everything else? Every check compares two independent records of the same money. Returns a list of
 * problems (empty = everything agrees). Partner ids are listed so staff can look at the ledger for exactly those partners.
 */
export async function reconcile(db, { limit = 200 } = {}) {
  const ledger = new Map(); const get = (m, k) => m.get(k) || (m.set(k, {}), m.get(k));
  for (const r of await rows(db.prepare(`SELECT partner_id, bucket, COALESCE(SUM(amount_micro), 0) AS s FROM adnet_ledger GROUP BY partner_id, bucket`))) get(ledger, r.partner_id)[r.bucket] = num(r.s);
  const earn = new Map(); for (const r of await rows(db.prepare(`SELECT partner_id, COALESCE(SUM(CASE WHEN state = 'pending' THEN amount_micro END), 0) AS pending, COALESCE(SUM(CASE WHEN state = 'approved' AND payout_id IS NULL THEN amount_micro END), 0) AS free FROM adnet_earnings GROUP BY partner_id`))) earn.set(r.partner_id, { pending: num(r.pending), free: num(r.free) });
  // Credits that have their own earnings row are already counted in "free"; only clawbacks and older credits count here.
  const adj = new Map(); for (const r of await rows(db.prepare(`SELECT partner_id, COALESCE(SUM(amount_micro), 0) AS s FROM adnet_ledger WHERE kind = 'adjustment' AND bucket = 'available' AND NOT (amount_micro > 0 AND EXISTS (SELECT 1 FROM adnet_earnings e WHERE e.visit_id = 'adj:' || adnet_ledger.ref)) GROUP BY partner_id`))) adj.set(r.partner_id, num(r.s));
  const po = new Map(); for (const r of await rows(db.prepare(`SELECT partner_id, COALESCE(SUM(CASE WHEN live = 1 THEN amount_micro END), 0) AS live, COALESCE(SUM(CASE WHEN status = 'paid' THEN amount_micro END), 0) AS paid FROM adnet_payout_requests GROUP BY partner_id`))) po.set(r.partner_id, { live: num(r.live), paid: num(r.paid) });
  const issues = [];
  const partners = new Set([...ledger.keys(), ...earn.keys(), ...po.keys()]);
  for (const pid of partners) {
    const l = ledger.get(pid) || {}, e = earn.get(pid) || { pending: 0, free: 0 }, p = po.get(pid) || { live: 0, paid: 0 };
    const check = (what, ledgerValue, other) => { if (ledgerValue !== other) issues.push({ partnerId: pid, what, ledger: ledgerValue, expected: other }); };
    check("pending_vs_pending_earnings", l.pending || 0, e.pending);
    check("available_vs_free_earnings_plus_adjustments", l.available || 0, e.free + (adj.get(pid) || 0));
    check("in_payout_vs_open_payouts", l.in_payout || 0, p.live);
    check("paid_vs_paid_payouts", l.paid || 0, p.paid);
    if (issues.length >= limit) break;
  }
  for (const r of await rows(db.prepare(`SELECT r.id FROM adnet_payout_requests r WHERE r.status IN ('requested', 'approved', 'processing', 'paid') AND r.amount_micro != (SELECT COALESCE(SUM(amount_micro), 0) FROM adnet_payout_items WHERE payout_id = r.id) LIMIT 100`))) issues.push({ payoutId: r.id, what: "payout_amount_differs_from_its_items" });
  for (const r of await rows(db.prepare(`SELECT id FROM adnet_payout_requests WHERE status = 'paid' AND (txn_ref IS NULL OR paid_by IS NULL OR paid_date IS NULL) LIMIT 100`))) issues.push({ payoutId: r.id, what: "paid_payout_without_reference_or_payer" });
  for (const r of await rows(db.prepare(`SELECT DISTINCT e.payout_id AS id FROM adnet_earnings e JOIN adnet_payout_requests r ON r.id = e.payout_id WHERE r.status NOT IN ('requested', 'approved', 'processing', 'paid') LIMIT 100`))) issues.push({ payoutId: r.id, what: "earnings_still_tied_to_a_closed_payout" });
  return { ok: issues.length === 0, checkedPartners: partners.size, issues };
}
