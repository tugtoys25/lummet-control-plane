// Staff routes for the host binding operations (see worker/platform-host-binding-ops.js). Called from
// handlePlatformHostBindingsRoute, which has already checked the permission (area "platform", resource "platform_host_bindings"):
// reads need "read", every POST needs "update". Every write goes through the same audit call as bind / verify / remove.
//
//   GET  /api/platform/host-bindings/check?offset=&limit=                      re-check all live bindings, one page per call  (read)
//   GET  /api/platform/host-bindings/:id/check                                 re-check one binding                           (read)
//   GET  /api/platform/host-bindings/:id/history                               its audit trail                                (read)
//   GET  /api/platform/host-bindings/:id/transfer/preview?toSiteId=&makePrimary=                                              (read)
//   POST /api/platform/host-bindings/:id/transfer      { toSiteId, makePrimary?, confirmHostname }                            (manage)
//   GET  /api/platform/host-bindings/:id/primary/preview?primary=1|0                                                          (read)
//   POST /api/platform/host-bindings/:id/primary       { primary, confirmHostname }                                           (manage)
//   GET  /api/platform/host-bindings/bulk/preview?action=bind|remove&siteId=&hostnames=a,b&primaryHost=                       (read)
//   POST /api/platform/host-bindings/bulk/bind         { siteId, hostnames, primaryHost?, confirmPhrase }                     (manage)
//   POST /api/platform/host-bindings/bulk/remove       { hostnames, confirmPhrase }                                           (manage)
const ID = "([A-Za-z0-9_-]{1,64})";
const BASE = "/api/platform/host-bindings/";

export async function handleHostBindingOpsRoute({ env, admin, method, path, url, request, json, needManage, audit, answer }, ops) {
  if (!path.startsWith(BASE)) return null;
  const rest = path.slice(BASE.length);
  const body = async () => (method === "GET" ? {} : await request.json().catch(() => ({})));
  const q = (name) => url.searchParams.get(name);
  const flag = (name) => { const v = q(name); return v === null ? undefined : v === "1" || v === "true"; };
  const preview = (r) => (r.ok ? json({ success: true, data: r }) : json({ success: false, error: r.error, detail: r.detail || null }, r.status || 400));
  const bulkAnswer = (r) => (r.ok
    ? json({ success: true, partial: !!r.partial, results: r.results })
    : json({ success: false, error: r.error, detail: r.detail || null, items: r.items || null, results: r.results || null }, r.status || 400));
  const auditEach = async (action, r, note) => {
    for (const x of r.results || []) await audit(x.bindingId || null, action, { ok: x.ok, status: x.status, error: x.error }, `bulk ${note} ${x.hostname} ${x.ok ? "" : x.error || ""}`.trim());
  };

  // ---- bulk
  if (method === "GET" && rest === "bulk/preview") {
    const hostnames = q("hostnames") || "";
    return preview(q("action") === "remove"
      ? await ops.previewBulkRemove(env, { hostnames })
      : await ops.previewBulkBind(env, { siteId: q("siteId") || "", hostnames, primaryHost: q("primaryHost") || null }));
  }
  if (method === "POST" && (rest === "bulk/bind" || rest === "bulk/remove")) {
    const g = needManage(); if (g) return g;
    const b = await body();
    if (rest === "bulk/bind") {
      const r = await ops.bulkBind(env, { siteId: b.siteId, hostnames: b.hostnames, primaryHost: b.primaryHost || null, confirmPhrase: b.confirmPhrase, actorId: `staff:${admin.id}` });
      await auditEach("bind", r, `bind ${b.siteId || ""}`);
      if (!r.results) await audit(null, "bulk_bind", r, `${b.siteId || ""} ${r.error || ""}`.trim());
      return bulkAnswer(r);
    }
    const r = await ops.bulkRemove(env, { hostnames: b.hostnames, confirmPhrase: b.confirmPhrase });
    await auditEach("remove", r, "remove");
    if (!r.results) await audit(null, "bulk_remove", r, r.error || "");
    return bulkAnswer(r);
  }

  // ---- all bindings
  if (method === "GET" && rest === "check") {
    const r = await ops.checkAll(env, { offset: q("offset"), limit: q("limit") });
    return json({ success: true, results: r.results, summary: r.summary, hasMore: r.hasMore, nextOffset: r.nextOffset });
  }

  // ---- one binding
  const m = rest.match(new RegExp(`^${ID}/(check|history|transfer|primary)(/preview)?$`));
  if (!m) return null;
  const [, id, op, isPreview] = m;
  if (method === "GET" && op === "check" && !isPreview) {
    const r = await ops.check(env, id);
    return r.ok ? json({ success: true, results: r.results, summary: r.summary }) : json({ success: false, error: r.error }, r.status || 400);
  }
  if (method === "GET" && op === "history" && !isPreview) {
    const r = await ops.history(env, id);
    return r.ok ? json({ success: true, binding: r.binding, events: r.events }) : json({ success: false, error: r.error }, r.status || 400);
  }
  if (method === "GET" && op === "transfer" && isPreview) return preview(await ops.previewTransfer(env, id, { toSiteId: q("toSiteId") || "", makePrimary: flag("makePrimary") }));
  if (method === "GET" && op === "primary" && isPreview) return preview(await ops.previewPrimary(env, id, { primary: q("primary") !== "0" && q("primary") !== "false" }));
  if (method === "POST" && op === "transfer" && !isPreview) {
    const g = needManage(); if (g) return g;
    const b = await body();
    const r = await ops.transfer(env, id, { toSiteId: b.toSiteId, makePrimary: b.makePrimary, confirmHostname: b.confirmHostname });
    await audit(id, "transfer", r, `to ${b.toSiteId || ""} ${r.ok ? "" : r.error || ""}`.trim());
    return answer(r);
  }
  if (method === "POST" && op === "primary" && !isPreview) {
    const g = needManage(); if (g) return g;
    const b = await body();
    const r = await ops.setPrimary(env, id, { primary: b.primary !== false && b.primary !== 0 && b.primary !== "0", confirmHostname: b.confirmHostname });
    await audit(id, "primary", r, `${b.primary === false || b.primary === 0 || b.primary === "0" ? "revert to platform address" : "make primary"} ${r.ok ? "" : r.error || ""}`.trim());
    return answer(r);
  }
  return null;
}
