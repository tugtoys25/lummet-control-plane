// Platform address switch (migration 0118). All SQL for the table lives here. A row exists only while a site's platform address is off.
// Every read tolerates a missing table (migration not applied yet = the address is on), so nothing else can fail because of it.
const missing = (e) => /no such table|does not exist/i.test(String(e?.message || e));

export async function get(env, siteId) {
  try { return await env.LUMMET_DB.prepare(`SELECT * FROM site_platform_address WHERE site_id = ?`).bind(siteId).first(); }
  catch (e) { if (missing(e)) return null; throw e; }
}

export async function findByHost(env, host) {
  try { return await env.LUMMET_DB.prepare(`SELECT host, mode, redirect_to FROM site_platform_address WHERE host = ?`).bind(host).first(); }
  catch (e) { if (missing(e)) return null; throw e; }
}

export async function addressIsOff(env, siteId) { return !!(await get(env, siteId)); }

export async function save(env, r) {
  await env.LUMMET_DB.prepare(
    `INSERT INTO site_platform_address (site_id, host, zone_id, mode, redirect_to, route_id, guard_route_id, guard_created, worker_name, changed_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(site_id) DO UPDATE SET host = excluded.host, zone_id = excluded.zone_id, mode = excluded.mode, redirect_to = excluded.redirect_to,
       route_id = excluded.route_id, guard_route_id = excluded.guard_route_id, guard_created = excluded.guard_created, worker_name = excluded.worker_name,
       changed_by = excluded.changed_by, updated_at = CURRENT_TIMESTAMP`
  ).bind(r.siteId, r.host, r.zoneId || null, r.mode, r.redirectTo || null, r.routeId || null, r.guardRouteId || null, r.guardCreated ? 1 : 0, r.workerName, r.changedBy || null).run();
}

export async function remove(env, siteId) {
  try { await env.LUMMET_DB.prepare(`DELETE FROM site_platform_address WHERE site_id = ?`).bind(siteId).run(); }
  catch (e) { if (!missing(e)) throw e; }
}

/** What the page shows about the site's primary address. */
export async function getSiteBasics(env, siteId) {
  return env.LUMMET_DB.prepare(`SELECT id, name, slug, host_label, status, tenant_id, primary_domain, platform_domain_id FROM sites WHERE id = ?`).bind(siteId).first();
}
