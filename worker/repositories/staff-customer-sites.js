// Staff site creation and assignment (migration 0117). All SQL lives here; worker/staff-customer-sites.js holds the rules.

const like = (q) => `%${String(q).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export async function getOrganization(env, id) {
  return env.LUMMET_DB.prepare(`SELECT id, name, slug, status FROM organizations WHERE id = ?`).bind(id).first();
}

export async function getUser(env, id) {
  return env.LUMMET_DB.prepare(`SELECT id, email, full_name, status FROM customer_users WHERE id = ?`).bind(id).first();
}

export async function getMembership(env, organizationId, userId) {
  return env.LUMMET_DB.prepare(`SELECT role FROM organization_users WHERE organization_id = ? AND user_id = ?`).bind(organizationId, userId).first();
}

/** Active organizations a person OWNS (the ones a site can be assigned "to that person" without asking which). */
export async function listOwnedActiveOrganizations(env, userId) {
  const r = await env.LUMMET_DB.prepare(
    `SELECT o.id, o.name, o.slug FROM organizations o JOIN organization_users ou ON ou.organization_id = o.id
      WHERE ou.user_id = ? AND ou.role = 'owner' AND o.status = 'active' ORDER BY o.created_at`
  ).bind(userId).all();
  return r.results || [];
}

export async function searchUsers(env, q, limit = 20) {
  const r = await env.LUMMET_DB.prepare(
    `SELECT id, email, full_name, status FROM customer_users WHERE email LIKE ? ESCAPE '\\' OR full_name LIKE ? ESCAPE '\\' ORDER BY email LIMIT ?`
  ).bind(like(q), like(q), limit).all();
  const users = r.results || [];
  for (const u of users) {
    const o = await env.LUMMET_DB.prepare(
      `SELECT o.id, o.name, o.status, ou.role FROM organizations o JOIN organization_users ou ON ou.organization_id = o.id WHERE ou.user_id = ? ORDER BY o.created_at`
    ).bind(u.id).all();
    u.organizations = o.results || [];
  }
  return users;
}

export async function searchOrganizations(env, q, limit = 20) {
  const r = await env.LUMMET_DB.prepare(
    `SELECT o.id, o.name, o.slug, o.status,
            (SELECT u.email FROM organization_users ou JOIN customer_users u ON u.id = ou.user_id WHERE ou.organization_id = o.id AND ou.role = 'owner' ORDER BY ou.created_at LIMIT 1) AS owner_email,
            (SELECT COUNT(*) FROM sites s WHERE s.organization_id = o.id AND s.status NOT IN ('deleted')) AS site_count
       FROM organizations o WHERE o.name LIKE ? ESCAPE '\\' OR o.slug LIKE ? ESCAPE '\\' OR o.id = ? ORDER BY o.name LIMIT ?`
  ).bind(like(q), like(q), q, limit).all();
  return r.results || [];
}

export async function searchSites(env, q, limit = 30) {
  const r = await env.LUMMET_DB.prepare(
    `SELECT s.id, s.name, s.slug, s.status, s.organization_id, o.name AS organization_name
       FROM sites s LEFT JOIN organizations o ON o.id = s.organization_id
      WHERE s.status != 'deleted' AND (s.name LIKE ? ESCAPE '\\' OR s.slug LIKE ? ESCAPE '\\' OR s.id = ?) ORDER BY s.name LIMIT ?`
  ).bind(like(q), like(q), q, limit).all();
  return r.results || [];
}

export async function getSite(env, siteId) {
  return env.LUMMET_DB.prepare(`SELECT id, organization_id, name, slug, status, tenant_id, platform_domain_id FROM sites WHERE id = ?`).bind(siteId).first();
}

export async function countOpenJobs(env, siteId) {
  const r = await env.LUMMET_DB.prepare(`SELECT COUNT(*) c FROM jobs WHERE site_id = ? AND status IN ('queued','running','waiting','retrying')`).bind(siteId).first();
  return r?.c || 0;
}

export async function hasOpenDomainMove(env, siteId) {
  return !!(await env.LUMMET_DB.prepare(`SELECT 1 FROM site_domain_moves WHERE site_id = ? AND state IN ('running','failed')`).bind(siteId).first().catch(() => null));
}

export async function hasOpenHostingTransfer(env, siteId) {
  return !!(await env.LUMMET_DB.prepare(`SELECT 1 FROM site_hosting_transfers WHERE site_id = ? AND status IN ('queued','running','failed')`).bind(siteId).first().catch(() => null));
}

export async function countSiteApiKeys(env, siteId) {
  const r = await env.LUMMET_DB.prepare(`SELECT COUNT(*) c FROM customer_api_keys WHERE site_id = ? AND status = 'active'`).bind(siteId).first();
  return r?.c || 0;
}

export async function countSiteBackups(env, siteId) {
  const r = await env.LUMMET_DB.prepare(`SELECT COUNT(*) c FROM site_backups WHERE site_id = ?`).bind(siteId).first().catch(() => ({ c: 0 }));
  return r?.c || 0;
}

export async function countActiveHostBindings(env, siteId) {
  const r = await env.LUMMET_DB.prepare(`SELECT COUNT(*) c FROM platform_host_bindings WHERE site_id = ? AND status != 'removed'`).bind(siteId).first().catch(() => ({ c: 0 }));
  return r?.c || 0;
}

/**
 * The move itself, in ONE atomic batch: the site changes organization, its stored backups follow it, API keys scoped to just this
 * site are revoked (they belong to the previous organization's credentials), and the assignment is recorded. Guarded on the
 * organization the preview saw, so two staff members assigning at the same time cannot both succeed.
 */
export async function applyAssignment(env, { id, siteId, fromOrganizationId, toOrganizationId, toUserId, reason, assignedBy, summary }) {
  const db = env.LUMMET_DB;
  const results = await db.batch([
    db.prepare(`UPDATE sites SET organization_id = ? WHERE id = ? AND organization_id = ?`).bind(toOrganizationId, siteId, fromOrganizationId),
    db.prepare(`UPDATE site_backups SET organization_id = ? WHERE site_id = ? AND organization_id = ? AND EXISTS (SELECT 1 FROM sites WHERE id = ? AND organization_id = ?)`).bind(toOrganizationId, siteId, fromOrganizationId, siteId, toOrganizationId),
    db.prepare(`UPDATE customer_api_keys SET status = 'revoked', revoked_at = CURRENT_TIMESTAMP WHERE site_id = ? AND status = 'active' AND EXISTS (SELECT 1 FROM sites WHERE id = ? AND organization_id = ?)`).bind(siteId, siteId, toOrganizationId),
    db.prepare(
      `INSERT INTO site_assignments (id, site_id, from_organization_id, to_organization_id, to_user_id, reason, assigned_by, summary_json)
       SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM sites WHERE id = ? AND organization_id = ?)`
    ).bind(id, siteId, fromOrganizationId, toOrganizationId, toUserId || null, reason, assignedBy, JSON.stringify(summary || {}), siteId, toOrganizationId)
  ]);
  return (results[0]?.meta?.changes ?? results[0]?.changes ?? 0) > 0;
}

export async function listAssignments(env, { siteId = null, limit = 50 } = {}) {
  const r = await env.LUMMET_DB.prepare(
    `SELECT a.*, s.name AS site_name, fo.name AS from_organization_name, t.name AS to_organization_name
       FROM site_assignments a LEFT JOIN sites s ON s.id = a.site_id
       LEFT JOIN organizations fo ON fo.id = a.from_organization_id LEFT JOIN organizations t ON t.id = a.to_organization_id
      ${siteId ? `WHERE a.site_id = ?` : ``} ORDER BY a.created_at DESC, a.rowid DESC LIMIT ?`
  ).bind(...(siteId ? [siteId] : []), Math.max(1, Math.min(Number(limit) || 50, 200))).all();
  return (r.results || []).map((row) => { let summary = {}; try { summary = JSON.parse(row.summary_json || "{}"); } catch (_) { /* keep empty */ } return { ...row, summary }; });
}
