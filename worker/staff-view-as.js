// =====================================================
// STAFF "VIEW AS CUSTOMER" (support access)  (migration 0119)
//
// A staff member with the permission opens a real customer session for one customer, so they see the full customer dashboard and
// can do what that customer can do, for a short, audited time. The session is an ordinary row in customer_sessions (same cookie,
// same lookups), so every /app page and /api/organizations route works with no per-route changes. What makes it safe lives here:
//
//   STAFF_VIEW_AS=off      (default) nothing can be started and any impersonation row that exists is treated as NO session.
//   STAFF_VIEW_AS=shadow   starting is a DRY RUN: it checks everything, writes an audit row and mints nothing.
//   STAFF_VIEW_AS=on       sessions can be started; every request is checked and audited (see resolveForRequest).
//
// Rules (all enforced on every request, not only when the session starts):
//   * Permission: area "platform", resource "customer_access". read lists sessions, create starts one. Super admins pass (rbac.js).
//     Losing the permission, or being disabled, ends the staff member's sessions on their very next request.
//   * Short life: the session expires in STAFF_VIEW_AS_TTL_MINUTES (default 60, 5 to 240), never the customer's usual 30 days.
//   * A written reason (5 to 500 characters) is required and is stored with the history row and every audit row.
//   * Sensitive actions stay blocked: changing password or email, 2FA and passkeys, account export or deletion, transferring ownership,
//     deactivating or deleting the organization, security policy, SSO and API-key creation. They need the separate permission
//     "customer_access_sensitive" AND an explicit choice when the session is started.
//   * The organization 2FA policy is skipped for these sessions (the staff member passed their own staff sign-in). The organization's
//     IP allowlist is NOT skipped: a customer's network restriction is theirs to lift (or staff recover it through the existing path).
//   * Every request is audited with the staff id AND the customer id, and the audit row's request id is shared with the customer-side
//     audit row of the same request, so a change is traceable to the staff member who made it.
//   * A permanent banner on every page tells whoever is looking that this is a support session, and offers Exit.
//
// Nothing here changes how an ordinary customer session is created or read.
// =====================================================
import { logAudit } from "./audit.js";
import { hasPermission } from "./rbac.js";
import * as repo from "./repositories/staff-view-as.js";
import { noticePolicy, decideNotice, announceSession, SILENCE_REASON_MIN } from "./staff-view-as-notice.js";

export const VIEW_AS_MODES = ["off", "shadow", "on"];
export const PERMISSION = { area: "platform", resource: "customer_access", read: "read", create: "create", update: "update" };
export const SENSITIVE_PERMISSION = { area: "platform", resource: "customer_access_sensitive", action: "create" };
export const REASON_MIN = 5;
export const REASON_MAX = 500;
export const DEFAULT_TTL_MINUTES = 60;
export const MIN_TTL_MINUTES = 5;
export const MAX_TTL_MINUTES = 240;
export const MAX_OPEN_PER_ADMIN = 5;
export const COOKIE_NAME = "lummet_customer_session";
export const EXIT_PATH = "/app/view-as/exit";
export const STAFF_RETURN_PATH = "/platform/customer-sites?tab=viewas";
export const END_REASONS = ["exit", "staff_ended", "expired", "permission_removed", "admin_disabled", "user_disabled", "flag_off"];

/** The rollout flag. Unset or invalid is off (config-check refuses an invalid value in production). */
export function viewAsMode(env) {
  const v = String((env && env.STAFF_VIEW_AS) || "off").trim().toLowerCase();
  return VIEW_AS_MODES.includes(v) ? v : "off";
}

export function ttlMinutes(env) {
  const n = Number.parseInt(String((env && env.STAFF_VIEW_AS_TTL_MINUTES) ?? ""), 10);
  if (!Number.isFinite(n)) return DEFAULT_TTL_MINUTES;
  return Math.min(MAX_TTL_MINUTES, Math.max(MIN_TTL_MINUTES, n));
}

export const sessionCookie = (sessionId, maxAgeSeconds) => `${COOKIE_NAME}=${sessionId}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
export const clearCookie = () => `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;

const cleanReason = (v) => (typeof v === "string" ? v.trim() : "");
const asId = (v) => (typeof v === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(v) ? v : null);

export function sessionIdFromRequest(request) {
  const header = (request && request.headers && request.headers.get && request.headers.get("Cookie")) || "";
  const m = header.match(new RegExp(`(?:^|;\\s*)${COOKIE_NAME}=([^;]+)`));
  return m ? m[1] : null;
}

// -----------------------------------------------------
// What stays blocked unless the session was started with sensitive actions allowed.
// Each rule: a stable code, a test on (method, path) and the text a person sees.
// -----------------------------------------------------
const ORG = "^/api/organizations/[^/]+";
export const RESTRICTED_RULES = [
  { code: "credentials", test: (m, p) => /^\/api\/customer\/(password|email)(\/|$)/.test(p), text: "Passwords and email addresses cannot be changed in a support session." },
  { code: "two_factor", test: (m, p) => (/^\/api\/customer\/2fa\//.test(p) && !(m === "GET" && p === "/api/customer/2fa/status")) || p === "/app/security/2fa", text: "Two-factor settings cannot be changed in a support session." },
  { code: "passkeys", test: (m, p) => /^\/api\/customer\/webauthn\//.test(p) && !(m === "GET" && p === "/api/customer/webauthn/credentials"), text: "Passkeys cannot be changed in a support session." },
  { code: "account", test: (m, p) => /^\/api\/customer\/account\//.test(p), text: "Exporting or deleting the person's account is not available in a support session." },
  { code: "ownership", test: (m, p) => m === "POST" && new RegExp(`${ORG}/transfer-ownership$`).test(p), text: "Ownership cannot be transferred in a support session." },
  { code: "organization_lifecycle", test: (m, p) => m === "POST" && new RegExp(`${ORG}/(deactivate|request-deletion)$`).test(p), text: "The organization cannot be deactivated or deleted in a support session." },
  { code: "organization_security", test: (m, p) => (m === "PUT" && new RegExp(`${ORG}/(security-policy|ip-allowlist|sso-requirement)$`).test(p)) || (m !== "GET" && new RegExp(`${ORG}/(sso|scim)(/|$)`).test(p)), text: "Security policy, SSO and provisioning cannot be changed in a support session." },
  { code: "api_keys", test: (m, p) => m !== "GET" && new RegExp(`${ORG}/api-keys(/|$)`).test(p), text: "API keys cannot be created or changed in a support session." },
  // Added in the hardening patch: anything that could leave staff (or someone staff names) with access after the session ends, or move data out.
  { code: "members", test: (m, p) => m !== "GET" && new RegExp(`${ORG}/(members|invitations)(/|$)`).test(p), text: "Members and invitations cannot be added, removed or changed in a support session." },
  { code: "organization_export", test: (m, p) => new RegExp(`${ORG}/export$`).test(p), text: "Exporting the organization's data is not available in a support session." },
  { code: "billing_portal", test: (m, p) => new RegExp(`${ORG}/billing/portal$`).test(p), text: "The payment portal cannot be opened in a support session." },
  { code: "outbound", test: (m, p) => m !== "GET" && new RegExp(`${ORG}/(webhooks|integrations)(/|$)`).test(p), text: "Webhooks and integrations cannot be created or changed in a support session." }
];

/** The first rule a request breaks, or null. Pure. Paths are compared as given (no query string). */
export function restrictedAction(method, path) {
  const m = String(method || "GET").toUpperCase();
  const p = String(path || "");
  for (const rule of RESTRICTED_RULES) if (rule.test(m, p)) return { code: rule.code, text: rule.text };
  return null;
}

// -----------------------------------------------------
// Start
// -----------------------------------------------------
async function resolveTarget(env, { userId, organizationId }) {
  const uid = asId(userId), orgId = asId(organizationId);
  if (!uid && !orgId) return { ok: false, status: 422, error: "target_required" };
  let user = null, organization = null;
  if (orgId) {
    organization = await repo.getOrganization(env, orgId);
    if (!organization) return { ok: false, status: 404, error: "organization_not_found" };
  }
  if (uid) {
    user = await repo.getUser(env, uid);
    if (!user) return { ok: false, status: 404, error: "user_not_found" };
  } else {
    user = await repo.getOrganizationOwner(env, orgId);
    if (!user) return { ok: false, status: 409, error: "organization_has_no_owner" };
  }
  if (user.status === "disabled") return { ok: false, status: 409, error: "user_disabled" };
  if (organization) {
    if (!(await repo.getMembership(env, organization.id, user.id))) return { ok: false, status: 422, error: "user_not_in_organization" };
    return { ok: true, user, organization };
  }
  const memberships = await repo.listMemberOrganizations(env, user.id);
  const open = memberships.filter((o) => o.status !== "closed");
  const pool = open.length ? open : memberships;
  if (pool.length > 1) return { ok: false, status: 409, error: "organization_required", organizations: pool.map((o) => ({ id: o.id, name: o.name, role: o.role, status: o.status })) };
  return { ok: true, user, organization: pool[0] ? { id: pool[0].id, name: pool[0].name, status: pool[0].status } : null };
}

/**
 * Opens a support session. Returns { ok, impersonationId, cookie, redirectTo, expiresAt, user, organization } or { ok:false, status, error }.
 * `canSensitive` is the caller's verdict on the separate permission; asking for sensitive actions without it is refused, not downgraded.
 * Every attempt, refused or not, is audited.
 */
export async function startViewAs(env, { admin, userId, organizationId, reason, allowSensitive = false, canSensitive = false, notifyCustomer = true, silenceReason = "", canSilence = false, requestId = null, ipHash = null, endpoint = null, method = null }) {
  const mode = viewAsMode(env);
  if (mode === "off") return { ok: false, status: 404, error: "not_available" };
  const trimmed = cleanReason(reason);
  const audit = (action, ok, status, error, extra = {}) => logAudit(env, {
    adminId: admin ? admin.id : null, customerUserId: extra.userId || null, organizationId: extra.organizationId || null, endpoint, method,
    resource: "customer_session", resourceId: extra.impersonationId || null, action, success: ok, statusCode: status, errorMessage: ok ? null : error,
    reason: trimmed.slice(0, REASON_MAX) || null, requestId, ipHash
  });
  const refuse = async (status, error, extra = {}) => { await audit("view_as_start_refused", false, status, error, extra); return { ok: false, status, error, ...(extra.organizations ? { organizations: extra.organizations } : {}) }; };

  if (!admin || admin.id == null) return refuse(403, "forbidden");
  if (trimmed.length < REASON_MIN || trimmed.length > REASON_MAX) return refuse(422, "reason_required");
  if (allowSensitive && !canSensitive) return refuse(403, "sensitive_not_permitted");
  // Whether the customer is told (STAFF_VIEW_AS_NOTIFY). Decided up front so a refused silence request opens nothing.
  const decision = decideNotice({ policy: noticePolicy(env), notifyCustomer, silenceReason, canSilence });
  if (!decision.ok) return refuse(decision.status, decision.error);

  const target = await resolveTarget(env, { userId, organizationId });
  if (!target.ok) return refuse(target.status, target.error, { organizations: target.organizations });
  const extra = { userId: target.user.id, organizationId: target.organization ? target.organization.id : null };

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  await repo.closeExpired(env, nowIso).catch(() => 0);
  const open = (await repo.listHistory(env, { adminId: admin.id, limit: 200 })).filter((r) => !r.ended_at && r.expires_at > nowIso && r.live !== 0).length;
  if (open >= MAX_OPEN_PER_ADMIN) return refuse(429, "too_many_open_sessions", extra);

  const minutes = ttlMinutes(env);
  const expiresAt = new Date(nowMs + minutes * 60_000).toISOString();
  const redirectTo = target.organization ? `/app/overview?org=${encodeURIComponent(target.organization.id)}` : "/app/overview";
  const summary = { user: { id: target.user.id, email: target.user.email, fullName: target.user.full_name || null }, organization: target.organization ? { id: target.organization.id, name: target.organization.name } : null };

  if (mode === "shadow") {
    await audit("view_as_start_shadow", true, 200, null, extra);
    return { ok: true, shadow: true, mode, minutes, expiresAt, redirectTo, notice: { status: "dry_run" }, ...summary };
  }

  const sessionId = crypto.randomUUID();
  const impersonationId = crypto.randomUUID();
  await repo.insertSession(env, {
    sessionId, impersonationId, adminId: admin.id, userId: target.user.id, organizationId: extra.organizationId, reason: trimmed,
    sensitive: allowSensitive, startedAt: nowIso, expiresAt, ipHash
  });
  await audit("view_as_start", true, 200, null, { ...extra, impersonationId });
  const notice = await announceSession(env, {
    decision, admin, impersonationId, organization: summary.organization, user: summary.user, reason: trimmed, startedAt: nowIso, expiresAt, minutes,
    sensitive: !!allowSensitive, restrictions: RESTRICTED_RULES.map((r) => r.text), requestId, ipHash, endpoint, method
  });
  return { ok: true, shadow: false, mode, impersonationId, cookie: sessionCookie(sessionId, minutes * 60), minutes, expiresAt, redirectTo, sensitiveAllowed: !!allowSensitive, notice, ...summary };
}

// -----------------------------------------------------
// End
// -----------------------------------------------------
/**
 * Ends one support session: deletes the customer session row (the very next request is unauthenticated) and stamps the history.
 * Idempotent. `actorAdminId` is the staff member who ended it for someone else (null when the session ended by itself).
 */
export async function endSession(env, { impersonationId, endedReason = "exit", actorAdminId = null, requestId = null, ipHash = null, endpoint = null, method = null }) {
  const id = asId(impersonationId);
  if (!id) return { ok: false, status: 422, error: "invalid_id" };
  if (!END_REASONS.includes(endedReason)) return { ok: false, status: 422, error: "invalid_reason" };
  const row = await repo.getHistory(env, id);
  if (!row) return { ok: false, status: 404, error: "session_not_found" };
  const deleted = await repo.deleteSessionByImpersonationId(env, id);
  const stamped = await repo.markEnded(env, { impersonationId: id, nowIso: new Date().toISOString(), endedReason, endedByAdminId: actorAdminId });
  if (stamped) {
    await logAudit(env, {
      adminId: row.admin_id, customerUserId: row.customer_user_id, organizationId: row.organization_id, endpoint, method, resource: "customer_session", resourceId: id,
      action: "view_as_end", success: true, statusCode: 200, reason: `${endedReason}${actorAdminId && actorAdminId !== row.admin_id ? ` by staff:${actorAdminId}` : ""}`, requestId, ipHash
    });
  }
  return { ok: true, ended: stamped > 0, deleted, row };
}

/** Ends every live support session of one staff member (access removed, account disabled). */
export async function endAllForAdmin(env, adminId, endedReason) {
  const rows = (await repo.listHistory(env, { adminId, limit: 200 })).filter((r) => !r.ended_at);
  let n = 0;
  for (const r of rows) { const res = await endSession(env, { impersonationId: r.id, endedReason }); if (res.ok && res.ended) n += 1; }
  await repo.deleteSessionsByAdmin(env, adminId);
  return n;
}

// -----------------------------------------------------
// List
// -----------------------------------------------------
// ended: stamped by an exit or by staff. expired: past its hard expiry. revoked: the customer session row is gone but nobody stamped it
// (the customer changed their password, or an organization admin revoked it). active: live right now.
const stateOf = (r, nowIso) => (r.ended_at ? "ended" : r.expires_at <= nowIso ? "expired" : r.live === 0 ? "revoked" : "active");

/** A page of history. A super admin (or anyone allowed to see all) gets every staff member's; others only their own. */
export async function listSessions(env, { admin, seeAll = false, limit = 50 }) {
  const mode = viewAsMode(env);
  const nowIso = new Date().toISOString();
  const rows = await repo.listHistory(env, { adminId: seeAll ? null : admin.id, limit: Math.min(Math.max(Number(limit) || 50, 1), 200) });
  return {
    ok: true, mode, ttlMinutes: ttlMinutes(env),
    data: rows.map((r) => ({
      id: r.id, state: stateOf(r, nowIso), staff: r.admin_email || `staff:${r.admin_id}`, staffId: r.admin_id,
      customer: r.user_full_name ? `${r.user_full_name} (${r.user_email})` : r.user_email || r.customer_user_id, customerId: r.customer_user_id,
      organization: r.organization_name || r.organization_id || null, reason: r.reason, sensitiveAllowed: r.sensitive_allowed === 1,
      startedAt: r.started_at, expiresAt: r.expires_at, endedAt: r.ended_at || null, endedReason: r.ended_reason || null,
      mine: r.admin_id === admin.id
    }))
  };
}

// -----------------------------------------------------
// Every request carrying a support session
// -----------------------------------------------------
/**
 * Decides what to do with one request that carries this cookie. Called from worker/index.js for customer paths only, and only
 * while STAFF_VIEW_AS is not off. Returns:
 *   { kind: "none" }                                   an ordinary session (or none): nothing to do.
 *   { kind: "ended", reason }                          the support session was just ended (expired, staff access removed...): carry on as signed out.
 *   { kind: "active", impersonation, restricted }      a live support session; `restricted` is the rule this request breaks, or null.
 * Re-checks the staff member on EVERY request, so removing a permission or disabling an account takes effect on the next click.
 * Writes one audit row per request (staff id, customer id, organization, method, path, request id), including refused ones.
 */
export async function resolveForRequest(env, { sessionId, method, path, requestId = null, ipHash: ipHashInput = null, nowMs = Date.now() }) {
  if (!sessionId || viewAsMode(env) === "off") return { kind: "none" };
  const row = await repo.getBySessionId(env, sessionId);
  if (!row) return { kind: "none" };
  // The address hash is computed only for a support session, so an ordinary customer request never pays for it.
  const ipHash = typeof ipHashInput === "function" ? await Promise.resolve(ipHashInput()).catch(() => null) : ipHashInput;
  const nowIso = new Date(nowMs).toISOString();
  const end = async (reason) => { await endSession(env, { impersonationId: row.impersonation_id, endedReason: reason, requestId, ipHash, endpoint: path, method }); return { kind: "ended", reason }; };

  if (row.expires_at <= nowIso) return end("expired");
  const admin = await repo.getAdmin(env, row.admin_id);
  if (!admin || admin.status === "disabled") return end("admin_disabled");
  if (!(await hasPermission(env, admin, PERMISSION.area, PERMISSION.resource, PERMISSION.create))) return end("permission_removed");
  if (row.user_status === "disabled") return end("user_disabled");

  const sensitive = row.sensitive === 1 && (await hasPermission(env, admin, SENSITIVE_PERMISSION.area, SENSITIVE_PERMISSION.resource, SENSITIVE_PERMISSION.action));
  const m = String(method || "GET").toUpperCase();
  const restricted = sensitive ? null : restrictedAction(m, path);
  const impersonation = {
    id: row.impersonation_id, adminId: admin.id, adminEmail: admin.email, reason: row.reason, expiresAt: row.expires_at, sensitive,
    userId: row.user_id, userEmail: row.user_email, userName: row.user_full_name || null, organizationId: row.organization_id || null, organizationName: row.organization_name || null
  };
  await logAudit(env, {
    adminId: admin.id, customerUserId: row.user_id, organizationId: row.organization_id || null, endpoint: path, method: m,
    resource: "customer_session", resourceId: row.impersonation_id, action: restricted ? "view_as_request_blocked" : "view_as_request",
    success: !restricted, statusCode: restricted ? 403 : null, errorMessage: restricted ? restricted.code : null,
    reason: String(row.reason || "").slice(0, REASON_MAX), requestId, ipHash
  });
  return { kind: "active", impersonation, restricted };
}

// -----------------------------------------------------
// Housekeeping and facts for the staff screen
// -----------------------------------------------------
/** Scheduled sweep: stamps history rows past their expiry and deletes their session rows. Safe to run any time, any number of times. */
export async function sweepExpired(env, nowMs = Date.now()) {
  const nowIso = new Date(nowMs).toISOString();
  const closed = await repo.closeExpired(env, nowIso).catch(() => 0);
  const deleted = await repo.deleteExpiredSessions(env, nowIso).catch(() => 0);
  return { closed, deleted };
}

/** What the staff screen needs to know before it offers the button. */
export async function startInfo(env, { canSensitive = false, canSilence = false } = {}) {
  const mode = viewAsMode(env);
  return {
    mode, enabled: mode !== "off", dryRun: mode === "shadow", ttlMinutes: ttlMinutes(env), maxOpen: MAX_OPEN_PER_ADMIN,
    reasonMin: REASON_MIN, reasonMax: REASON_MAX, canSensitive: !!canSensitive,
    notice: { policy: noticePolicy(env), canSilence: !!canSilence && noticePolicy(env) === "on", reasonMin: SILENCE_REASON_MIN },
    restrictions: RESTRICTED_RULES.map((r) => ({ code: r.code, text: r.text }))
  };
}

// -----------------------------------------------------
// Banner
// -----------------------------------------------------
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/** The permanent support banner. Plain HTML with inline style and a normal form (no script), so it works under the page's CSP. */
export function renderBanner(imp, { nowMs = Date.now() } = {}) {
  const left = Math.max(0, Math.ceil((Date.parse(imp.expiresAt) - nowMs) / 60_000));
  const who = imp.userName ? `${imp.userName} (${imp.userEmail})` : imp.userEmail;
  return `<div id="lummet-view-as-banner" role="alert" style="position:sticky;top:0;z-index:2147483000;display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;justify-content:space-between;padding:10px 16px;background:#7a1f1f;color:#fff;font:14px/1.4 system-ui,sans-serif;border-bottom:2px solid #f5c542">`
    + `<span><strong>Support view.</strong> You are signed in as ${esc(who)}${imp.organizationName ? ` in ${esc(imp.organizationName)}` : ""}. Everything you do is recorded under your staff account (${esc(imp.adminEmail || `staff:${imp.adminId}`)}). Reason: ${esc(imp.reason)}. Ends in about ${left} min${imp.sensitive ? ". Sensitive actions are allowed" : ""}.</span>`
    + `<form method="post" action="${EXIT_PATH}" style="margin:0"><button type="submit" style="cursor:pointer;padding:6px 14px;border:0;border-radius:6px;background:#f5c542;color:#2b1a00;font:inherit;font-weight:600">Exit support view</button></form></div>`;
}

/** Inserts the banner right after <body ...>. Returns the page unchanged when it has no body tag. */
export function injectBanner(htmlText, banner) {
  const m = /<body\b[^>]*>/i.exec(htmlText);
  if (!m) return htmlText;
  const at = m.index + m[0].length;
  return htmlText.slice(0, at) + banner + htmlText.slice(at);
}

/** Applies the banner to an HTML response for a support session; every other response passes through (support pages are never cached). */
export async function applyBanner(response, imp) {
  if (!imp) return response;
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  const ct = headers.get("Content-Type") || "";
  if (!/text\/html/i.test(ct) || !response.body) return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  const text = await response.text();
  headers.delete("Content-Length");
  return new Response(injectBanner(text, renderBanner(imp)), { status: response.status, statusText: response.statusText, headers });
}
