// =====================================================
// STAFF SITE OVERRIDES  (migration 0120)
//
// A per-site record of two decisions a staff member (with the customer_sites permission) may make, always with a written reason:
//   overrideLimit   the organization's plan site limit (sites.max) does not stop THIS site from being provisioned
//   bypassBilling   the organization's billing restriction does not stop THIS site from being provisioned and deployed
//
// provisioning.js and deployments.js ask here before refusing. Everything is fail-open towards the EXISTING behaviour: no row, or a
// database without the table, means "no override" and the original check applies unchanged. Nothing here ever relaxes anything for a
// site staff did not explicitly mark.
// =====================================================

import * as repo from "./repositories/staff-site-overrides.js";

// A database without the table (migration 0120 not applied yet) reads as "no override": the original check applies unchanged.
const one = async (env, siteId) => { try { return await repo.find(env, siteId); } catch (_) { return null; } };

export async function getOverride(env, siteId) {
  if (!siteId) return null;
  const row = await one(env, siteId);
  if (!row) return null;
  return { siteId: row.site_id, overrideLimit: !!row.override_limit, bypassBilling: !!row.bypass_billing, reason: row.reason, setBy: row.set_by, updatedAt: row.updated_at };
}

export async function limitOverridden(env, siteId) { const o = await getOverride(env, siteId); return !!(o && o.overrideLimit); }
export async function billingBypassed(env, siteId) { const o = await getOverride(env, siteId); return !!(o && o.bypassBilling); }

/** Records (or widens) an override. A flag already set stays set; this only ever adds, clearOverride removes. */
export async function setOverride(env, { siteId, overrideLimit = false, bypassBilling = false, reason, adminId }) {
  const text = typeof reason === "string" ? reason.trim() : "";
  if (!siteId || text.length < 5) return { ok: false, status: 422, error: "reason_required" };
  if (!overrideLimit && !bypassBilling) return { ok: true, changed: false };
  const prior = await one(env, siteId);
  const limit = overrideLimit || !!(prior && prior.override_limit) ? 1 : 0;
  const billing = bypassBilling || !!(prior && prior.bypass_billing) ? 1 : 0;
  await repo.upsert(env, { siteId, overrideLimit: limit, bypassBilling: billing, reason: text.slice(0, 500), setBy: `staff:${adminId}` });
  return { ok: true, changed: true };
}

export async function clearOverride(env, siteId) {
  try { await repo.remove(env, siteId); } catch (_) { /* no table: nothing to clear */ }
  return { ok: true };
}
