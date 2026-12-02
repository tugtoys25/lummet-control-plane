// Partner Ads: SQL for the staff alerts feed (ADS_DB). One row per thing that happened; the id carries the thing, so a repeat is ignored.
const rows = async (stmt) => (await stmt.all()).results || [];
const one = (stmt) => stmt.first();
const changed = (r) => Number(r?.meta?.changes || 0);

/** Writes a notice once. Returns true when it is new. */
export async function create(db, n) {
  const r = await db.prepare(`INSERT OR IGNORE INTO adnet_staff_notices (id, kind, resource, title, body, link) VALUES (?, ?, ?, ?, ?, ?)`).bind(String(n.id).slice(0, 120), n.kind, n.resource, String(n.title).slice(0, 140), n.body ? String(n.body).slice(0, 400) : null, n.link || null).run();
  return changed(r) === 1;
}
const inList = (n) => Array(n).fill("?").join(",");
/** Notices of the given kinds-of-resource (the tokens this person may see), newest first, with whether `adminId` has read them. */
export const listFor = (db, tokens, adminId, { unreadOnly = false, limit, offset }) => tokens.length ? rows(db.prepare(`SELECT n.id, n.kind, n.resource, n.title, n.body, n.link, n.created_at, (r.notice_id IS NOT NULL) AS read FROM adnet_staff_notices n LEFT JOIN adnet_staff_notice_reads r ON r.notice_id = n.id AND r.admin_id = ? WHERE n.resource IN (${inList(tokens.length)})${unreadOnly ? " AND r.notice_id IS NULL" : ""} ORDER BY n.created_at DESC, n.id LIMIT ? OFFSET ?`).bind(String(adminId), ...tokens, limit, offset)) : Promise.resolve([]);
export const unreadCount = async (db, tokens, adminId) => tokens.length ? Number((await one(db.prepare(`SELECT COUNT(*) AS n FROM adnet_staff_notices n LEFT JOIN adnet_staff_notice_reads r ON r.notice_id = n.id AND r.admin_id = ? WHERE r.notice_id IS NULL AND n.created_at >= datetime('now', '-30 days') AND n.resource IN (${inList(tokens.length)})`).bind(String(adminId), ...tokens)))?.n || 0) : 0;
export const markRead = (db, ids, adminId) => db.batch(ids.map((id) => db.prepare(`INSERT OR IGNORE INTO adnet_staff_notice_reads (notice_id, admin_id) VALUES (?, ?)`).bind(id, String(adminId))));
export const markAllRead = (db, tokens, adminId) => tokens.length ? db.prepare(`INSERT OR IGNORE INTO adnet_staff_notice_reads (notice_id, admin_id) SELECT id, ? FROM adnet_staff_notices WHERE resource IN (${inList(tokens.length)}) AND created_at >= datetime('now', '-30 days')`).bind(String(adminId), ...tokens).run() : Promise.resolve();
export const unsentEmails = (db, limit) => rows(db.prepare(`SELECT id, kind, resource, title, body, link FROM adnet_staff_notices WHERE emailed_at IS NULL AND created_at >= datetime('now', '-2 days') ORDER BY created_at, id LIMIT ?`).bind(limit));
export const markEmailed = (db, id) => db.prepare(`UPDATE adnet_staff_notices SET emailed_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(id).run();
export const skipOldEmails = (db) => db.prepare(`UPDATE adnet_staff_notices SET emailed_at = CURRENT_TIMESTAMP WHERE emailed_at IS NULL`).run();
export const prune = (db) => db.prepare(`DELETE FROM adnet_staff_notices WHERE created_at < datetime('now', '-120 days')`).run().then(() => db.prepare(`DELETE FROM adnet_staff_notice_reads WHERE notice_id NOT IN (SELECT id FROM adnet_staff_notices)`).run());

// ---------- what is waiting (the scan): recent only, so switching this on never floods old news
const W = "-3 days";
export const newPartners = (db) => rows(db.prepare(`SELECT id, display_name FROM adnet_partners WHERE status = 'pending' AND created_at >= datetime('now', '${W}') ORDER BY created_at LIMIT 40`));
export const newSites = (db) => rows(db.prepare(`SELECT id, name, host, tenant_id FROM adnet_sites WHERE status = 'pending' AND created_at >= datetime('now', '${W}') ORDER BY created_at LIMIT 40`));
export const newCampaigns = (db) => rows(db.prepare(`SELECT c.id, c.name, p.display_name AS partner FROM adnet_campaigns c LEFT JOIN adnet_partners p ON p.id = c.partner_id WHERE c.status = 'pending_approval' AND c.created_at >= datetime('now', '${W}') ORDER BY c.created_at LIMIT 40`));
export const newPayouts = (db) => rows(db.prepare(`SELECT r.id, r.amount_micro, p.display_name AS partner FROM adnet_payout_requests r LEFT JOIN adnet_partners p ON p.id = r.partner_id WHERE r.status = 'requested' AND r.requested_at >= datetime('now', '${W}') ORDER BY r.requested_at LIMIT 40`));
export const newClaims = (db) => rows(db.prepare(`SELECT c.id, p.display_name AS partner FROM adnet_claims c LEFT JOIN adnet_partners p ON p.id = c.partner_id WHERE c.status = 'open' AND c.created_at >= datetime('now', '${W}') ORDER BY c.created_at LIMIT 40`));
export const heldReferrals = (db) => rows(db.prepare(`SELECT p.id, p.display_name, r.display_name AS referrer FROM adnet_partners p LEFT JOIN adnet_partners r ON r.id = p.referred_by WHERE p.referred_by IS NOT NULL AND p.referral_review = 1 AND p.referred_at >= datetime('now', '${W}') LIMIT 40`));
export const clawReviews = (db) => rows(db.prepare(`SELECT visit_id, amount_micro FROM adnet_referral_commissions WHERE status = 'clawback_review' AND created_at >= datetime('now', '${W}') LIMIT 40`));

/** Staff (control plane database) who may read one of these permission resources: super admins and everyone allowed to read it. */
export const staffEmails = (cpDb, resources) => rows(cpDb.prepare(`SELECT DISTINCT a.email FROM lummet_admins a WHERE a.role IN ('super_admin', 'master_admin') OR EXISTS (SELECT 1 FROM lummet_admin_permissions p WHERE p.admin_id = a.id AND p.area = 'platform' AND p.action = 'read' AND p.allowed = 1 AND p.resource IN (${inList(resources.length)}))`).bind(...resources));
