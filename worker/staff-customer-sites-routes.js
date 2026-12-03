// Staff routes: create a site for a customer, assign a site to another customer (migration 0117). Called from
// handlePlatformDomainsRoute, which already runs inside the authenticated staff section of worker/index.js, so nothing new is wired
// into index.js.
//
//   GET  /api/platform/customer-sites/customers?q=              users (with their organizations) and organizations          (read)
//   GET  /api/platform/customer-sites/sites?q=                  sites by name, slug or id, with their organization          (read)
//   GET  /api/platform/customer-sites/options?organizationId=|userId=   products and platform domains that organization may pick (read)
//   POST /api/platform/customer-sites                           { organizationId|userId, name, productId, reason, ... }     (create)
//   GET  /api/platform/customer-sites/assign/preview?siteId=&organizationId=|userId=   what would happen, what blocks it    (read)
//   POST /api/platform/customer-sites/assign                    { siteId, organizationId|userId, reason, confirmSiteName }  (update)
//   GET  /api/platform/customer-sites/assignments?siteId=       history                                                     (read)
//   .../lifecycle/*                                             site status, provision, retry, deploy (staff-site-lifecycle-routes.js)
//
// Every write goes through logAudit (staff id, the organization touched, the written reason).
import { hasPermission } from "./rbac.js";
import * as svc from "./staff-customer-sites.js";
import { handleStaffCustomerSitesUiRoute } from "./staff-customer-sites-ui-routes.js";
import { handleStaffSiteLifecycleRoute } from "./staff-site-lifecycle-routes.js";
import { hostingInfra as customHostingInfra } from "./custom-hosting-transfer.js";

const { PERMISSION } = svc;

export async function handleStaffCustomerSitesRoute(ctx, deps = {}) {
  const { env, request, url, method, path, admin, requestId, ipHash, json, logAudit } = ctx;
  if (!path.startsWith("/api/platform/customer-sites") && !(method === "GET" && path === "/platform/customer-sites")) return null;
  const service = deps.staffCustomerSites || svc;
  const can = (action) => hasPermission(env, admin, PERMISSION.area, PERMISSION.resource, action);
  const forbidden = () => json({ success: false, error: "forbidden" }, 403);
  const q = (name) => url.searchParams.get(name) || "";
  const fail = (r) => json({ success: false, error: r.error, ...(r.blockers ? { blockers: r.blockers } : {}), ...(r.organizations ? { organizations: r.organizations } : {}), ...(r.limit !== undefined ? { limit: r.limit, current: r.current } : {}), ...(r.message ? { message: r.message } : {}), ...(r.reason ? { reason: r.reason, message: r.message, label: r.label, host: r.host, suggestions: r.suggestions || [], otherDomains: r.otherDomains || [] } : {}) }, r.status || 400);
  const audit = (organizationId, resource, resourceId, action, result, reason) => logAudit(env, {
    adminId: admin.id, organizationId: organizationId || null, endpoint: path, method, resource, resourceId, action,
    reason: String(reason || "").slice(0, 500), success: !!result.ok, statusCode: result.ok ? 200 : result.status || 400,
    errorMessage: result.ok ? null : result.error, requestId, ipHash
  });

  const isRead = method === "GET";
  if (isRead && !(await can(PERMISSION.read))) {
    // Someone who may only open customers' dashboards (platform / customer_access) still reaches the page, which then shows just that tab.
    const viewAsOnly = path === "/platform/customer-sites" && (await hasPermission(env, admin, "platform", "customer_access", "read"));
    if (!viewAsOnly) return forbidden();
  }

  // The screen and the read endpoints it needs (setup options, address check, custom hosting accounts) live in their own file.
  const ui = await handleStaffCustomerSitesUiRoute(ctx, deps);
  if (ui) return ui;

  // Carry a site to live and see why it is not (provision, retry, deploy, per-site overrides): its own file, same permission.
  const lifecycle = await handleStaffSiteLifecycleRoute(ctx, deps, { can, forbidden, audit });
  if (lifecycle) return lifecycle;

  if (method === "GET" && path === "/api/platform/customer-sites/customers") {
    const r = await service.searchCustomers(env, q("q"));
    return r.ok ? json({ success: true, data: { users: r.users, organizations: r.organizations } }) : fail(r);
  }
  if (method === "GET" && path === "/api/platform/customer-sites/sites") {
    const r = await service.searchSites(env, q("q"));
    return r.ok ? json({ success: true, data: r.sites }) : fail(r);
  }
  if (method === "GET" && path === "/api/platform/customer-sites/options") {
    const r = await service.createOptions(env, { organizationId: q("organizationId"), userId: q("userId") });
    return r.ok ? json({ success: true, data: { organization: r.organization, products: r.products, domains: r.domains } }) : fail(r);
  }
  if (method === "GET" && path === "/api/platform/customer-sites/assign/preview") {
    const r = await service.previewAssignment(env, { siteId: q("siteId"), organizationId: q("organizationId"), userId: q("userId"), overrideLimit: q("overrideLimit") === "1" });
    return r.ok ? json({ success: true, data: r }) : fail(r);
  }
  if (method === "GET" && path === "/api/platform/customer-sites/assignments") {
    return json({ success: true, data: await service.listAssignments(env, { siteId: q("siteId") || null }) });
  }

  if (method === "POST" && path === "/api/platform/customer-sites") {
    if (!(await can(PERMISSION.create))) return forbidden();
    const b = await request.json().catch(() => ({}));
    const r = await service.createForCustomer(env, { ...b, hostingInfra: deps.hostingInfra || customHostingInfra, adminId: admin.id });
    await audit(r.organization?.id || b.organizationId, "site", r.ok ? r.siteId : null, "staff_create_for_customer", r, `${b.reason || ""}${r.ok && r.overrodeLimit ? " [site limit overridden]" : ""}${r.ok && r.bypassedBilling ? " [billing gate bypassed]" : ""}`);
    if (!r.ok) return fail(r);
    return json({ success: true, siteId: r.siteId, slug: r.slug, label: r.label, host: r.hosting?.host || r.platformDomain?.host || null, organization: r.organization, overrodeLimit: r.overrodeLimit, setup: r.setup ? { kind: r.setup.kind, presetId: r.setup.presetId, status: r.setup.status } : null, ...(r.hosting ? { hosting: r.hosting } : {}) });
  }
  if (method === "POST" && path === "/api/platform/customer-sites/assign") {
    if (!(await can(PERMISSION.update))) return forbidden();
    const b = await request.json().catch(() => ({}));
    const r = await service.assignSite(env, { ...b, adminId: admin.id });
    await audit(r.ok ? r.to.id : b.organizationId, "site", b.siteId, "staff_assign_site", r, `${b.reason || ""}${r.ok ? ` [from ${r.from.id} to ${r.to.id}]` : ""}`);
    if (!r.ok) return fail(r);
    return json({ success: true, assignmentId: r.assignmentId, site: r.site, from: r.from, to: r.to, warnings: r.warnings, accessPush: r.accessPush });
  }
  return json({ success: false, error: "not_found" }, 404);
}
