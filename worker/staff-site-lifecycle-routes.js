// Staff routes: carry a site to live and see why it is not (migration 0120). Called from handleStaffCustomerSitesRoute, which already
// runs inside the authenticated staff section of worker/index.js; the only new wiring in index.js is handing it dispatchJob.
//
//   GET  /api/platform/customer-sites/lifecycle?organizationId=|siteId=   status of an organization's sites, or of one site      (read)
//   GET  /api/platform/customer-sites/lifecycle/health?siteId=|organizationId=   probe the live site(s) now: healthy / held / degraded / down (read)
//   GET  /api/platform/customer-sites/lifecycle/attention?stuckMinutes=&waitingHours=&limit=   every failed / stuck / not-live site, all organizations (read)
//   POST /api/platform/customer-sites/lifecycle/provision                 { siteId, reason, overrideLimit?, bypassBilling? }     (create)
//   POST /api/platform/customer-sites/lifecycle/retry                     { siteId, reason, overrideLimit?, bypassBilling? }     (create)
//   POST /api/platform/customer-sites/lifecycle/deploy                    { siteId, reason, bypassBilling? }                     (create)
//   POST /api/platform/customer-sites/lifecycle/override/clear            { siteId, reason }                                     (create)
//
// Every write goes through logAudit (staff id, the organization touched, the written reason, which overrides were used).
import * as svc from "./staff-site-lifecycle.js";
import * as healthSvc from "./staff-site-health.js";

export const LIFECYCLE_PREFIX = "/api/platform/customer-sites/lifecycle";

export async function handleStaffSiteLifecycleRoute(ctx, deps = {}, helpers = {}) {
  const { env, request, url, method, path, json } = ctx;
  if (path !== LIFECYCLE_PREFIX && !path.startsWith(`${LIFECYCLE_PREFIX}/`)) return null;
  const { can, forbidden, audit } = helpers;
  const service = deps.staffSiteLifecycle || svc;
  const fail = (r) => json({ success: false, error: r.error, ...(r.currentStatus ? { currentStatus: r.currentStatus } : {}), ...(r.message ? { message: r.message } : {}), ...(r.reasonCode ? { reasonCode: r.reasonCode } : {}), ...(r.limit !== undefined ? { limit: r.limit } : {}) }, r.status || 400);
  const dispatch = async (jobId) => { if (jobId && typeof ctx.dispatchJob === "function") { try { await ctx.dispatchJob(jobId); } catch (_) { /* the maintenance sweep starts a job that was never started */ } } };

  // Is it answering right now? One on-demand request to the site's own address. Read-only, nothing is stored (staff-site-health.js).
  if (method === "GET" && path === `${LIFECYCLE_PREFIX}/health`) {
    const health = deps.staffSiteHealth || healthSvc;
    const siteId = url.searchParams.get("siteId") || "";
    if (siteId) { const r = await health.checkSite(env, { siteId }); return r.ok ? json({ success: true, data: { results: [r] } }) : fail(r); }
    const r = await health.checkOrganization(env, { organizationId: url.searchParams.get("organizationId") || "" });
    return r.ok ? json({ success: true, data: { results: r.results, skipped: r.skipped } }) : fail(r);
  }

  if (method === "GET" && path === `${LIFECYCLE_PREFIX}/attention`) {
    const r = await service.needsAttention(env, { stuckMinutes: url.searchParams.get("stuckMinutes"), waitingHours: url.searchParams.get("waitingHours"), limit: url.searchParams.get("limit") });
    return json({ success: true, data: { counts: r.counts, items: r.items, truncated: r.truncated, thresholds: r.thresholds } });
  }

  if (method === "GET" && path === LIFECYCLE_PREFIX) {
    const siteId = url.searchParams.get("siteId") || "";
    if (siteId) {
      const r = await service.siteStatus(env, { siteId });
      return r.ok ? json({ success: true, data: { sites: [r.site] } }) : fail(r);
    }
    const r = await service.listForOrganization(env, { organizationId: url.searchParams.get("organizationId") || "" });
    return r.ok ? json({ success: true, data: { organization: r.organization, sites: r.sites } }) : fail(r);
  }

  if (method !== "POST") return json({ success: false, error: "not_found" }, 404);
  const action = path.slice(LIFECYCLE_PREFIX.length + 1);
  const known = { provision: service.provision, retry: service.retry, deploy: service.deploy };
  if (!known[action] && action !== "override/clear") return json({ success: false, error: "not_found" }, 404);
  if (!(await can("create"))) return forbidden();
  const b = await request.json().catch(() => ({}));
  const input = { siteId: b.siteId, reason: b.reason, overrideLimit: action === "deploy" ? false : b.overrideLimit === true, bypassBilling: b.bypassBilling === true, adminId: ctx.admin.id };

  if (action === "override/clear") {
    const r = await service.clearOverride(env, input);
    await audit(r.ok ? r.organization.id : null, "site", b.siteId, "staff_clear_site_override", r, b.reason);
    return r.ok ? json({ success: true, site: r.site }) : fail(r);
  }

  const r = await known[action](env, input);
  const tags = `${input.overrideLimit ? " [site limit overridden]" : ""}${input.bypassBilling ? " [billing restriction bypassed]" : ""}`;
  await audit(r.ok && r.organization ? r.organization.id : null, "site", b.siteId, `staff_${action}_site`, r, `${b.reason || ""}${tags}`);
  if (!r.ok) return fail(r);
  await dispatch(r.jobId);
  return json({ success: true, jobId: r.jobId, ...(r.deploymentId ? { deploymentId: r.deploymentId } : {}), site: r.site }, 202);
}
