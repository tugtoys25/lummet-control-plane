// Platform host bindings (migration 0116). All SQL for the table lives here; worker/platform-host-bindings.js holds the rules.

const hydrate = (r) => (r ? { ...r, route_created: !!r.route_created, dns_created: !!r.dns_created, want_primary: !!r.want_primary, made_primary: !!r.made_primary } : null);

export async function get(env, id) {
  return hydrate(await env.LUMMET_DB.prepare(`SELECT * FROM platform_host_bindings WHERE id = ?`).bind(id).first());
}

/** The live (not removed) binding holding a hostname, if any. */
export async function findLiveByHost(env, hostname) {
  return hydrate(await env.LUMMET_DB.prepare(`SELECT * FROM platform_host_bindings WHERE hostname = ? AND status != 'removed'`).bind(hostname).first());
}

export async function list(env, { siteId = null, includeRemoved = false, limit = 200, offset = 0 } = {}) {
  const where = [];
  const binds = [];
  if (siteId) { where.push(`b.site_id = ?`); binds.push(siteId); }
  if (!includeRemoved) where.push(`b.status != 'removed'`);
  const r = await env.LUMMET_DB.prepare(
    `SELECT b.*, s.name AS site_name, s.status AS site_status, s.primary_domain AS site_primary_domain
       FROM platform_host_bindings b LEFT JOIN sites s ON s.id = b.site_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY b.created_at DESC, b.rowid DESC LIMIT ? OFFSET ?`
  ).bind(...binds, Math.max(1, Math.min(Number(limit) || 200, 500)), Math.max(0, Number(offset) || 0)).all();
  return r.results.map(hydrate);
}

export async function insert(env, b) {
  try {
    await env.LUMMET_DB.prepare(
      `INSERT INTO platform_host_bindings (id, hostname, site_id, zone_id, zone_name, worker_name, want_primary, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(b.id, b.hostname, b.siteId, b.zoneId, b.zoneName || null, b.workerName, b.wantPrimary ? 1 : 0, b.createdBy || null).run();
  } catch (err) {
    if (/UNIQUE/i.test(String(err?.message))) return null;
    throw err;
  }
  return get(env, b.id);
}

const COLUMNS = new Set(["route_id", "route_created", "dns_record_id", "dns_created", "status", "made_primary", "previous_primary", "last_error", "removed_at"]);
export async function update(env, id, patch) {
  const sets = [];
  const vals = [];
  for (const [k, v] of Object.entries(patch)) {
    if (!COLUMNS.has(k)) continue;
    sets.push(`${k} = ?`);
    vals.push(typeof v === "boolean" ? (v ? 1 : 0) : v === undefined ? null : v);
  }
  if (!sets.length) return get(env, id);
  await env.LUMMET_DB.prepare(`UPDATE platform_host_bindings SET ${sets.join(", ")}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(...vals, id).run();
  return get(env, id);
}

// ---- reads on other tables, used to decide whether a hostname is free (read-only)

export async function getSite(env, siteId) {
  return env.LUMMET_DB.prepare(`SELECT id, name, slug, host_label, status, tenant_id, primary_domain, platform_domain_id, organization_id FROM sites WHERE id = ?`).bind(siteId).first();
}

export async function tenantUsesHost(env, hostname) {
  return !!(await env.LUMMET_DB.prepare(`SELECT 1 AS x FROM tenants WHERE host = ?`).bind(hostname).first());
}

export async function redirectHoldsHost(env, hostname) {
  return !!(await env.LUMMET_DB.prepare(`SELECT 1 AS x FROM site_host_redirects WHERE old_host = ?`).bind(hostname).first());
}

/** A live custom domain a customer connected (zone or CNAME method). */
export async function customDomainHoldsHost(env, hostname) {
  return !!(await env.LUMMET_DB.prepare(`SELECT 1 AS x FROM domains WHERE hostname = ? AND status != 'removed'`).bind(hostname).first());
}

/** Another (non-deleted) site whose platform address label is `label` on the platform domain `domainId` (NULL domain = the default). */
export async function labelHeldOnDomain(env, { label, domainId, isDefault, exceptSiteId = null }) {
  const row = await env.LUMMET_DB.prepare(
    `SELECT id FROM sites WHERE COALESCE(host_label, slug) = ? AND status != 'deleted' AND id != ?
        AND (platform_domain_id = ? OR (platform_domain_id IS NULL AND ? = 1)) LIMIT 1`
  ).bind(label, exceptSiteId || "", domainId, isDefault ? 1 : 0).first();
  return row ? row.id : null;
}

export async function hasActivePrimaryCustomDomain(env, siteId) {
  return !!(await env.LUMMET_DB.prepare(`SELECT 1 AS x FROM domains WHERE site_id = ? AND is_primary = 1 AND status = 'active'`).bind(siteId).first());
}

/** Sets only sites.primary_domain. It deliberately does NOT touch domains.is_primary (that belongs to customer custom domains). */
export async function setSitePrimary(env, siteId, host) {
  await env.LUMMET_DB.prepare(`UPDATE sites SET primary_domain = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(host, siteId).run();
}

/** Live bindings on a platform domain's root or any name under it (used to refuse removing the domain while they exist). A missing table counts as none. */
export async function countLiveUnder(env, domainHostname) {
  try {
    const r = await env.LUMMET_DB.prepare(`SELECT COUNT(*) AS n FROM platform_host_bindings WHERE status != 'removed' AND (hostname = ? OR hostname LIKE ?)`).bind(domainHostname, `%.${domainHostname}`).first();
    return Number(r?.n || 0);
  } catch (_) { return 0; }
}

/** Sites staff can pick on the page: live sites with a Worker. Display only; bind() still checks everything. */
export async function listBindableSites(env, limit = 500) {
  const r = await env.LUMMET_DB.prepare(
    `SELECT s.id, s.name, s.slug, o.name AS organization_name FROM sites s LEFT JOIN organizations o ON o.id = s.organization_id
      WHERE s.status = 'active' AND s.tenant_id IS NOT NULL ORDER BY s.name LIMIT ?`
  ).bind(limit).all();
  return r.results;
}
