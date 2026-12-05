// Staff site lifecycle (migration 0120). All SQL lives here; worker/staff-site-lifecycle.js holds the rules. Read-only except the
// override table (worker/staff-site-overrides.js owns that).

export async function getOrganization(env, id) {
  return env.LUMMET_DB.prepare(`SELECT id, name, slug, status FROM organizations WHERE id = ?`).bind(id).first();
}

export async function getSiteRow(env, id) {
  return env.LUMMET_DB.prepare(
    `SELECT s.id, s.organization_id, s.name, s.slug, s.status, s.tenant_id, s.primary_domain, s.app_version, s.suspension_reason,
            s.created_at, s.updated_at, p.name AS product_name, COALESCE(p.template_line, 'casino') AS template_line, o.name AS organization_name
       FROM sites s JOIN products p ON p.id = s.product_id LEFT JOIN organizations o ON o.id = s.organization_id WHERE s.id = ?`
  ).bind(id).first();
}

export async function listSiteRows(env, organizationId) {
  const r = await env.LUMMET_DB.prepare(
    `SELECT s.id, s.organization_id, s.name, s.slug, s.status, s.tenant_id, s.primary_domain, s.app_version, s.suspension_reason,
            s.created_at, s.updated_at, p.name AS product_name, COALESCE(p.template_line, 'casino') AS template_line, o.name AS organization_name
       FROM sites s JOIN products p ON p.id = s.product_id LEFT JOIN organizations o ON o.id = s.organization_id
      WHERE s.organization_id = ? AND s.status != 'deleted' ORDER BY s.created_at DESC LIMIT 200`
  ).bind(organizationId).all();
  return r.results || [];
}

export async function latestJob(env, siteId, type) {
  return env.LUMMET_DB.prepare(
    `SELECT id, type, status, progress, error_message, retry_count, auto_retries, dead_lettered_at, dead_reason, created_at, started_at, completed_at
       FROM jobs WHERE site_id = ? AND type = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`
  ).bind(siteId, type).first();
}

export async function jobSteps(env, jobId) {
  const r = await env.LUMMET_DB.prepare(
    `SELECT step_key, status, attempt, error_message FROM job_steps WHERE job_id = ? ORDER BY step_order`
  ).bind(jobId).all();
  return r.results || [];
}

export async function recentStatusEvents(env, siteId, limit = 5) {
  const r = await env.LUMMET_DB.prepare(
    `SELECT from_status, to_status, reason, actor_type, created_at FROM site_status_events WHERE site_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`
  ).bind(siteId, limit).all();
  return r.results || [];
}

// Sites that are not where they should be, across every organization. "Stuck" and "set up but not live" are judged by how long the
// row has sat in that status (sites.updated_at moves on every status change); the cut-offs arrive as UTC "YYYY-MM-DD HH:MM:SS" text.
const ATTENTION_WHERE = `s.status != 'deleted' AND (
    s.status = 'failed'
    OR (s.status IN ('provisioning', 'configuring', 'deploying', 'provisioned') AND s.updated_at < ?)
    OR (s.status = 'pending' AND s.created_at < ?))`;

export async function listAttentionRows(env, { stuckBefore, pendingBefore, limit }) {
  const r = await env.LUMMET_DB.prepare(
    `SELECT s.id, s.organization_id, s.name, s.status, s.tenant_id, s.created_at, s.updated_at, p.name AS product_name, o.name AS organization_name
       FROM sites s JOIN products p ON p.id = s.product_id LEFT JOIN organizations o ON o.id = s.organization_id
      WHERE ${ATTENTION_WHERE}
      ORDER BY CASE s.status WHEN 'failed' THEN 0 WHEN 'pending' THEN 3 WHEN 'provisioned' THEN 2 ELSE 1 END, s.updated_at ASC LIMIT ?`
  ).bind(stuckBefore, pendingBefore, limit).all();
  return r.results || [];
}

export async function countAttentionByStatus(env, { stuckBefore, pendingBefore }) {
  const r = await env.LUMMET_DB.prepare(`SELECT s.status AS status, COUNT(*) AS n FROM sites s WHERE ${ATTENTION_WHERE} GROUP BY s.status`).bind(stuckBefore, pendingBefore).all();
  return r.results || [];
}
