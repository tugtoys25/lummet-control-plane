// Staff site overrides (migration 0120). All SQL for the table lives here; worker/staff-site-overrides.js holds the rules.

export async function find(env, siteId) {
  return env.LUMMET_DB.prepare(`SELECT site_id, override_limit, bypass_billing, reason, set_by, updated_at FROM staff_site_overrides WHERE site_id = ?`).bind(siteId).first();
}

export async function upsert(env, { siteId, overrideLimit, bypassBilling, reason, setBy }) {
  await env.LUMMET_DB.prepare(
    `INSERT INTO staff_site_overrides (site_id, override_limit, bypass_billing, reason, set_by) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(site_id) DO UPDATE SET override_limit = excluded.override_limit, bypass_billing = excluded.bypass_billing,
       reason = excluded.reason, set_by = excluded.set_by, updated_at = CURRENT_TIMESTAMP`
  ).bind(siteId, overrideLimit ? 1 : 0, bypassBilling ? 1 : 0, reason, setBy).run();
}

export async function remove(env, siteId) {
  await env.LUMMET_DB.prepare(`DELETE FROM staff_site_overrides WHERE site_id = ?`).bind(siteId).run();
}
