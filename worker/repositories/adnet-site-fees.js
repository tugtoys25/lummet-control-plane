// Partner Ads phase 27: SQL for the two owner tools that follow the cost statement (ADS_DB). Additive only: nothing here changes an existing table's meaning.
//   previewFees / prepareFees   work out the monthly fee for each partner-added site (a percentage of what promoters earned on it) and freeze it
//   chargeFee                   take one prepared fee from the owner's AVAILABLE balance as one negative ledger adjustment (never below zero)
//   waiveFee                    cancel one prepared fee with a written reason
//   mergeSites                  fold a partner's duplicate site into another site of the same partner, without rewriting any history
// Every money or ownership change is ONE guarded batch: the history row, the ledger row and the notice carry the same guard as the change, so they exist only if the change happened.
// Same output as formatMoney in worker/adnet/money.js. Repositories may only import each other, so the few lines are repeated here.
const formatMoney = (micro) => {
  const n = Number(micro) || 0, sign = n < 0 ? "-" : "", a = Math.abs(n);
  const frac = String(a % 1000000).padStart(6, "0").replace(/0+$/, "").padEnd(2, "0");
  return `${sign}$${Math.floor(a / 1000000).toLocaleString("en-US")}.${frac}`;
};

const rows = async (stmt) => (await stmt.all()).results || [];
const changed = (r) => Number(r?.meta?.changes || 0);
const ID_RE = /^[A-Za-z0-9-]{8,64}$/;
export const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const FEE_STATUSES = ["open", "charged", "waived"];

/** 'YYYY-MM' -> { start, end } as the timestamps the earnings table uses (UTC, end exclusive). Null when it is not a month. */
export function monthBounds(period) {
  if (!PERIOD_RE.test(String(period || ""))) return null;
  const [y, m] = period.split("-").map(Number);
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
  return { start: `${period}-01 00:00:00`, end: `${next}-01 00:00:00` };
}
/** The calendar month before `now` (the newest month that is completely over). */
export function lastFullMonth(now = Date.now()) {
  const d = new Date(now); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
}
/** A month may be prepared only when it is completely over (so its earnings can still change otherwise). */
export const monthIsOver = (period, now = Date.now()) => { const b = monthBounds(period); return !!b && Date.parse(`${b.end.replace(" ", "T")}Z`) <= now; };

// What promoters earned on each partner-added site in the month. The owner's own earnings on their own site and earnings that were reversed do not count.
const BASIS = `SELECT s.id AS site_id, s.owner_partner_id, s.host, SUM(e.amount_micro) AS basis_micro, COUNT(*) AS visits
  FROM adnet_earnings e JOIN adnet_sites s ON s.id = e.site_id
  WHERE s.owner_partner_id IS NOT NULL AND s.tenant_id IS NULL AND e.partner_id <> s.owner_partner_id
    AND e.state IN ('pending', 'approved') AND e.amount_micro > 0 AND e.created_at >= ? AND e.created_at < ?
  GROUP BY s.id`;

/** What preparing the month would add (sites that have no fee row for it yet). Read only. */
export async function previewFees(db, { period, percent }) {
  const b = monthBounds(period); const pct = Math.floor(Number(percent) || 0);
  if (!b || pct < 1 || pct > 100) return [];
  return (await rows(db.prepare(`SELECT x.site_id, x.owner_partner_id, x.host, x.basis_micro, x.visits, (x.basis_micro * ? / 100) AS fee_micro, p.display_name AS owner_name
    FROM (${BASIS}) x LEFT JOIN adnet_partners p ON p.id = x.owner_partner_id
    WHERE (x.basis_micro * ? / 100) > 0 AND NOT EXISTS (SELECT 1 FROM adnet_site_fees f WHERE f.site_id = x.site_id AND f.period = ?) ORDER BY fee_micro DESC, x.site_id LIMIT 500`).bind(pct, b.start, b.end, pct, period)))
    .map((r) => ({ ...r, basis_micro: Number(r.basis_micro), fee_micro: Math.floor(Number(r.fee_micro)), visits: Number(r.visits) }));
}

/** Freeze the month: one fee row per site that has a fee above zero. A site that already has a row for the month is left alone (so running it twice is harmless). Returns how many rows were added. */
export async function prepareFees(db, { period, percent, actorId, requestId }) {
  const b = monthBounds(period); const pct = Math.floor(Number(percent) || 0);
  if (!b || pct < 1 || pct > 100) return 0;
  const r = await db.prepare(`INSERT OR IGNORE INTO adnet_site_fees (id, site_id, owner_partner_id, period, basis_micro, percent, fee_micro, actor)
    SELECT 'sf-' || lower(hex(randomblob(10))), x.site_id, x.owner_partner_id, ?, x.basis_micro, ?, (x.basis_micro * ? / 100), ?
    FROM (${BASIS}) x WHERE (x.basis_micro * ? / 100) > 0`).bind(period, pct, pct, `staff:${actorId}`, b.start, b.end, pct).run();
  const n = changed(r);
  if (n > 0) await db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, old_value, new_value, reason, request_id) VALUES ('staff', ?, 'site_fee.prepared', 'site_fee_period', ?, NULL, ?, ?, ?)`).bind(String(actorId), period, String(n), `${pct}%`, requestId || null).run();
  return n;
}

const FEE_COLUMNS = `f.*, s.host, s.name AS site_name, p.display_name AS owner_name, p.email AS owner_email,
  (SELECT COALESCE(SUM(l.amount_micro), 0) FROM adnet_ledger l WHERE l.partner_id = f.owner_partner_id AND l.bucket = 'available') AS owner_available_micro`;
export const getFee = (db, id) => (ID_RE.test(String(id || ""))
  ? db.prepare(`SELECT ${FEE_COLUMNS} FROM adnet_site_fees f LEFT JOIN adnet_sites s ON s.id = f.site_id LEFT JOIN adnet_partners p ON p.id = f.owner_partner_id WHERE f.id = ?`).bind(id).first()
  : Promise.resolve(null));
export const listFees = (db, { period = "", status = "", limit = 200 } = {}) => rows(db.prepare(`SELECT ${FEE_COLUMNS} FROM adnet_site_fees f LEFT JOIN adnet_sites s ON s.id = f.site_id LEFT JOIN adnet_partners p ON p.id = f.owner_partner_id
  WHERE (? = '' OR f.period = ?) AND (? = '' OR f.status = ?) ORDER BY f.period DESC, f.fee_micro DESC, f.id LIMIT ?`).bind(period, period, status, status, Math.max(1, Math.min(500, Number(limit) || 200))));
/** Months that have fee rows, newest first (for the month picker). */
export const feePeriods = async (db) => (await rows(db.prepare(`SELECT period, COUNT(*) AS fees, COALESCE(SUM(fee_micro), 0) AS fee_micro, COALESCE(SUM(CASE WHEN status = 'open' THEN fee_micro END), 0) AS open_micro FROM adnet_site_fees GROUP BY period ORDER BY period DESC LIMIT 24`)))
  .map((r) => ({ period: r.period, fees: Number(r.fees), fee_micro: Number(r.fee_micro), open_micro: Number(r.open_micro) }));

/**
 * Take one prepared fee from the owner's available balance. All or nothing: it needs the fee to be open AND the available balance to cover it, and it never takes the balance below zero.
 * The history row and the ledger row (a negative 'adjustment' with ref 'sitefee:<id>') carry the same guard; the partner's notice exists only if that ledger row does; the fee turns to charged last, only if the ledger row exists.
 * Returns { ok } or { ok:false, error } with error one of: not_found, not_open, insufficient_balance.
 */
export async function chargeFee(db, { feeId, actorId, requestId }) {
  const fee = await getFee(db, feeId);
  if (!fee) return { ok: false, error: "not_found" };
  if (fee.status !== "open") return { ok: false, error: "not_open" };
  const cond = `f.id = ? AND f.status = 'open' AND f.fee_micro > 0 AND (SELECT COALESCE(SUM(l.amount_micro), 0) FROM adnet_ledger l WHERE l.partner_id = f.owner_partner_id AND l.bucket = 'available') >= f.fee_micro`;
  const ref = `sitefee:${fee.id}`;
  const reason = `Site promotion fee ${fee.period} for ${fee.host || fee.site_id} (${fee.percent}% of ${formatMoney(Number(fee.basis_micro))})`.slice(0, 300);
  const body = `${formatMoney(Number(fee.fee_micro))} was taken from your available balance: the promotion fee for ${fee.host || "your site"} in ${fee.period} (${fee.percent}% of the ${formatMoney(Number(fee.basis_micro))} that promoters earned on it). See your statement.`;
  const r = await db.batch([
    db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, old_value, new_value, reason, request_id) SELECT 'staff', ?, 'site_fee.charged', 'site_fee', f.id, 'open', 'charged', ?, ? FROM adnet_site_fees f WHERE ${cond}`).bind(String(actorId), reason, requestId || null, fee.id),
    db.prepare(`INSERT INTO adnet_ledger (partner_id, bucket, amount_micro, kind, ref, reason, actor) SELECT f.owner_partner_id, 'available', -f.fee_micro, 'adjustment', ?, ?, ? FROM adnet_site_fees f WHERE ${cond}`).bind(ref, reason, `staff:${actorId}`, fee.id),
    db.prepare(`INSERT OR IGNORE INTO adnet_notifications (id, partner_id, kind, title, body) SELECT ?, f.owner_partner_id, 'ledger.adjustment', 'A site promotion fee was taken from your balance', ? FROM adnet_site_fees f WHERE f.id = ? AND f.status = 'open' AND EXISTS (SELECT 1 FROM adnet_ledger l WHERE l.ref = ? AND l.kind = 'adjustment')`).bind(`site-fee:${fee.id}`, body, fee.id, ref),
    db.prepare(`UPDATE adnet_site_fees SET status = 'charged', settled_at = CURRENT_TIMESTAMP, actor = ? WHERE id = ? AND status = 'open' AND EXISTS (SELECT 1 FROM adnet_ledger l WHERE l.ref = ? AND l.kind = 'adjustment')`).bind(`staff:${actorId}`, fee.id, ref)
  ]);
  if (changed(r[3]) === 1) return { ok: true, fee };
  const now = await getFee(db, fee.id);
  return { ok: false, error: now && now.status !== "open" ? "not_open" : "insufficient_balance" };
}

/** Cancel one open fee. The written reason is kept on the fee and in the history. */
export async function waiveFee(db, { feeId, reason, actorId, requestId }) {
  const r = await db.batch([
    db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, old_value, new_value, reason, request_id) SELECT 'staff', ?, 'site_fee.waived', 'site_fee', id, 'open', 'waived', ?, ? FROM adnet_site_fees WHERE id = ? AND status = 'open'`).bind(String(actorId), reason, requestId || null, feeId),
    db.prepare(`UPDATE adnet_site_fees SET status = 'waived', note = ?, settled_at = CURRENT_TIMESTAMP, actor = ? WHERE id = ? AND status = 'open'`).bind(reason, `staff:${actorId}`, feeId)
  ]);
  return changed(r[1]) === 1;
}

// ---------- merging two sites
// Both sites are partner-added, not hosted by Lummet, owned by the SAME partner, neither is merged already, the target is not switched off, and the source has no campaign that is still live.
const MERGE_GUARD = `EXISTS (SELECT 1 FROM adnet_sites src, adnet_sites tgt WHERE src.id = ? AND tgt.id = ? AND src.id <> tgt.id
  AND src.owner_partner_id IS NOT NULL AND src.owner_partner_id = tgt.owner_partner_id AND src.tenant_id IS NULL AND tgt.tenant_id IS NULL
  AND src.merged_into IS NULL AND tgt.merged_into IS NULL AND tgt.status <> 'disabled'
  AND NOT EXISTS (SELECT 1 FROM adnet_campaigns c WHERE c.site_id = src.id AND c.status IN ('draft', 'pending_approval', 'active', 'paused')))`;

/** Why a merge cannot happen, in words staff can act on; null when it can. */
export async function mergeBlocker(db, sourceId, targetId) {
  const [src, tgt] = await Promise.all([db.prepare(`SELECT * FROM adnet_sites WHERE id = ?`).bind(sourceId).first(), db.prepare(`SELECT * FROM adnet_sites WHERE id = ?`).bind(targetId).first()]);
  if (!src || !tgt) return "no_site_with_that_id_or_address";
  if (src.id === tgt.id) return "choose_a_different_site_to_merge_into";
  if (!src.owner_partner_id || !tgt.owner_partner_id) return "only_partner_added_sites_can_be_merged";
  if (src.tenant_id || tgt.tenant_id) return "a_site_hosted_by_lummet_cannot_be_merged";
  if (src.owner_partner_id !== tgt.owner_partner_id) return "both_sites_must_belong_to_the_same_partner_move_one_first";
  if (src.merged_into || tgt.merged_into) return "a_site_that_was_already_merged_cannot_be_merged_again";
  if (tgt.status === "disabled") return "the_site_to_merge_into_is_switched_off";
  const live = await db.prepare(`SELECT COUNT(*) AS n FROM adnet_campaigns WHERE site_id = ? AND status IN ('draft', 'pending_approval', 'active', 'paused')`).bind(src.id).first();
  if (Number(live?.n) > 0) return "finish_or_complete_the_campaigns_of_the_site_first";
  return null;
}

/**
 * Fold `sourceId` into `targetId`. Moved: the page list (pages that no campaign or link uses and whose path the target does not have), the banners, and the landing counts (added to the target's).
 * NOT moved, on purpose: visits, earnings, links, campaigns and the ledger stay where they are, so no past number changes. The source is switched off and marked as merged.
 * One batch: the source row is updated last, and every earlier statement carries the same guard, so a refused merge writes nothing. Returns true when the merge happened.
 */
export async function mergeSites(db, { sourceId, targetId, reason, actorId, requestId }) {
  const g = [sourceId, targetId];
  const r = await db.batch([
    db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, old_value, new_value, reason, request_id) SELECT 'staff', ?, 'site.merged', 'site', ?, ?, ?, ?, ? WHERE ${MERGE_GUARD}`).bind(String(actorId), sourceId, sourceId, targetId, reason, requestId || null, ...g),
    db.prepare(`INSERT INTO adnet_site_landings (site_id, day, path, hits) SELECT ?, l.day, l.path, l.hits FROM adnet_site_landings l WHERE l.site_id = ? AND ${MERGE_GUARD} ON CONFLICT(site_id, day, path) DO UPDATE SET hits = adnet_site_landings.hits + excluded.hits`).bind(targetId, sourceId, ...g),
    db.prepare(`DELETE FROM adnet_site_landings WHERE site_id = ? AND ${MERGE_GUARD}`).bind(sourceId, ...g),
    db.prepare(`UPDATE adnet_site_pages SET site_id = ? WHERE site_id = ? AND path NOT IN (SELECT t.path FROM adnet_site_pages t WHERE t.site_id = ?)
      AND NOT EXISTS (SELECT 1 FROM adnet_campaigns c WHERE c.page_id = adnet_site_pages.id) AND NOT EXISTS (SELECT 1 FROM adnet_links k WHERE k.page_id = adnet_site_pages.id) AND ${MERGE_GUARD}`).bind(targetId, sourceId, targetId, ...g),
    db.prepare(`UPDATE adnet_creatives SET site_id = ? WHERE site_id = ? AND ${MERGE_GUARD}`).bind(targetId, sourceId, ...g),
    db.prepare(`UPDATE adnet_sites SET status = 'disabled', merged_into = ?, merged_at = CURRENT_TIMESTAMP WHERE id = ? AND ${MERGE_GUARD}`).bind(targetId, sourceId, ...g)
  ]);
  return changed(r[5]) === 1;
}
export const mergedSites = (db, targetId) => rows(db.prepare(`SELECT id, host, merged_at FROM adnet_sites WHERE merged_into = ? ORDER BY merged_at DESC LIMIT 20`).bind(targetId));

/** A site typed in by id or by address (for the merge form). Returns the site row or null. */
export async function findSiteRef(db, input) {
  const v = String(input ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "").slice(0, 253);
  if (!v) return null;
  if (v.includes(".")) return (await db.prepare(`SELECT * FROM adnet_sites WHERE host = ? COLLATE NOCASE`).bind(v).first()) || null;
  return ID_RE.test(v) ? ((await db.prepare(`SELECT * FROM adnet_sites WHERE id = ?`).bind(v).first()) || null) : null;
}
