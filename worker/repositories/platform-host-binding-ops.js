// SQL for the platform host binding operations (transfer, change primary, re-check, history, bulk). Additive: it uses only the
// columns migration 0116 already created, plus the existing audit table. worker/repositories/platform-host-bindings.js is unchanged.

const hydrate = (r) => (r ? { ...r, route_created: !!r.route_created, dns_created: !!r.dns_created, want_primary: !!r.want_primary, made_primary: !!r.made_primary } : null);

/** Live (not removed) bindings, oldest first, for paged health checks. */
export async function listLive(env, { limit = 20, offset = 0 } = {}) {
  const r = await env.LUMMET_DB.prepare(
    `SELECT * FROM platform_host_bindings WHERE status != 'removed' ORDER BY created_at, rowid LIMIT ? OFFSET ?`
  ).bind(Math.max(1, Math.min(Number(limit) || 20, 100)), Math.max(0, Number(offset) || 0)).all();
  return r.results.map(hydrate);
}

/** Another live binding of the same site that made its own host the site's primary address. */
export async function otherPrimaryBinding(env, siteId, exceptId) {
  return hydrate(await env.LUMMET_DB.prepare(
    `SELECT * FROM platform_host_bindings WHERE site_id = ? AND made_primary = 1 AND status != 'removed' AND id != ? LIMIT 1`
  ).bind(siteId, exceptId).first());
}

/**
 * Moves a live binding to another site. Only site_id, worker_name and want_primary change; the primary flags start clean
 * because the caller handles both sites' primary addresses explicitly. A removed binding is never touched.
 */
export async function reassign(env, id, { siteId, workerName, wantPrimary }) {
  await env.LUMMET_DB.prepare(
    `UPDATE platform_host_bindings
        SET site_id = ?, worker_name = ?, want_primary = ?, made_primary = 0, previous_primary = NULL, last_error = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND status != 'removed'`
  ).bind(siteId, workerName, wantPrimary ? 1 : 0, id).run();
}

const STATE = { madePrimary: ["made_primary", (v) => (v ? 1 : 0)], wantPrimary: ["want_primary", (v) => (v ? 1 : 0)], previousPrimary: ["previous_primary", (v) => v ?? null], lastError: ["last_error", (v) => v ?? null], status: ["status", (v) => v] };
/** Updates only the primary-address bookkeeping (and status / last_error); only the keys that are present are written. */
export async function setState(env, id, patch) {
  const sets = [];
  const vals = [];
  for (const [k, [col, fn]] of Object.entries(STATE)) {
    if (patch[k] === undefined) continue;
    sets.push(`${col} = ?`);
    vals.push(fn(patch[k]));
  }
  if (!sets.length) return;
  await env.LUMMET_DB.prepare(`UPDATE platform_host_bindings SET ${sets.join(", ")}, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status != 'removed'`).bind(...vals, id).run();
}

/** The audit trail of one binding (newest first): every bind, verify, remove, transfer and primary change that was recorded for it. */
export async function history(env, bindingId, limit = 100) {
  const r = await env.LUMMET_DB.prepare(
    `SELECT l.id, l.action, l.success, l.status_code, l.error_message, l.reason, l.created_at, l.admin_id, a.email AS admin_email
       FROM lummet_audit_logs l LEFT JOIN lummet_admins a ON a.id = l.admin_id
      WHERE l.resource = 'platform_host_binding' AND l.resource_id = ? ORDER BY l.id DESC LIMIT ?`
  ).bind(String(bindingId), Math.max(1, Math.min(Number(limit) || 100, 500))).all();
  return r.results;
}
