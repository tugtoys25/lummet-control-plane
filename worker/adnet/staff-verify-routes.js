// Staff routes for Partner Ads phase 3: review queue, verification rules (geography, blocked networks), traffic reports.
// Pages and forms under /platform/ads/..., the same actions as JSON under /api/platform/ads/... (settings are edited through
// POST /platform/ads/settings, permission adnet_rules for verification settings).
//
//   GET  review | POST review/:id/decision {decision: approve|reject, reason} | POST review/sweep   (adnet_review read / update)
//   GET  rules | POST rules/geo | POST rules/geo/:id/delete | POST rules/networks | POST rules/networks/:asn/delete   (adnet_rules read / update)
//   GET  reports ?days=&site=&partner=&campaign=&by=                                                (adnet_reports read)
import { periodReport, PERIODS, DIMENSIONS } from "../repositories/adnet-reach.js";
import { csvRow, csvMoney } from "./payouts.js";
import { spreadsheet } from "./xlsx.js";
import { expandTargets } from "./targets.js";
import { adsOptions } from "../repositories/adnet-pickers.js";
import { hasPermission } from "../rbac.js";
import { adsDb, SETTING_DEFAULTS, REASON_MAX, settingsInGroup } from "./config.js";
import { NETWORK_KINDS } from "./network-intel.js";
import { sweepVerification } from "./verification.js";
import { sweepMoney, earnVisit } from "./earnings.js";
import * as base from "../repositories/adnet.js";
import * as repo from "../repositories/adnet-ads.js";
import * as claims from "../repositories/adnet-claims.js";
import { fromBase64, fileHeaders } from "./files.js";
import { renderReview, renderRules, renderReports, renderClaimsQueue, renderHealth } from "../views/pages/adnet-staff-verify.js";
import { siteHealth } from "./integration-health.js";
import { deliverAlert, configuredChannels } from "./alerts.js";

const PAGE = 25;
const REPORT_MAX = 20000;
const ID = /^[A-Za-z0-9-]{8,64}$/;
const CONTINENTS = ["AF", "AN", "AS", "EU", "NA", "OC", "SA"];
const SAFE = /[^a-z_ ]/g;
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max);

export async function handleAdnetVerifyRoute(ctx) {
  const { env, request, url, method, path, admin, requestId, logAudit, json, html } = ctx;
  const m = /^\/(api\/)?platform\/ads\/(review|rules|reports|claims|health)(?:\/([^/]+))?(?:\/([^/]+))?(?:\/([^/]+))?$/.exec(path);
  if (!m) return null;
  const isApi = !!m[1];
  const [, , area, a, b, c] = m;
  const resource = { review: "adnet_review", claims: "adnet_review", health: "adnet_sites", rules: "adnet_rules", reports: "adnet_reports" }[area];
  const can = (action) => hasPermission(env, admin, "platform", resource, action);
  const deny = () => (isApi ? json({ success: false, error: "forbidden" }, 403) : html(`<!DOCTYPE html><html><body style="font-family:sans-serif;padding:40px"><h1>403 — Forbidden</h1><p>You don't have access to this. Ask a super admin to grant it.</p><a href="/dashboard">Back to dashboard</a></body></html>`, 403));
  const db = adsDb(env);
  if (!db) return isApi ? json({ success: false, error: "ads_db_not_configured" }, 409) : html(`<!DOCTYPE html><html><body style="font-family:sans-serif;padding:40px"><p>The ADS_DB database is not bound to this Worker. See docs/ADNET_PHASE1.md.</p><a href="/platform/ads">Partner Ads</a></body></html>`);
  const flash = (() => { const f = url.searchParams.get("flash"); return f ? { message: f.slice(0, 300), type: url.searchParams.get("flash_type") === "error" ? "error" : "success" } : null; })();
  const back = (to, message, type = "success") => new Response(null, { status: 302, headers: { Location: `${to}${to.includes("?") ? "&" : "?"}flash=${encodeURIComponent(message)}&flash_type=${type}` } });
  const readBody = async () => {
    const ct = request.headers.get("content-type") || "";
    try {
      if (ct.includes("application/json")) { const t = await request.text(); return t.length <= 20000 ? JSON.parse(t) : {}; }
      return Object.fromEntries([...(await request.formData()).entries()].map(([k, v]) => [k, typeof v === "string" ? v : ""]));
    } catch (_) { return {}; }
  };
  const home = `/platform/ads/${area}`;
  const done = (ok, message, extra = {}) => (isApi ? json(ok ? { success: true, ...extra } : { success: false, error: message }, ok ? 200 : extra.status || 422) : back(home, ok ? message : `Could not save: ${String(message).replace(SAFE, "")}`, ok ? "success" : "error"));
  const a0 = { actorId: admin.id, requestId };
  const audit = (res, id, action, ok, status) => logAudit(env, { adminId: admin.id, endpoint: path, method, resource: res, resourceId: id, action, success: ok, statusCode: status, requestId, ipHash: ctx.ipHash });
  const pageNo = Math.min(10000, Math.max(1, Number.parseInt(url.searchParams.get("page") || "1", 10) || 1));

  // ---------------- integration health: every approved site, the alert channels, and the alerts that went out
  if (area === "health") {
    if (!a && method === "GET") {
      if (!(await can("read"))) return deny();
      const settings = await base.getSettings(db, SETTING_DEFAULTS), stale = Number(settings.integration_stale_hours) || 24, now = Date.now();
      const sites = (await repo.approvedSitesWithKeys(db)).map((s) => ({ ...s, health: siteHealth(s.keys, now, stale) }));
      const alerts = await repo.recentAlerts(db, 30), channels = configuredChannels(settings);
      if (isApi) return json({ success: true, data: { sites: sites.map(({ keys, ...x }) => ({ ...x, keys: keys.length })), channels, stale_hours: stale, alerts } });
      return html(await renderHealth(env, admin, { sites, alerts, channels, stale, now, canTest: await hasPermission(env, admin, "platform", "adnet_settings", "update"), flash }));
    }
    if (a === "test" && !b && method === "POST") {
      if (!(await hasPermission(env, admin, "platform", "adnet_settings", "update"))) return deny();
      const settings = await base.getSettings(db, SETTING_DEFAULTS);
      const res = await deliverAlert(env, db, settings, { key: `test:${Date.now()}`, kind: "test", title: "Test alert", text: `A test alert from Partner Ads, sent by a staff member at ${new Date().toISOString()}.`, link: String(env.PORTAL_BASE_URL || "").replace(/\/+$/, "") && `${String(env.PORTAL_BASE_URL).replace(/\/+$/, "")}/platform/ads/health` }, { force: true });
      await audit("adnet_alert", "test", "test", true, 200);
      const msg = res.sent.length || res.failed.length ? `Test alert: sent on ${res.sent.join(", ") || "no channel"}${res.failed.length ? `; failed on ${res.failed.join(", ")}` : ""}.` : "No alert channel is set up. Add a Slack or webhook address, or staff email addresses, under Partner Ads > Overview.";
      return isApi ? json({ success: true, ...res }) : back(home, msg, res.failed.length || !res.sent.length ? "error" : "success");
    }
    return null;
  }

  // ---------------- review queue
  if (area === "review") {
    if (!a && method === "GET") {
      if (!(await can("read"))) return deny();
      const list = await repo.listReview(db, { limit: PAGE, offset: (pageNo - 1) * PAGE });
      return isApi ? json({ success: true, data: list.rows, total: list.total, page: pageNo, pageSize: PAGE }) : html(await renderReview(env, admin, { ...list, page: pageNo, pageSize: PAGE, canEdit: await can("update"), flash }));
    }
    if (method !== "POST") return null;
    if (a === "sweep" && !b) {
      if (!(await can("update"))) return deny();
      const r = { ...(await sweepVerification(db)), ...(await sweepMoney(db)) };
      await audit("adnet_review", "sweep", "sweep", true, 200);
      return done(true, `Checked ${r.checked}: ${r.qualified} qualified, ${r.in_review} to review, ${r.rejected} rejected, ${r.abandoned} never arrived; ${r.decided} earnings decided, ${r.released} released`, { result: r });
    }
    if (ID.test(a || "") && b === "decision" && !c) {
      if (!(await can("update"))) return deny();
      const body = expandTargets(await readBody()); const reason = clean(body.reason, REASON_MAX + 1);
      if (!["approve", "reject"].includes(body.decision)) return done(false, "unknown_decision");
      if (reason.length > REASON_MAX) return done(false, "reason_too_long");
      if (body.decision === "reject" && reason.length < 5) return done(false, "reason_required");
      const ok = await repo.decideReview(db, { id: a, to: body.decision === "approve" ? "qualified" : "rejected", reason, actorId: admin.id, requestId });
      await audit("adnet_visit", a, body.decision, ok, ok ? 200 : 409);
      if (ok && body.decision === "approve") await earnVisit(db, a).catch(() => {});
      return ok ? done(true, body.decision === "approve" ? "Visit qualified" : "Visit rejected") : done(false, "no_longer_in_review", { status: 409 });
    }
    return null;
  }

  // ---------------- claims (same permission as the review queue)
  if (area === "claims") {
    if (!a && method === "GET") {
      if (!(await can("read"))) return deny();
      const status = ["open", "upheld", "declined"].includes(url.searchParams.get("status")) ? url.searchParams.get("status") : "";
      const list = await claims.listClaims(db, { status, limit: PAGE, offset: (pageNo - 1) * PAGE });
      return isApi ? json({ success: true, data: list.rows, total: list.total, page: pageNo, pageSize: PAGE }) : html(await renderClaimsQueue(env, admin, { ...list, status, page: pageNo, pageSize: PAGE, canEdit: await can("update"), flash }));
    }
    if (method === "GET" && ID.test(a || "") && b === "evidence" && ID.test(c || "")) {
      if (!(await can("read"))) return deny();
      const file = await claims.getEvidence(db, a, c);
      if (!file) return isApi ? json({ success: false, error: "not_found" }, 404) : html("Not found", 404);
      await audit("adnet_claim", a, "evidence_view", true, 200);
      return new Response(fromBase64(file.data_b64), { headers: { ...fileHeaders(file.content_type, file.name), "cache-control": "no-store" } });
    }
    if (method === "POST" && ID.test(a || "") && b === "decision" && !c) {
      if (!(await can("update"))) return deny();
      const body = expandTargets(await readBody()); const note = clean(body.note, 1001);
      if (!["upheld", "declined"].includes(body.decision)) return done(false, "unknown_decision");
      if (note.length < 5 || note.length > 1000) return done(false, "answer_5_to_1000_characters");
      const claim = await claims.getClaim(db, a);
      const ok = await claims.decideClaim(db, { id: a, to: body.decision, note, actorId: admin.id, requestId });
      await audit("adnet_claim", a, body.decision, ok, ok ? 200 : 409);
      if (!ok) return done(false, "already_answered", { status: 409 });
      // Upheld, applied: put back the visits the automatic checks rejected, then decide what they earn under the partner's current terms.
      // Reinstating is the default for an upheld claim; a staff member can answer "upheld" and untick it to leave the visits as they are.
      let reinstated = 0, earned = 0;
      // A form sends nothing for an unticked box, so it also sends reinstate_form; the JSON API reinstates unless it says false/off.
      const wantReinstate = body.reinstate_form ? body.reinstate === "on" : !(body.reinstate === false || ["off", "false", "0"].includes(String(body.reinstate).toLowerCase()));
      if (body.decision === "upheld" && claim && wantReinstate) {
        const moved = await claims.reinstateVisits(db, claim, { actorId: admin.id, requestId });
        reinstated = moved.ids.length;
        for (const id of moved.ids) { const r = await earnVisit(db, id).catch(() => null); if (r && r.state === "pending") earned += 1; }
        await audit("adnet_claim", a, "reinstate", true, 200);
      }
      return done(true, reinstated ? `Answer sent. ${reinstated} visit${reinstated === 1 ? "" : "s"} counted again, ${earned} earning${earned === 1 ? "" : "s"} started.` : "Answer sent to the partner", { reinstated, earnings_started: earned });
    }
    return null;
  }

  // ---------------- rules
  if (area === "rules") {
    if (!a && method === "GET") {
      if (!(await can("read"))) return deny();
      const [settings, geo, networks] = await Promise.all([base.getSettings(db, SETTING_DEFAULTS), repo.listGeoRules(db), repo.listNetworks(db)]);
      const verification = Object.fromEntries(settingsInGroup("verification").map((k) => [k, settings[k]]));
      return isApi ? json({ success: true, data: { settings: verification, geo, networks } }) : html(await renderRules(env, admin, { pick: await adsOptions(db), settings: verification, geo, networks, canEdit: await can("update"), flash }));
    }
    if (method !== "POST") return null;
    if (!(await can("update"))) return deny();
    if (a === "geo" && !b) {
      const body = expandTargets(await readBody());
      const scope = ["global", "site", "campaign"].includes(body.scope) ? body.scope : null, mode = ["allow", "block"].includes(body.mode) ? body.mode : null, kind = ["country", "continent"].includes(body.kind) ? body.kind : null;
      // value is not cut to 2 characters: a three-letter code must be refused, not quietly shortened
      const value = clean(body.value, 8).toUpperCase(); const scopeId = scope === "global" ? "" : clean(body.scope_id, 64);
      if (!scope || !mode || !kind) return done(false, "scope_mode_and_kind_required");
      if (kind === "country" ? !/^[A-Z]{2}$/.test(value) || ["XX", "T1"].includes(value) : !CONTINENTS.includes(value)) return done(false, kind === "country" ? "two_letter_country_code_required" : "continent_code_required");
      if (scope !== "global" && !(ID.test(scopeId) && (scope === "site" ? await repo.getSite(db, scopeId) : await repo.getCampaign(db, scopeId)))) return done(false, "unknown_site_or_campaign");
      const id = await repo.addGeoRule(db, { scope, scopeId, mode, kind, value }, a0);
      await audit("adnet_geo_rule", id || "dup", "add", !!id, id ? 200 : 409);
      return id ? done(true, "Rule added", { id }) : done(false, "rule_already_exists", { status: 409 });
    }
    if (a === "geo" && ID.test(b || "") && c === "delete") {
      const ok = await repo.deleteGeoRule(db, b, a0);
      await audit("adnet_geo_rule", b, "remove", ok, ok ? 200 : 404);
      return ok ? done(true, "Rule removed") : done(false, "not_found", { status: 404 });
    }
    if (a === "networks" && !b) {
      const body = expandTargets(await readBody()); const asn = /^\d{1,10}$/.test(String(body.asn ?? "").trim()) ? Number(String(body.asn).trim()) : 0; const label = clean(body.label, 80);
      if (!(asn >= 1 && asn <= 4294967295) || label.length < 2) return done(false, "asn_and_label_required");
      const kind = NETWORK_KINDS.includes(body.kind) ? body.kind : "blocked";
      const ok = await repo.addNetwork(db, { asn, label, kind }, a0);
      await audit("adnet_network", String(asn), kind, ok, ok ? 200 : 409);
      return ok ? done(true, `AS${asn} listed as ${kind}`) : done(false, "already_listed", { status: 409 });
    }
    if (a === "networks" && /^\d{1,10}$/.test(b || "") && c === "delete") {
      const ok = await repo.deleteNetwork(db, Number(b), a0);
      await audit("adnet_network", b, "unblock", ok, ok ? 200 : 404);
      return ok ? done(true, `AS${b} unblocked`) : done(false, "not_found", { status: 404 });
    }
    return null;
  }

  // ---------------- period report download (CSV, or Excel with format=xlsx)
  if (area === "reports" && a === "export" && method === "GET") {
    if (!(await can("read"))) return deny();
    const q = (k) => { const v = url.searchParams.get(k); return v && ID.test(v) ? v : null; };
    const day = (k, fallback) => (/^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get(k) || "") ? url.searchParams.get(k) : fallback);
    const period = url.searchParams.get("period") || "day", by = url.searchParams.get("by") || "none";
    if (!PERIODS[period] || !DIMENSIONS[by]) return json({ success: false, error: "bad_report_shape" }, 422);
    const to = day("to", new Date().toISOString().slice(0, 10)), from = day("from", new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10));
    const rows = await periodReport(db, { period, by, from, to, siteId: q("site"), partnerId: q("partner"), campaignId: q("campaign"), limit: REPORT_MAX + 1 });
    const head = ["period", by === "none" ? "group" : by, "clicks", "landed", "qualified", "in_review", "rejected", "abandoned", "earned_usd"];
    const csv = csvRow(head) + rows.slice(0, REPORT_MAX).map((r) => csvRow([r.period, r.name, r.clicks, r.landed, r.qualified, r.in_review, r.rejected, r.abandoned, csvMoney(r.earned_micro)])).join("");
    await audit("adnet_export", "report", "export", true, 200);
    return spreadsheet(url, new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="traffic-${period}-${from}-${to}.csv"`, "cache-control": "no-store", ...(rows.length > REPORT_MAX ? { "x-export-truncated": "true" } : {}) } }));
  }

  // ---------------- reports
  if (!a && method === "GET") {
    if (!(await can("read"))) return deny();
    const days = [1, 7, 30, 90].includes(Number(url.searchParams.get("days"))) ? Number(url.searchParams.get("days")) : 30;
    const q = (k) => { const v = url.searchParams.get(k); return v && ID.test(v) ? v : null; };
    const filters = { site: q("site"), partner: q("partner"), campaign: q("campaign") };
    const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 19).replace("T", " ");
    const common = { since, siteId: filters.site, partnerId: filters.partner, campaignId: filters.campaign };
    if (isApi) {
      const by = url.searchParams.get("by") || "day";
      if (!repo.REPORT_GROUPS.includes(by)) return json({ success: false, error: "bad_group" }, 422);
      return json({ success: true, data: await repo.report(db, { ...common, by }), days });
    }
    const keys = ["day", "country", "continent", "reason", "device", "referrer"];
    const reports = Object.fromEntries(await Promise.all(keys.map(async (k) => [k, await repo.report(db, { ...common, by: k })])));
    return html(await renderReports(env, admin, { pick: await adsOptions(db), days, filters, reports, flash }));
  }
  return null;
}
