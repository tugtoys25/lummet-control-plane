// Partner Ads: SQL for the owner tools that follow phase 26 (ADS_DB). Additive only: nothing here changes an existing table.
//   transferSite          staff move a partner-added site to another approved partner (written reason, kept in the history)
//   findPartnerRef        find a partner by id or e-mail address (for the transfer form)
//   weeklyOwnerActivity   what happened on each approved partner-owned site in the last 7 days (for the weekly notice)
//   ownerCostStatement    what promotion on partner-owned sites cost Lummet (promoter earnings), per site (staff only, for invoicing off-platform)
import { getPartner, findPartnerByEmail } from "./adnet.js";

const rows = async (stmt) => (await stmt.all()).results || [];
const changed = (r) => Number(r?.meta?.changes || 0);
const ID_RE = /^[A-Za-z0-9-]{8,64}$/;
export const COST_DAY_CHOICES = [7, 30, 90];

/** A partner typed in by id or by e-mail address. Returns the partner row or null. */
export async function findPartnerRef(db, input) {
  const v = String(input ?? "").trim().slice(0, 254);
  if (!v) return null;
  if (v.includes("@")) return (await findPartnerByEmail(db, v.toLowerCase())) || null;
  return ID_RE.test(v) ? ((await getPartner(db, v)) || null) : null;
}

/**
 * Staff move a site a partner added to another partner. Guarded in SQL (the history row carries the same guard as the update, so it exists only if the move happened):
 * the site is partner-owned and not hosted by Lummet, the new owner is a different, approved partner and is still below the site limit.
 * Returns true when the site was moved by this call.
 */
export async function transferSite(db, { siteId, toPartnerId, reason, actorId, requestId, limit }) {
  const guard = `id = ? AND owner_partner_id IS NOT NULL AND tenant_id IS NULL AND merged_into IS NULL AND owner_partner_id <> ? AND EXISTS (SELECT 1 FROM adnet_partners WHERE id = ? AND status = 'approved') AND (SELECT COUNT(*) FROM adnet_sites WHERE owner_partner_id = ? AND merged_into IS NULL) < ?`;
  const g = [siteId, toPartnerId, toPartnerId, toPartnerId, Math.max(1, Number(limit) || 1)];
  const r = await db.batch([
    db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, old_value, new_value, reason, request_id) SELECT 'staff', ?, 'site.transferred', 'site', ?, owner_partner_id, ?, ?, ? FROM adnet_sites WHERE ${guard}`).bind(String(actorId), siteId, toPartnerId, reason, requestId || null, ...g),
    db.prepare(`UPDATE adnet_sites SET owner_partner_id = ? WHERE ${guard}`).bind(toPartnerId, ...g)
  ]);
  return changed(r[1]) === 1;
}

/** Approved partner-owned sites (after `afterId`, in id order) with their last-7-days activity. The caller skips sites with nothing to report. */
export const weeklyOwnerActivity = (db, { afterId = "", limit = 100 } = {}) => rows(db.prepare(`SELECT s.id, s.host, s.owner_partner_id,
  (SELECT COALESCE(SUM(l.hits), 0) FROM adnet_site_landings l WHERE l.site_id = s.id AND l.day >= date('now', '-7 days')) AS landings,
  (SELECT COUNT(DISTINCT l.path) FROM adnet_site_landings l WHERE l.site_id = s.id AND l.day >= date('now', '-7 days')) AS paths,
  (SELECT COUNT(*) FROM adnet_visits v WHERE v.site_id = s.id AND v.clicked_at >= datetime('now', '-7 days')) AS clicks,
  (SELECT COUNT(*) FROM adnet_visits v WHERE v.site_id = s.id AND v.status = 'qualified' AND v.clicked_at >= datetime('now', '-7 days')) AS qualified
  FROM adnet_sites s WHERE s.owner_partner_id IS NOT NULL AND s.tenant_id IS NULL AND s.status = 'approved' AND s.id > ? ORDER BY s.id LIMIT ?`).bind(afterId, Math.max(1, Math.min(500, Number(limit) || 100))));

/**
 * What promotion on partner-owned sites cost Lummet in the last `days` days: the earnings (pending or released, not reversed) of promoters whose visits landed on the site.
 * Read only. It charges nobody: staff use it to invoice off-platform. Promoter identities are not included.
 */
export const ownerCostStatement = (db, days = 30) => rows(db.prepare(`SELECT s.id AS site_id, s.host, s.name, s.owner_partner_id, p.display_name AS owner_name, p.email AS owner_email,
  COUNT(*) AS visits, COALESCE(SUM(e.amount_micro), 0) AS amount_micro
  FROM adnet_earnings e JOIN adnet_sites s ON s.id = e.site_id LEFT JOIN adnet_partners p ON p.id = s.owner_partner_id
  WHERE s.owner_partner_id IS NOT NULL AND e.state IN ('pending', 'approved') AND e.amount_micro > 0 AND e.created_at >= datetime('now', ?)
  GROUP BY s.id ORDER BY amount_micro DESC, s.id LIMIT 500`).bind(`-${COST_DAY_CHOICES.includes(Number(days)) ? Number(days) : 30} days`));
