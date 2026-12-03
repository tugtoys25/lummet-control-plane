// Staff routes for platform host bindings (migration 0116). Called from handlePlatformDomainsRoute, which already runs
// inside the authenticated staff section of worker/index.js, so there is nothing new to wire in index.js.
//
//   GET    /platform/host-bindings                    staff page                                             (read)
//   GET    /api/platform/host-bindings?siteId=&includeRemoved=1        list                                   (read)
//   GET    /api/platform/host-bindings/preview?siteId=&hostname=&makePrimary=   what would happen, what blocks it (read)
//   POST   /api/platform/host-bindings                { siteId, hostname, makePrimary?, confirmHostname }   (manage)
//   POST   /api/platform/host-bindings/:id/verify     retry the remaining steps (after "pending"/"failed")  (manage)
//   DELETE /api/platform/host-bindings/:id            { confirmHostname }                                   (manage)
//   Transfer, change primary, re-check, history and bulk bind/remove: see platform-host-binding-ops-routes.js.
//   The platform address switch (turn a site's platform address off / on): see platform-address-routes.js.
//
// Permission: area "platform", resource "platform_host_bindings": action "read" views, action "update" manages.
// Super admins pass every check (rbac.js). Every write goes through logAudit.
import * as cloudflareProvider from "./infra-cloudflare.js";
import { hasPermission } from "./rbac.js";
import { createPlatformHostBindingService, PERMISSION } from "./platform-host-bindings.js";
import * as bindingsRepo from "./repositories/platform-host-bindings.js";
import { renderPlatformHostBindingsPage } from "./views/pages/platform-host-bindings.js";
import { createPlatformHostBindingOps } from "./platform-host-binding-ops.js";
import { handleHostBindingOpsRoute } from "./platform-host-binding-ops-routes.js";
import { createPlatformAddressService } from "./platform-address.js";
import { handlePlatformAddressRoute } from "./platform-address-routes.js";

let defaultService = null;
let defaultOps = null;
let defaultAddress = null;
const ID = "([A-Za-z0-9_-]{1,64})";

export async function handlePlatformHostBindingsRoute(ctx, deps = {}) {
  const { env, request, url, method, path, admin, requestId, ipHash, json, html, logAudit } = ctx;
  const isPage = method === "GET" && path === "/platform/host-bindings";
  if (!isPage && !path.startsWith("/api/platform/host-bindings")) return null;
  const svc = deps.hostBindingService || (defaultService ||= createPlatformHostBindingService({ infra: cloudflareProvider, redeploy: ctx.redeploy }));
  const canManage = await hasPermission(env, admin, PERMISSION.area, PERMISSION.resource, PERMISSION.manage);
  const canRead = canManage || await hasPermission(env, admin, PERMISSION.area, PERMISSION.resource, PERMISSION.read);
  if (!canRead) return json({ success: false, error: "forbidden" }, 403);
  const needManage = () => (canManage ? null : json({ success: false, error: "forbidden" }, 403));
  if (isPage) {
    const PAGE = 50;
    const pageNo = Math.max(1, Number.parseInt(url.searchParams.get("page") || "1", 10) || 1);
    const includeRemoved = url.searchParams.get("removed") === "1";
    const rows = await svc.list(env, { includeRemoved, limit: PAGE + 1, offset: (pageNo - 1) * PAGE });
    const sites = canManage ? await bindingsRepo.listBindableSites(env).catch(() => []) : [];
    return html(await renderPlatformHostBindingsPage(env, admin, { canManage, bindings: rows.slice(0, PAGE), hasNext: rows.length > PAGE, page: pageNo, includeRemoved, sites }));
  }
  const body = async () => (method === "GET" ? {} : await request.json().catch(() => ({})));
  const audit = (resourceId, action, result, reason = "") => logAudit(env, {
    adminId: admin.id, endpoint: path, method, resource: "platform_host_binding", resourceId, action,
    reason: String(reason || "").slice(0, 1000), success: !!result.ok, statusCode: result.ok ? 200 : result.status || 400,
    errorMessage: result.ok ? null : result.error, requestId, ipHash
  });
  const answer = (r) => (r.ok
    ? json({ success: true, state: r.state || null, bindingId: r.bindingId || null, detail: r.detail || null, warnings: r.warnings || [], ...(r.unchanged ? { unchanged: true } : {}) })
    : json({ success: false, error: r.error, detail: r.detail || null, step: r.step || null, blockers: r.blockers || null, bindingId: r.bindingId || null }, r.status || 400));

  if (method === "GET" && path === "/api/platform/host-bindings") {
    return json({ success: true, data: await svc.list(env, { siteId: url.searchParams.get("siteId") || null, includeRemoved: url.searchParams.get("includeRemoved") === "1" }) });
  }
  if (method === "GET" && path === "/api/platform/host-bindings/preview") {
    const mp = url.searchParams.get("makePrimary");
    const p = await svc.preview(env, { siteId: url.searchParams.get("siteId") || "", hostname: url.searchParams.get("hostname") || "", makePrimary: mp === null ? undefined : mp === "1" || mp === "true" });
    return p.ok ? json({ success: true, data: p }) : json({ success: false, error: p.error }, p.status || 400);
  }
  if (method === "POST" && path === "/api/platform/host-bindings") {
    const g = needManage(); if (g) return g;
    const b = await body();
    const r = await svc.bind(env, { siteId: b.siteId, hostname: b.hostname, makePrimary: b.makePrimary, confirmHostname: b.confirmHostname, actorId: `staff:${admin.id}` });
    await audit(r.bindingId || null, "bind", r, `${b.siteId || ""} ${b.hostname || ""} ${r.ok ? "" : r.error || ""}`.trim());
    return answer(r);
  }
  const m = path.match(new RegExp(`^/api/platform/host-bindings/${ID}(?:/(verify))?$`));
  if (m && method === "POST" && m[2] === "verify") {
    const g = needManage(); if (g) return g;
    const r = await svc.verify(env, m[1]);
    await audit(m[1], "verify", r);
    return answer(r);
  }
  if (m && method === "DELETE" && !m[2]) {
    const g = needManage(); if (g) return g;
    const b = await body();
    const r = await svc.remove(env, m[1], { confirmHostname: b.confirmHostname });
    await audit(m[1], "remove", r);
    return answer(r);
  }
  // The platform address switch (platform-address*.js): turn a site's platform address off or on while it is served from a binding.
  const address = deps.platformAddressService || (defaultAddress ||= createPlatformAddressService({ infra: deps.hostBindingInfra || cloudflareProvider }));
  const addressAnswer = await handlePlatformAddressRoute({ env, admin, method, path, url, request, json, needManage, audit }, address);
  if (addressAnswer) return addressAnswer;
  // Transfer, change primary, re-check, history and bulk (platform-host-binding-ops*.js). Anything they do not match falls through to the 404 below.
  const ops = deps.hostBindingOps || (deps.hostBindingService
    ? createPlatformHostBindingOps({ infra: deps.hostBindingInfra || cloudflareProvider, redeploy: ctx.redeploy, service: svc })
    : (defaultOps ||= createPlatformHostBindingOps({ infra: cloudflareProvider, redeploy: ctx.redeploy, service: svc })));
  const extra = await handleHostBindingOpsRoute({ env, admin, method, path, url, request, json, needManage, audit, answer }, ops);
  if (extra) return extra;
  return json({ success: false, error: "not_found" }, 404);
}
