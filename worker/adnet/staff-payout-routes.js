import { spreadsheet } from "./xlsx.js";
// Staff routes for Partner Ads phase 5: payout queue, payout detail and actions, payment methods, adjustments, reconciliation, exports.
// Pages and forms under /platform/ads/payouts, the same actions as JSON under /api/platform/ads/payouts.
//   GET payouts[?status=&q=&from=&to=&page=]                 queue, report, reconciliation, settings     (adnet_payouts read)
//   GET payouts/export?kind=payouts|ledger[&filters]          CSV (payouts: adnet_payouts read; ledger: adnet_finance read)
//   GET payouts/reconcile                                     JSON/page check of ledger vs earnings, payouts, items  (adnet_finance read)
//   GET|POST payouts/methods, POST payouts/methods/:id/update|install|uninstall|retire|activate                  (adnet_payouts read / update)
//   POST payouts/adjust                                       credit or debit a partner balance           (adnet_finance update)
//   POST payouts/2fa-reset                                    reset a partner's two-factor                (adnet_payments update)
//   GET payouts/:id  ·  GET payouts/:id/details (payer, logged)  ·  POST payouts/:id/approve|reject|processing|paid|fail
//   approve and reject need adnet_payouts update; processing, paid and fail need adnet_payments update, so approver and payer can be different people.
import { hasPermission } from "../rbac.js";
import { adsDb, SETTING_DEFAULTS } from "./config.js";
import { parseMoney } from "./money.js";
import { METHOD_KINDS, TRANSITIONS, parseFieldSpec, cleanText, validDay, needsDualControl } from "./payouts.js";
import { validateFieldList } from "./payout-fields.js";
import { RECOMMENDED, getTemplate, templateToMethod } from "./payout-templates.js";
import * as base from "../repositories/adnet.js";
import * as repo from "../repositories/adnet-payouts.js";
import * as svc from "./payout-service.js";
import { renderQueue, renderPayout, renderMethods } from "../views/pages/adnet-staff-payouts.js";

const PAGE = 25; const EXPORT_MAX = 20000;
const ID = /^[A-Za-z0-9-]{8,64}$/;
const RESERVED = new Set(["methods", "export", "reconcile", "adjust", "2fa-reset"]);
const SAFE = /[^a-z0-9_ ,.:/#()-]/gi;

export async function handleAdnetPayoutRoute(ctx) {
  const { env, request, url, method, path, admin, requestId, logAudit, json, html } = ctx;
  const m = /^\/(api\/)?platform\/ads\/payouts(?:\/([^/]+))?(?:\/([^/]+))?(?:\/([^/]+))?$/.exec(path);
  if (!m) return null;
  const isApi = !!m[1]; const [, , a, b, c] = m;
  const can = (resource, action) => hasPermission(env, admin, "platform", resource, action);
  const deny = () => (isApi ? json({ success: false, error: "forbidden" }, 403) : html(`<!DOCTYPE html><html><body style="font-family:sans-serif;padding:40px"><h1>403 — Forbidden</h1><p>You don't have access to this. Ask a super admin to grant it.</p><a href="/dashboard">Back to dashboard</a></body></html>`, 403));
  const db = adsDb(env);
  if (!db) return isApi ? json({ success: false, error: "ads_db_not_configured" }, 409) : html(`<!DOCTYPE html><html><body style="font-family:sans-serif;padding:40px"><p>The ADS_DB database is not bound to this Worker. See docs/ADNET_PHASE1.md.</p><a href="/platform/ads">Partner Ads</a></body></html>`);
  const flash = (() => { const f = url.searchParams.get("flash"); return f ? { message: f.slice(0, 300), type: url.searchParams.get("flash_type") === "error" ? "error" : "success" } : null; })();
  const back = (to, message, type = "success") => new Response(null, { status: 302, headers: { Location: `${to}${to.includes("?") ? "&" : "?"}flash=${encodeURIComponent(message)}&flash_type=${type}` } });
  const readBody = async () => {
    const ct = request.headers.get("content-type") || "";
    try {
      if (ct.includes("application/json")) { const t = await request.text(); return t.length <= 40000 ? JSON.parse(t) : {}; }
      return Object.fromEntries([...(await request.formData()).entries()].map(([k, v]) => [k, typeof v === "string" ? v : String(v)]));
    } catch (_) { return {}; }
  };
  const home = "/platform/ads/payouts";
  const done = (ok, message, extra = {}, to = home) => (isApi ? json(ok ? { success: true, ...extra } : { success: false, error: message }, ok ? 200 : extra.status || 422) : back(to, ok ? message : `Could not do that: ${String(message).replace(SAFE, "")}`, ok ? "success" : "error"));
  const audit = (res, id, action, ok, status) => logAudit(env, { adminId: admin.id, endpoint: path, method, resource: res, resourceId: id, action, success: ok, statusCode: status, requestId, ipHash: ctx.ipHash });
  const a0 = { actorId: admin.id, requestId };
  const pageNo = Math.min(10000, Math.max(1, Number.parseInt(url.searchParams.get("page") || "1", 10) || 1));
  const today = () => new Date().toISOString().slice(0, 10);
  const q = (k) => cleanText(url.searchParams.get(k), 80);
  const dayOrNull = (v) => (v && validDay(v) ? v : "");

  // ---------- queue
  if (!a && method === "GET") {
    if (!(await can("adnet_payouts", "read"))) return deny();
    const filters = { status: TRANSITIONS && ["requested", "approved", "processing", "paid", "rejected", "failed", "cancelled"].includes(q("status")) ? q("status") : "", q: q("q"), from: dayOrNull(q("from")), to: dayOrNull(q("to")) };
    const rfrom = dayOrNull(q("rfrom")) || `${today().slice(0, 8)}01`, rto = dayOrNull(q("rto")) || today();
    const [list, counts, data, settings, canFinance] = await Promise.all([repo.listPayouts(db, filters, { limit: PAGE, offset: (pageNo - 1) * PAGE }), repo.payoutCounts(db), repo.payoutReport(db, { from: rfrom, to: rto }), svc.loadSettings(db), can("adnet_finance", "read")]);
    const recon = canFinance ? await repo.reconcile(db) : null;
    if (isApi) return json({ success: true, data: { payouts: list.rows, total: list.total, counts, report: data, reconciliation: recon } });
    return html(await renderQueue(env, admin, { list: list.rows, total: list.total, page: pageNo, pageSize: PAGE, filters, counts, report: { from: rfrom, to: rto, data }, recon, settings, canAct: await can("adnet_payouts", "update"), canFinance: await can("adnet_finance", "update"), flash }));
  }

  // ---------- reconciliation, exports
  if (a === "reconcile" && !b && method === "GET") { if (!(await can("adnet_finance", "read"))) return deny(); const r = await repo.reconcile(db); return isApi ? json({ success: true, data: r }) : back(home, r.ok ? "The ledger agrees with everything else." : `${r.issues.length} reconciliation problems`, r.ok ? "success" : "error"); }
  if (a === "export" && !b && method === "GET") {
    const kind = q("kind");
    if (kind === "ledger") {
      if (!(await can("adnet_finance", "read"))) return deny();
      const pid = ID.test(q("partner")) ? q("partner") : null;
      const rows = await repo.listLedgerRange(db, { partnerId: pid, from: dayOrNull(q("from")) || null, to: dayOrNull(q("to")) || null, limit: EXPORT_MAX });
      await audit("adnet_export", "ledger", "export", true, 200);
      return spreadsheet(url, new Response(svc.ledgerCsv(rows), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="ledger-${today()}.csv"`, "cache-control": "no-store", "x-export-truncated": rows.length >= EXPORT_MAX ? "yes" : "no" } }));
    }
    if (kind === "payouts") {
      if (!(await can("adnet_payouts", "read"))) return deny();
      const list = await repo.listPayouts(db, { status: q("status"), q: q("q"), from: dayOrNull(q("from")), to: dayOrNull(q("to")) }, { limit: EXPORT_MAX, offset: 0 });
      await audit("adnet_export", "payouts", "export", true, 200);
      return spreadsheet(url, new Response(svc.payoutsCsv(list.rows), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="payouts-${today()}.csv"`, "cache-control": "no-store", "x-export-truncated": list.rows.length >= EXPORT_MAX ? "yes" : "no" } }));
    }
    return done(false, "kind_must_be_payouts_or_ledger");
  }

  // ---------- methods
  if (a === "methods") {
    if (!b && method === "GET") { if (!(await can("adnet_payouts", "read"))) return deny(); const methods = await repo.listMethods(db); return isApi ? json({ success: true, data: methods }) : html(await renderMethods(env, admin, { methods, canEdit: await can("adnet_payouts", "update"), flash, template: getTemplate(url.searchParams.get("template") || "") })); }
    if (method !== "POST") return null;
    if (!(await can("adnet_payouts", "update"))) return deny();
    const body = await readBody(); const to = `${home}/methods`;
    if (ID.test(b || "") && (c === "retire" || c === "activate")) { const ok = await repo.setMethodStatus(db, b, c === "retire" ? "retired" : "active", a0); await audit("adnet_payout_method", b, c, ok, ok ? 200 : 409); return ok ? done(true, "Done", {}, to) : done(false, "nothing_to_change", { status: 409 }, to); }
    // Install / uninstall at any time. Uninstalling keeps the method working for partners who already use it.
    if (ID.test(b || "") && (c === "install" || c === "uninstall")) { const ok = await repo.setMethodAvailability(db, b, c, a0); await audit("adnet_payout_method", b, c, ok, ok ? 200 : 409); return ok ? done(true, c === "install" ? "Installed" : "Uninstalled. Partners who already use it keep it", {}, to) : done(false, "nothing_to_change", { status: 409 }, to); }
    // One click: add a ready-made method (or the recommended set). Existing codes are skipped, never overwritten.
    if (b === "from-template" && !c) {
      const ids = body.template === "recommended" ? RECOMMENDED : [String(body.template ?? "")];
      const one = ids.length === 1; let added = 0, skipped = 0, restored = 0;
      const minText0 = cleanText(body.min, 20); const min0 = one && minText0 ? parseMoney(minText0) : null;
      if (one && minText0 && min0 === null) return done(false, "minimum_must_be_dollars", {}, to);
      for (const tid of ids) {
        const t = getTemplate(tid); if (!t) return done(false, "unknown_template", {}, to);
        // A template that was installed before and then uninstalled or retired comes back (with the staff's earlier wording) instead of failing on its code.
        const earlier = one && body.code ? null : await repo.getMethodByCode(db, t.code);
        if (earlier && (!earlier.accepting_new || earlier.status === "retired")) { const back = await repo.setMethodAvailability(db, earlier.id, "install", a0); await audit("adnet_payout_method", earlier.id, "install", back, back ? 200 : 409); if (back) { restored++; continue; } }
        const made = templateToMethod(t, one ? { code: cleanText(body.code, 30) || undefined, name: cleanText(body.name, 80) || undefined, feeNote: body.fee_note === undefined ? undefined : cleanText(body.fee_note, 200).slice(0, 200), instructions: body.instructions === undefined ? undefined : cleanText(body.instructions, 600).slice(0, 600) } : {});
        if (!made.ok) return done(false, made.error, {}, to);
        if (!/^[a-z][a-z0-9_]{2,29}$/.test(made.method.code) || made.method.name.length < 2 || made.method.name.length > 80) return done(false, "code_lowercase_3_to_30_and_a_kind_are_required", {}, to);
        const id = await repo.createMethod(db, { ...made.method, minMicro: min0, sort: one ? Math.max(0, Math.min(1000, Number.parseInt(body.sort, 10) || 0)) : (added + skipped + 1) * 10 }, a0);
        await audit("adnet_payout_method", id || "dup", "create_from_template", !!id, id ? 200 : 409);
        if (id) added++; else skipped++;
      }
      if (!added && !restored) return done(false, one ? "that_code_is_already_used" : "those_methods_already_exist", { status: 409 }, to);
      const n = added + restored;
      return done(true, `${n} method${n === 1 ? "" : "s"} added${restored ? ` (${restored} installed again)` : ""}${skipped ? `, ${skipped} already existed` : ""}`, { added, restored, skipped }, to);
    }
    const minText = cleanText(body.min, 20); const minMicro = minText ? parseMoney(minText) : null;
    if (minText && minMicro === null) return done(false, "minimum_must_be_dollars", {}, to);
    const name = cleanText(body.name, 80);
    if (name.length < 2 || name.length > 80) return done(false, "name_2_to_80_characters", {}, to);
    const common = { name, minMicro, feeNote: cleanText(body.fee_note, 200).slice(0, 200), instructions: cleanText(body.instructions, 600).slice(0, 600), sort: Math.max(0, Math.min(1000, Number.parseInt(body.sort, 10) || 0)) };
    if (!b) {
      const code = cleanText(body.code, 30); const kind = METHOD_KINDS.includes(body.kind) ? body.kind : null;
      if (!/^[a-z][a-z0-9_]{2,29}$/.test(code) || !kind) return done(false, "code_lowercase_3_to_30_and_a_kind_are_required", {}, to);
      const spec = Array.isArray(body.fields) ? validateFieldList(body.fields) : parseFieldSpec(body.fields); if (!spec.ok) return done(false, spec.error, {}, to);
      const id = await repo.createMethod(db, { ...common, code, kind, fields: spec.fields }, a0); await audit("adnet_payout_method", id || "dup", "create", !!id, id ? 200 : 409);
      return id ? done(true, "Method added", { id }, to) : done(false, "that_code_is_already_used", { status: 409 }, to);
    }
    if (ID.test(b) && c === "update") { const ok = await repo.updateMethod(db, b, common, a0); await audit("adnet_payout_method", b, "update", ok, ok ? 200 : 404); return ok ? done(true, "Saved", {}, to) : done(false, "not_found", { status: 404 }, to); }
    return null;
  }

  // ---------- adjustments and two-factor reset
  if (a === "adjust" && !b && method === "POST") {
    if (!(await can("adnet_finance", "update"))) return deny();
    const r = await svc.adjust(db, admin, await readBody(), { requestId }); await audit("adnet_adjustment", r.id || "none", "adjust", r.ok, r.ok ? 200 : 422);
    return r.ok ? done(true, "Adjustment recorded", { id: r.id }) : done(false, r.error);
  }
  if (a === "2fa-reset" && !b && method === "POST") {
    if (!(await can("adnet_payments", "update"))) return deny();
    const body = await readBody(); const pid = String(body.partner_id ?? "").trim();
    if (!ID.test(pid)) return done(false, "unknown_partner");
    const r = await svc.staffResetMfa(db, pid, admin, body.reason, { requestId }); await audit("adnet_partner", pid, "mfa_reset", r.ok, r.ok ? 200 : 422);
    return r.ok ? done(true, "Two-factor reset") : done(false, r.error);
  }

  // ---------- one payout
  if (ID.test(a || "") && !RESERVED.has(a)) {
    const detail = `${home}/${a}`;
    if (!b && method === "GET") {
      if (!(await can("adnet_payouts", "read")) && !(await can("adnet_payments", "read"))) return deny();
      const p = await repo.getPayout(db, a); if (!p) return isApi ? json({ success: false, error: "not_found" }, 404) : html("Not found", 404);
      const [items, itemSummary, audits, settings] = await Promise.all([repo.listPayoutItems(db, a, { limit: 50, offset: 0 }), repo.payoutItemsSummary(db, a), base.listAudit(db, { entityType: "payout", entityId: a, limit: 50, offset: 0 }), svc.loadSettings(db)]);
      const view = { p: { ...p, payee_enc: undefined, payee_iv: undefined }, items, itemSummary, audit: audits };
      if (isApi) return json({ success: true, data: view });
      return html(await renderPayout(env, admin, { ...view, canApprove: await can("adnet_payouts", "update"), canPay: await can("adnet_payments", "update"), canReveal: await can("adnet_payments", "read"), revealed: null, dual: needsDualControl(settings, Number(p.amount_micro)), flash }));
    }
    if (b === "details" && !c && method === "GET") {
      if (!(await can("adnet_payments", "read"))) return deny();
      const r = await svc.revealPayee(env, db, admin, a, { requestId }); await audit("adnet_payout", a, "view_details", r.ok, r.ok ? 200 : 404);
      if (!r.ok) return done(false, r.error, { status: 404 }, detail);
      if (isApi) return json({ success: true, data: { fields: r.fields } });
      const p = await repo.getPayout(db, a); const [items, itemSummary, audits, settings] = await Promise.all([repo.listPayoutItems(db, a, { limit: 50, offset: 0 }), repo.payoutItemsSummary(db, a), base.listAudit(db, { entityType: "payout", entityId: a, limit: 50, offset: 0 }), svc.loadSettings(db)]);
      return new Response(await renderPayout(env, admin, { p: { ...p, payee_enc: undefined, payee_iv: undefined }, items, itemSummary, audit: audits, canApprove: await can("adnet_payouts", "update"), canPay: await can("adnet_payments", "update"), canReveal: true, revealed: r, dual: needsDualControl(settings, Number(p.amount_micro)), flash }), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    }
    if (b && !c && method === "POST" && Object.prototype.hasOwnProperty.call(TRANSITIONS, b) && !TRANSITIONS[b].partner) {
      if (!(await can(TRANSITIONS[b].perm, "update"))) return deny();
      const r = await svc.staffMovePayout(db, admin, a, b, await readBody(), { requestId }); await audit("adnet_payout", a, b, r.ok, r.ok ? 200 : r.status || 422);
      return r.ok ? done(true, `Payout is now ${r.to}`, { status: r.to }, detail) : done(false, r.error, { status: r.status }, detail);
    }
  }
  return null;
}
