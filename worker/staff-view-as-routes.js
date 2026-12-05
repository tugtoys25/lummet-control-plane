// Staff routes for "view as customer" (migration 0119). Called from handlePlatformDomainsRoute, which already runs inside the
// authenticated staff section of worker/index.js (staff session, 2FA, Cloudflare Access when enabled), so nothing new is wired
// into the staff dispatch. The customer-side enforcement lives in worker/staff-view-as-gate.js and worker/staff-view-as.js.
//
// Permission: area "platform", resource "customer_access". Super admins pass; anyone else needs an explicit grant.
//   read    see the screen, search customers, list your own support sessions
//   create  start a support session (open a customer's dashboard as them)
//   update  list every staff member's support sessions and end anyone's
// A second, separate grant (customer_access_sensitive, create) is needed to start a session in which sensitive actions are allowed.
//
//   GET  /api/platform/customer-access/status                 what the screen needs: flag, time limit, what stays blocked, your rights   (read)
//   GET  /api/platform/customer-access/customers?q=           users (with their organizations) and organizations                           (read)
//   GET  /api/platform/customer-access/sessions?limit=        recent support sessions: yours, or everyone's with update                   (read)
//   POST /api/platform/customer-access/start                  { userId?, organizationId?, reason, allowSensitive?, notifyCustomer?, silenceReason? }                       (create)
//   POST /api/platform/customer-access/sessions/:id/end       { }  ends a live session (your own, or anyone's with update)                (read / update)
//
// The start route answers with the customer cookie in Set-Cookie and the page to open in `redirectTo`; the session id itself is never
// put in a response body, a log or the audit log.
import { hasPermission, isSuperAdmin } from "./rbac.js";
import * as svc from "./staff-view-as.js";
import * as customerSites from "./staff-customer-sites.js";
import * as repo from "./repositories/staff-view-as.js";

const { PERMISSION, SENSITIVE_PERMISSION } = svc;
export const PREFIX = "/api/platform/customer-access";
const SESSION_ID = /^[A-Za-z0-9_-]{1,100}$/;

export async function handleStaffViewAsRoute(ctx, deps = {}) {
  const { env, request, url, method, path, admin, requestId, ipHash, json } = ctx;
  if (!path.startsWith(PREFIX)) return null;
  const service = deps.staffViewAs || svc;
  const sites = deps.staffCustomerSites || customerSites;
  const can = (action) => hasPermission(env, admin, PERMISSION.area, PERMISSION.resource, action);
  const forbidden = () => json({ success: false, error: "forbidden" }, 403);
  const fail = (r) => json({ success: false, error: r.error, ...(r.organizations ? { organizations: r.organizations } : {}) }, r.status || 400);

  if (!(await can(PERMISSION.read)) && !(await can(PERMISSION.create))) return forbidden();

  if (method === "GET" && path === `${PREFIX}/status`) {
    const [canStart, canSeeAll, canSensitive] = await Promise.all([
      can(PERMISSION.create), can(PERMISSION.update),
      hasPermission(env, admin, SENSITIVE_PERMISSION.area, SENSITIVE_PERMISSION.resource, SENSITIVE_PERMISSION.action)
    ]);
    return json({ success: true, data: { ...(await service.startInfo(env, { canSensitive, canSilence: isSuperAdmin(admin) || canSeeAll })), canStart, canSeeAll } });
  }

  if (method === "GET" && path === `${PREFIX}/customers`) {
    const r = await sites.searchCustomers(env, url.searchParams.get("q") || "");
    return r.ok ? json({ success: true, data: { users: r.users, organizations: r.organizations } }) : fail(r);
  }

  if (method === "GET" && path === `${PREFIX}/sessions`) {
    const seeAll = isSuperAdmin(admin) || (await can(PERMISSION.update));
    const r = await service.listSessions(env, { admin, seeAll, limit: url.searchParams.get("limit") || 50 });
    return json({ success: true, data: r.data, mode: r.mode, ttlMinutes: r.ttlMinutes, seeAll });
  }

  if (method === "POST" && path === `${PREFIX}/start`) {
    if (!(await can(PERMISSION.create))) return forbidden();
    const b = await request.json().catch(() => ({}));
    const canSensitive = await hasPermission(env, admin, SENSITIVE_PERMISSION.area, SENSITIVE_PERMISSION.resource, SENSITIVE_PERMISSION.action);
    const r = await service.startViewAs(env, {
      admin, userId: b.userId, organizationId: b.organizationId, reason: b.reason, allowSensitive: b.allowSensitive === true, canSensitive,
      notifyCustomer: b.notifyCustomer !== false, silenceReason: b.silenceReason, canSilence: isSuperAdmin(admin) || (await can(PERMISSION.update)),
      requestId, ipHash, endpoint: path, method
    });
    if (!r.ok) return fail(r);
    const body = {
      success: true, shadow: !!r.shadow, mode: r.mode, minutes: r.minutes, expiresAt: r.expiresAt, redirectTo: r.redirectTo,
      sensitiveAllowed: !!r.sensitiveAllowed, notice: r.notice || null, user: r.user, organization: r.organization, ...(r.impersonationId ? { impersonationId: r.impersonationId } : {})
    };
    return json(body, 200, r.cookie ? { "Set-Cookie": r.cookie } : {});
  }

  const ending = method === "POST" ? path.match(/^\/api\/platform\/customer-access\/sessions\/([^/]+)\/end$/) : null;
  if (ending) {
    const id = ending[1];
    if (!SESSION_ID.test(id)) return json({ success: false, error: "invalid_id" }, 422);
    const row = await repo.getHistory(env, id);
    if (!row) return json({ success: false, error: "session_not_found" }, 404);
    const own = row.admin_id === admin.id;
    if (!own && !isSuperAdmin(admin) && !(await can(PERMISSION.update))) return forbidden();
    const r = await service.endSession(env, { impersonationId: id, endedReason: "staff_ended", actorAdminId: admin.id, requestId, ipHash, endpoint: path, method });
    if (!r.ok) return fail(r);
    return json({ success: true, ended: !!r.ended });
  }

  return json({ success: false, error: "not_found" }, 404);
}
