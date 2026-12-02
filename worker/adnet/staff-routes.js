// Staff routes for Partner Ads (Phase 1): pages, forms and a small JSON API. Returns a Response, or null when the path is not ours.
// Called from worker/index.js after staff sign-in. Staff sessions, 2FA and the same-origin guard have already been applied.
//
//   GET  /platform/ads                       overview + settings           (adnet_partners read; settings editable with adnet_settings update)
//   POST /platform/ads/settings              { key, value }                (adnet_settings update)
//   GET  /platform/ads/partners              list: ?status=&q=&page=       (adnet_partners read)
//   GET  /platform/ads/partners/:id          application, channels, history (adnet_partners read)
//   POST /platform/ads/partners/:id/decision { decision, reason }          (adnet_partners update)
//   GET  /platform/ads/audit                 permanent history, ?page=     (adnet_audit read)
//   JSON: GET /api/platform/ads/status | settings | partners | partners/:id | audit ; PUT /api/platform/ads/settings ; POST /api/platform/ads/partners/:id/decision
//
// Permissions (area "platform"): adnet_partners {read, update}, adnet_settings {read, update}, adnet_audit {read}. Super admins pass every check.
import { hasPermission } from "../rbac.js";
import { adsDb, SETTING_DEFAULTS, ADNET_SETTINGS, DECISIONS, REASON_MAX, PARTNER_STATUSES, normalizeSettingValue } from "./config.js";
import { validateDecision } from "./validate.js";
import * as repo from "../repositories/adnet.js";
import { reversePartnerPending } from "./earnings.js";
import { currentStandardVersion } from "../repositories/adnet-money.js";
import { mentionsReferrals } from "./referrals.js";
import * as noticeRepo from "../repositories/adnet-staff-notices.js";
import { visibleTokens } from "./staff-notices.js";
import { renderAlerts } from "../views/pages/adnet-staff-alerts.js";
import { renderNotBound, renderOverview, renderPartners, renderPartner, renderAudit } from "../views/pages/adnet-staff.js";

const PAGE = 25;
const ID = /^[A-Za-z0-9-]{8,64}$/;
const NOTICES = {
  approved: { title: "Your application was approved", body: "You can now start campaigns and make tracking links." },
  rejected: { title: "Your application was not approved", body: "See the message from staff on your dashboard." },
  suspended: { title: "Your account was suspended", body: "See the message from staff on your dashboard." },
  disabled: { title: "Your account was closed", body: "" }
};
const SAFE_CODE = /[^a-z_]/g;

export async function handleAdnetStaffRoute(ctx) {
  const { env, request, url, method, path, admin, requestId, logAudit } = ctx;
  const isPage = path === "/platform/ads" || path.startsWith("/platform/ads/");
  const isApi = path.startsWith("/api/platform/ads/");
  if (!isPage && !isApi) return null;
  const { json, html } = ctx;
  const can = (resource, action) => hasPermission(env, admin, "platform", resource, action);
  const deny = () => (isApi ? json({ success: false, error: "forbidden" }, 403) : html(`<!DOCTYPE html><html><body style="font-family:sans-serif;padding:40px"><h1>403 — Forbidden</h1><p>You don't have access to this. Ask a super admin to grant it.</p><a href="/dashboard">Back to dashboard</a></body></html>`, 403));
  const back = (to, message, type = "success") => new Response(null, { status: 302, headers: { Location: `${to}${to.includes("?") ? "&" : "?"}flash=${encodeURIComponent(message)}&flash_type=${type}` } });
  const flash = (() => { const m = url.searchParams.get("flash"); return m ? { message: m.slice(0, 300), type: url.searchParams.get("flash_type") === "error" ? "error" : "success" } : null; })();
  const db = adsDb(env);
  const readBody = async () => {
    const ct = request.headers.get("content-type") || "";
    try {
      if (ct.includes("application/json")) { const t = await request.text(); return t.length <= 20000 ? JSON.parse(t) : {}; }
      const f = await request.formData(); return Object.fromEntries([...f.entries()].map(([k, v]) => [k, typeof v === "string" ? v : ""]));
    } catch (_) { return {}; }
  };
  const pageNo = Math.min(10000, Math.max(1, Number.parseInt(url.searchParams.get("page") || "1", 10) || 1));
  const audit = (resource, resourceId, action, success, statusCode, errorMessage) => logAudit(env, { adminId: admin.id, endpoint: path, method, resource, resourceId, action, success, statusCode, errorMessage, requestId, ipHash: ctx.ipHash });

  if (!db) {
    // 409, not 5xx: this is a setup state, not a server fault, and must not raise server-error alerts every time staff open the page.
    if (isApi) return json({ success: false, error: "ads_db_not_configured" }, 409);
    return (await can("adnet_partners", "read")) ? html(await renderNotBound(env, admin)) : deny();
  }

  const segs = path.replace(/^\/(api\/)?platform\/ads\/?/, "").split("/").filter(Boolean);
  const [a, b, c] = segs;

  // ---- settings
  if (a === "settings" && !b) {
    if (method === "GET" && isApi) { if (!(await can("adnet_settings", "read")) && !(await can("adnet_rules", "read")) && !(await can("adnet_finance", "read")) && !(await can("adnet_referrals", "read")) && !(await can("adnet_payouts", "read"))) return deny(); return json({ success: true, data: await repo.getSettings(db, SETTING_DEFAULTS) }); }
    if ((method === "POST" && isPage) || (method === "PUT" && isApi)) {
      const body = await readBody();
      const key = String(body.key ?? "");
      const group = ADNET_SETTINGS[key]?.group; const verification = group === "verification"; // verification rules, money and payout settings have their own permissions
      const allowed = group === "referrals" ? (await can("adnet_referrals", "update")) || (await can("adnet_finance", "update")) : await can(group === "money" ? "adnet_finance" : group === "payouts" ? "adnet_payouts" : verification ? "adnet_rules" : "adnet_settings", "update");
      if (!allowed) return deny();
      const home = group === "referrals" ? "/platform/ads/referrals" : group === "money" ? "/platform/ads/finance" : group === "payouts" ? "/platform/ads/payouts" : verification ? "/platform/ads/rules" : "/platform/ads";
      const norm = normalizeSettingValue(key, body.value);
      if (!norm.ok) return isApi ? json({ success: false, error: norm.error }, 422) : back(home, `Could not save: ${String(norm.error).replace(SAFE_CODE, "")}`, "error");
      // Referrals cannot be switched on until the published partner terms mention referral commissions (or staff confirm they are agreed another way).
      if (key === "referral_enabled" && norm.value === "on") {
        const current = await repo.getSettings(db, SETTING_DEFAULTS);
        if (current.referral_terms_ack !== "on") {
          const terms = await currentStandardVersion(db).catch(() => null);
          if (!terms || !mentionsReferrals(terms.body)) return isApi ? json({ success: false, error: "publish_partner_terms_that_mention_referrals_first" }, 422) : back(home, "Could not save: publish partner terms that mention referral commissions first, or confirm they are agreed another way (referral_terms_ack)", "error");
        }
      }
      // Payouts cannot be switched on until staff confirm that open decisions 1 to 5 are answered (docs/PLACEHOLDERS.md).
      if (key === "payouts_enabled" && norm.value === "on" && (await repo.getSettings(db, SETTING_DEFAULTS)).payouts_go_live_ack !== "on") return isApi ? json({ success: false, error: "confirm_open_decisions_first" }, 422) : back(home, "Could not save: confirm the open decisions first (payouts_go_live_ack)", "error");
      await repo.setSetting(db, key, norm.value, { actorId: admin.id, requestId, secret: ADNET_SETTINGS[key]?.type === "webhook" });
      await audit("adnet_setting", key, "update", true, 200);
      return isApi ? json({ success: true, key, value: norm.value }) : back(home, `Saved ${key}`);
    }
    return null;
  }

  // ---- history
  if (a === "audit" && !b && method === "GET") {
    if (!(await can("adnet_audit", "read"))) return deny();
    const rows = await repo.listAudit(db, { entityType: url.searchParams.get("entity_type") || null, entityId: url.searchParams.get("entity_id") || null, limit: PAGE + 1, offset: (pageNo - 1) * PAGE });
    if (isApi) return json({ success: true, data: rows.slice(0, PAGE), hasMore: rows.length > PAGE });
    return html(await renderAudit(env, admin, { rows: rows.slice(0, PAGE), page: pageNo, pageSize: PAGE, hasMore: rows.length > PAGE }));
  }

  // ---- status (JSON) and overview (page)
  if ((a === "status" && isApi && method === "GET") || (!a && isPage && method === "GET")) {
    if (!(await can("adnet_partners", "read"))) return deny();
    const [counts, settings] = await Promise.all([repo.countByStatus(db), repo.getSettings(db, SETTING_DEFAULTS)]);
    const alertTokens = settings.staff_notify_inapp === "off" ? [] : await visibleTokens(env, admin).catch(() => []);
    const unreadAlerts = alertTokens.length ? await noticeRepo.unreadCount(db, alertTokens, admin.id).catch(() => 0) : null;
    if (isApi) return json({ success: true, data: { counts, settings, unread_alerts: unreadAlerts } });
    return html(await renderOverview(env, admin, { counts, settings, canEditSettings: await can("adnet_settings", "update"), flash, unreadAlerts }));
  }

  // ---- alerts: the staff feed. Each person sees only what their permissions cover (see staff-notices.js).
  if (a === "alerts") {
    const settings = await repo.getSettings(db, SETTING_DEFAULTS);
    const tokens = settings.staff_notify_inapp === "off" ? [] : await visibleTokens(env, admin);
    if (!tokens.length) return deny();
    if (!b && method === "GET") {
      const unreadOnly = url.searchParams.get("unread") === "1";
      const rows = await noticeRepo.listFor(db, tokens, admin.id, { unreadOnly, limit: PAGE + 1, offset: (pageNo - 1) * PAGE });
      const unread = await noticeRepo.unreadCount(db, tokens, admin.id);
      if (isApi) return json({ success: true, data: rows.slice(0, PAGE), unread, hasMore: rows.length > PAGE });
      return html(await renderAlerts(env, admin, { rows: rows.slice(0, PAGE), unread, unreadOnly, page: pageNo, pageSize: PAGE, hasMore: rows.length > PAGE, flash }));
    }
    if (b === "read" && !c && ((method === "POST" && isPage) || (method === "POST" && isApi))) {
      const body = await readBody();
      if (body.all) await noticeRepo.markAllRead(db, tokens, admin.id);
      else if (typeof body.id === "string" && body.id.length <= 120) {
        // Only an alert this person may see can be marked (the list for their tokens is the check).
        const mine = await noticeRepo.listFor(db, tokens, admin.id, { unreadOnly: true, limit: 200, offset: 0 });
        if (mine.some((n) => n.id === body.id)) await noticeRepo.markRead(db, [body.id], admin.id);
      }
      return isApi ? json({ success: true }) : back("/platform/ads/alerts", "Marked read");
    }
    return null;
  }

  // ---- partners
  if (a === "partners") {
    if (!b && method === "GET") {
      if (!(await can("adnet_partners", "read"))) return deny();
      const status = PARTNER_STATUSES.includes(url.searchParams.get("status")) ? url.searchParams.get("status") : null;
      const q = String(url.searchParams.get("q") || "").trim().slice(0, 100) || null;
      const list = await repo.listPartners(db, { status, q, limit: PAGE, offset: (pageNo - 1) * PAGE });
      if (isApi) return json({ success: true, data: list.rows, total: list.total, page: pageNo, pageSize: PAGE });
      return html(await renderPartners(env, admin, { ...list, status, q, page: pageNo, pageSize: PAGE, flash }));
    }
    if (b && ID.test(b) && !c && method === "GET") {
      if (!(await can("adnet_partners", "read"))) return deny();
      const partner = await repo.getPartner(db, b);
      if (!partner) return isApi ? json({ success: false, error: "not_found" }, 404) : html("Not found", 404);
      const { password_hash, ...safe } = partner; // the hash never leaves the database layer's callers
      const [channels, history] = await Promise.all([repo.listChannels(db, b), repo.listAudit(db, { entityType: "partner", entityId: b, limit: 100, offset: 0 })]);
      if (isApi) return json({ success: true, data: { partner: safe, channels, history } });
      return html(await renderPartner(env, admin, { partner: safe, channels, history, canDecide: await can("adnet_partners", "update"), flash }));
    }
    if (b && ID.test(b) && c === "decision" && method === "POST") {
      if (!(await can("adnet_partners", "update"))) return deny();
      const fail = (error, status = 422) => (isApi ? json({ success: false, error }, status) : back(`/platform/ads/partners/${b}`, `Could not apply: ${String(error).replace(SAFE_CODE, "")}`, "error"));
      const checked = validateDecision(await readBody(), DECISIONS, REASON_MAX);
      if (!checked.ok) return fail(checked.error);
      const partner = await repo.getPartner(db, b);
      if (!partner) return isApi ? json({ success: false, error: "not_found" }, 404) : html("Not found", 404);
      if (!checked.rule.from.includes(partner.status)) return fail("not_allowed_from_current_status", 409);
      const changed = await repo.changeStatus(db, {
        id: b, from: partner.status, to: checked.rule.to, action: `partner.${checked.decision}`, reason: checked.reason, actorId: admin.id, requestId,
        notice: NOTICES[checked.rule.to] || { title: `Your account is now ${checked.rule.to}` }
      });
      await audit("adnet_partner", b, checked.decision, changed, changed ? 200 : 409, changed ? null : "status_changed_meanwhile");
      if (changed && checked.rule.to === "disabled") await reversePartnerPending(db, b, { actor: { type: "staff", id: admin.id }, requestId }).catch(() => {});
      if (!changed) return fail("status_changed_meanwhile", 409);
      return isApi ? json({ success: true, status: checked.rule.to }) : back(`/platform/ads/partners/${b}`, `Partner is now ${checked.rule.to}`);
    }
  }
  return null;
}
