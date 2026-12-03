// =====================================================
// STAFF "VIEW AS CUSTOMER": THE REQUEST GATE  (migration 0119)
//
// worker/index.js calls staffViewAsGate() once per request, right after the CSRF guard and before any customer route runs. It is the
// only place that applies the support-session rules to live traffic:
//
//   * flag off                      nothing happens and no database work is done (ordinary customers never pay for this).
//   * not a customer path           nothing happens (staff pages, public pages, webhooks, tenant calls are untouched).
//   * no cookie / ordinary session  nothing happens (one primary-key lookup tells them apart).
//   * support session, ended        the answer is "this support session ended" (JSON 401, or a plain page with the way back to the staff
//                                   console). The cookie is cleared. Nothing of the customer's data is served.
//   * support session, restricted   403 with the plain-language reason (JSON for /api, a page otherwise). Audited as blocked.
//   * support session, allowed      the request carries on to the normal customer route. The permanent banner is added to HTML by
//                                   index.js through `holder`, so every page tells whoever looks at it that this is a support session.
//   * POST /app/view-as/exit        ends the session, clears the cookie and sends the staff member back to the staff console.
//   * POST /api/customer/logout     inside a support session this is the same as Exit (it also stamps the history row).
//
// Every request of a support session is audited with the staff id AND the customer id, sharing the request id with whatever audit
// row the customer-side route writes, so a change made through a support session can always be traced to the staff member.
// =====================================================
import { viewAsMode, resolveForRequest, endSession, sessionIdFromRequest, clearCookie, EXIT_PATH, STAFF_RETURN_PATH } from "./staff-view-as.js";

/** The paths a customer session is read on. Anything else never reaches the support-session lookup. */
export const CUSTOMER_PATH = /^\/(?:app(?:\/|$)|api\/(?:customer\/|organizations(?:\/|$)|sites(?:\/|$)|products$|invitations\/))/;

const NO_STORE = { "Cache-Control": "no-store" };
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const ENDED_TEXT = {
  expired: "The support session reached its time limit.",
  permission_removed: "Your staff access to customer support sessions was removed.",
  admin_disabled: "Your staff account is disabled.",
  user_disabled: "The customer's account was disabled.",
  flag_off: "Support sessions were switched off.",
  staff_ended: "The support session was ended from the staff console.",
  exit: "The support session was closed."
};

function page(title, bodyHtml, status, extraHeaders = {}) {
  const doc = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title></head>`
    + `<body style="margin:0;font:16px/1.5 system-ui,sans-serif;background:#f6f7f9;color:#1b1f24"><main style="max-width:560px;margin:12vh auto;padding:24px 28px;background:#fff;border:1px solid #d8dde3;border-radius:12px">`
    + `<h1 style="margin:0 0 8px;font-size:20px">${esc(title)}</h1>${bodyHtml}</main></body></html>`;
  return new Response(doc, { status, headers: { "content-type": "text/html; charset=utf-8", ...NO_STORE, ...extraHeaders } });
}

const jsonResponse = (data, status, extraHeaders = {}) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", ...NO_STORE, ...extraHeaders } });
const isApi = (path) => path.startsWith("/api/");

/** 303 so a POST (the Exit button) is followed by a GET. */
const see = (location, extraHeaders = {}) => new Response(null, { status: 303, headers: { Location: location, ...NO_STORE, ...extraHeaders } });

export function endedResponse(path, reason) {
  const text = ENDED_TEXT[reason] || ENDED_TEXT.exit;
  if (isApi(path)) return jsonResponse({ success: false, error: "support_session_ended", reason, message: text }, 401, { "Set-Cookie": clearCookie() });
  return page("Support session ended", `<p>${esc(text)}</p><p><a href="${esc(STAFF_RETURN_PATH)}">Back to the staff console</a></p>`, 401, { "Set-Cookie": clearCookie() });
}

export function restrictedResponse(path, restricted) {
  if (isApi(path)) return jsonResponse({ success: false, error: "support_session_restricted", code: restricted.code, message: restricted.text }, 403);
  return page("Not available in a support session", `<p>${esc(restricted.text)}</p><p><a href="/app/overview">Back to the dashboard</a></p>`, 403);
}

/**
 * @param {Request} request
 * @param {object} env
 * @param {{ path: string, method: string, requestId?: string, hashIP?: () => Promise<string|null> }} ctx
 * @returns {Promise<{ response?: Response, impersonation?: object }>}
 */
export async function staffViewAsGate(request, env, { path, method, requestId = null, hashIP = null }) {
  if (viewAsMode(env) === "off") return {};
  if (!CUSTOMER_PATH.test(path)) return {};
  const sessionId = sessionIdFromRequest(request);
  if (!sessionId) return {};
  const m = String(method || "GET").toUpperCase();

  const verdict = await resolveForRequest(env, { sessionId, method: m, path, requestId, ipHash: hashIP });
  if (verdict.kind === "none") {
    // The exit form of a session that is already gone (a second tab, a double click): finish quietly rather than showing a 404.
    if (path === EXIT_PATH) return { response: see("/app/login", { "Set-Cookie": clearCookie() }) };
    return {};
  }
  if (verdict.kind === "ended") {
    if (path === EXIT_PATH) return { response: see(STAFF_RETURN_PATH, { "Set-Cookie": clearCookie() }) };
    return { response: endedResponse(path, verdict.reason) };
  }

  const imp = verdict.impersonation;
  const ip = typeof hashIP === "function" ? await Promise.resolve(hashIP()).catch(() => null) : null;

  if (path === EXIT_PATH) {
    if (m !== "POST") return { response: see("/app/overview") };
    await endSession(env, { impersonationId: imp.id, endedReason: "exit", requestId, ipHash: ip, endpoint: path, method: m });
    return { response: see(STAFF_RETURN_PATH, { "Set-Cookie": clearCookie() }) };
  }
  if (m === "POST" && path === "/api/customer/logout") {
    await endSession(env, { impersonationId: imp.id, endedReason: "exit", requestId, ipHash: ip, endpoint: path, method: m });
    return { response: jsonResponse({ success: true }, 200, { "Set-Cookie": clearCookie() }) };
  }
  if (verdict.restricted) return { response: restrictedResponse(path, verdict.restricted) };
  return { impersonation: imp };
}
