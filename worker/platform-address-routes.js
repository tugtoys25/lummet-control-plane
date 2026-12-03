// Staff routes for the platform address switch (see worker/platform-address.js). Called from handlePlatformHostBindingsRoute, which has
// already checked the permission (area "platform", resource "platform_host_bindings"): reads need "read", the POST needs "update".
//
//   GET  /api/platform/host-bindings/address/:siteId                       the address and whether it is on / redirecting / gone / removed   (read)
//   GET  /api/platform/host-bindings/address/:siteId/preview?mode=         mode = redirect | gone | removed | on; changes nothing           (read)
//   POST /api/platform/host-bindings/address/:siteId  { mode, confirmHostname }                                                              (manage)
const BASE = "/api/platform/host-bindings/address/";
const ID = "([A-Za-z0-9_-]{1,64})";

export async function handlePlatformAddressRoute({ env, admin, method, path, url, request, json, needManage, audit }, service) {
  if (!path.startsWith(BASE)) return null;
  const m = path.slice(BASE.length).match(new RegExp(`^${ID}(/preview)?$`));
  if (!m) return null;
  const [, siteId, isPreview] = m;
  const fail = (r) => json({ success: false, error: r.error, detail: r.detail || null, step: r.step || null, blockers: r.blockers || null }, r.status || 400);
  if (method === "GET" && !isPreview) {
    const r = await service.state(env, siteId);
    return r.ok ? json({ success: true, data: r }) : fail(r);
  }
  if (method === "GET" && isPreview) {
    const r = await service.preview(env, siteId, url.searchParams.get("mode") || "");
    return r.ok ? json({ success: true, data: r }) : fail(r);
  }
  if (method === "POST" && !isPreview) {
    const g = needManage(); if (g) return g;
    const b = await request.json().catch(() => ({}));
    const r = await service.apply(env, siteId, { mode: b.mode, confirmHostname: b.confirmHostname, actorId: `staff:${admin.id}` });
    await audit(siteId, "address", r, `platform address ${b.mode || ""} ${r.ok ? "" : r.error || ""}`.trim());
    return r.ok ? json({ success: true, state: r.state || null, warnings: r.warnings || [], ...(r.unchanged ? { unchanged: true } : {}) }) : fail(r);
  }
  return null;
}
