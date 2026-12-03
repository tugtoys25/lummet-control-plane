// Staff view-as-customer (migration 0119). All SQL lives here; worker/staff-view-as.js holds the rules.
// The session id is the customer's login secret: it is read here only to be matched, never returned to a screen or written to the history table.

/** Creates the history row and the real customer session row in one atomic batch. */
export async function insertSession(env, { sessionId, impersonationId, adminId, userId, organizationId, reason, sensitive, startedAt, expiresAt, ipHash }) {
  const db = env.LUMMET_DB;
  await db.batch([
    db.prepare(
      `INSERT INTO customer_sessions (id, user_id, active_organization_id, expires_at, auth_method, impersonator_admin_id, impersonation_id, impersonation_reason, impersonation_sensitive)
       VALUES (?, ?, ?, ?, 'staff_view_as', ?, ?, ?, ?)`
    ).bind(sessionId, userId, organizationId || null, expiresAt, adminId, impersonationId, reason, sensitive ? 1 : 0),
    db.prepare(
      `INSERT INTO staff_view_as_sessions (id, admin_id, customer_user_id, organization_id, reason, sensitive_allowed, started_at, expires_at, ip_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(impersonationId, adminId, userId, organizationId || null, reason, sensitive ? 1 : 0, startedAt, expiresAt, ipHash || null)
  ]);
}

/** The impersonation facts of the session behind a cookie, or null when it is an ordinary session (or does not exist). */
export async function getBySessionId(env, sessionId) {
  return env.LUMMET_DB.prepare(
    `SELECT s.impersonation_id, s.impersonator_admin_id AS admin_id, s.impersonation_reason AS reason, s.impersonation_sensitive AS sensitive,
            s.expires_at, s.user_id, s.active_organization_id AS organization_id,
            u.email AS user_email, u.full_name AS user_full_name, u.status AS user_status,
            o.name AS organization_name
       FROM customer_sessions s
       JOIN customer_users u ON u.id = s.user_id
       LEFT JOIN organizations o ON o.id = s.active_organization_id
      WHERE s.id = ? AND s.impersonator_admin_id IS NOT NULL`
  ).bind(sessionId).first();
}

export async function getAdmin(env, adminId) {
  return env.LUMMET_DB.prepare(`SELECT id, email, role, status FROM lummet_admins WHERE id = ?`).bind(adminId).first();
}

/** Deletes the session row of one impersonation. Returns how many rows went (0 or 1). */
export async function deleteSessionByImpersonationId(env, impersonationId) {
  const r = await env.LUMMET_DB.prepare(`DELETE FROM customer_sessions WHERE impersonation_id = ?`).bind(impersonationId).run();
  return Number(r.meta?.changes || 0);
}

/** Deletes every live view-as session (kill switch: flag turned off, or one staff member's access removed). */
export async function deleteSessionsByAdmin(env, adminId) {
  const r = await env.LUMMET_DB.prepare(`DELETE FROM customer_sessions WHERE impersonator_admin_id = ?`).bind(adminId).run();
  return Number(r.meta?.changes || 0);
}

/** Stamps the history row once. A row that already ended keeps its first reason. */
export async function markEnded(env, { impersonationId, nowIso, endedReason, endedByAdminId = null }) {
  const r = await env.LUMMET_DB.prepare(
    `UPDATE staff_view_as_sessions SET ended_at = ?, ended_reason = ?, ended_by_admin_id = ? WHERE id = ? AND ended_at IS NULL`
  ).bind(nowIso, endedReason, endedByAdminId, impersonationId).run();
  return Number(r.meta?.changes || 0);
}

export async function getHistory(env, impersonationId) {
  return env.LUMMET_DB.prepare(`SELECT * FROM staff_view_as_sessions WHERE id = ?`).bind(impersonationId).first();
}

/** Newest first. adminId null means every staff member (super admin view). */
export async function listHistory(env, { adminId = null, limit = 50 } = {}) {
  const r = await env.LUMMET_DB.prepare(
    `SELECT h.id, h.admin_id, a.email AS admin_email, h.customer_user_id, u.email AS user_email, u.full_name AS user_full_name,
            h.organization_id, o.name AS organization_name, h.reason, h.sensitive_allowed, h.started_at, h.expires_at, h.ended_at, h.ended_reason,
            EXISTS (SELECT 1 FROM customer_sessions s WHERE s.impersonation_id = h.id) AS live
       FROM staff_view_as_sessions h
       LEFT JOIN lummet_admins a ON a.id = h.admin_id
       LEFT JOIN customer_users u ON u.id = h.customer_user_id
       LEFT JOIN organizations o ON o.id = h.organization_id
      ${adminId != null ? "WHERE h.admin_id = ?" : ""}
      ORDER BY h.started_at DESC, h.rowid DESC LIMIT ?`
  ).bind(...(adminId != null ? [adminId, limit] : [limit])).all();
  return r.results || [];
}

/** Open history rows whose hard expiry has passed (so they can be closed as "expired"). */
export async function closeExpired(env, nowIso) {
  const r = await env.LUMMET_DB.prepare(
    `UPDATE staff_view_as_sessions SET ended_at = expires_at, ended_reason = 'expired' WHERE ended_at IS NULL AND expires_at < ?`
  ).bind(nowIso).run();
  return Number(r.meta?.changes || 0);
}

export async function getOrganization(env, id) {
  return env.LUMMET_DB.prepare(`SELECT id, name, status FROM organizations WHERE id = ?`).bind(id).first();
}

/** The organization's owner (earliest), for "view this organization" when no person was named. */
export async function getOrganizationOwner(env, organizationId) {
  return env.LUMMET_DB.prepare(
    `SELECT u.id, u.email, u.full_name, u.status FROM organization_users ou JOIN customer_users u ON u.id = ou.user_id
      WHERE ou.organization_id = ? AND ou.role = 'owner' ORDER BY ou.rowid LIMIT 1`
  ).bind(organizationId).first();
}

export async function getUser(env, id) {
  return env.LUMMET_DB.prepare(`SELECT id, email, full_name, status FROM customer_users WHERE id = ?`).bind(id).first();
}

export async function getMembership(env, organizationId, userId) {
  return env.LUMMET_DB.prepare(`SELECT role FROM organization_users WHERE organization_id = ? AND user_id = ?`).bind(organizationId, userId).first();
}

export async function listMemberOrganizations(env, userId) {
  const r = await env.LUMMET_DB.prepare(
    `SELECT o.id, o.name, o.status, ou.role FROM organizations o JOIN organization_users ou ON ou.organization_id = o.id
      WHERE ou.user_id = ? ORDER BY o.created_at`
  ).bind(userId).all();
  return r.results || [];
}

/** Deletes support session rows whose hard expiry has passed (the customer-side sweep never reaches them if nobody comes back). */
export async function deleteExpiredSessions(env, nowIso) {
  const r = await env.LUMMET_DB.prepare(`DELETE FROM customer_sessions WHERE impersonator_admin_id IS NOT NULL AND expires_at < ?`).bind(nowIso).run();
  return Number(r.meta?.changes || 0);
}

/** One person's open support sessions right now (so the customer-facing code can say "a support session is open"). */
export async function countLiveForUser(env, userId) {
  const r = await env.LUMMET_DB.prepare(`SELECT COUNT(*) AS n FROM customer_sessions WHERE user_id = ? AND impersonator_admin_id IS NOT NULL`).bind(userId).first();
  return Number(r?.n || 0);
}
