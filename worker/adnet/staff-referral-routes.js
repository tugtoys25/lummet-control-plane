// Staff side of partner referrals, served through the Ad money route table (permission adnet_finance: read to look, update to change).
//   GET  /platform/ads/referrals[?tab=overview|referrers|partners|commissions&q=&status=&page=]
//   GET  referrals/export?kind=referrers|partners|commissions[&q=&status=&review=1][&format=xlsx]   CSV or Excel, same rows as the tab (read)
//   POST referrals/override   { partner_id, rate_percent (empty = program rate), tiers (empty = program tiers, e.g. "3:8,10:12"), blocked }
//   POST referrals/review     { partner_id, decision: approve|reject }       a flagged sign-up (same network as the referrer)
//   POST referrals/reassign   { partner_id, referrer_id (empty = detach), reason }
//   POST referrals/code-reset { partner_id }
//   POST referrals/settle     { visit_id }                                    a commission already inside a payout whose earning was reversed: debit the referrer
// The program switches and rates are the "referrals" settings (cards on the same page, saved through POST /platform/ads/settings).
import { SETTING_DEFAULTS } from "./config.js";
import { newCode, programFrom, mentionsReferrals, monthStart, REFERRAL_CLAUSE } from "./referrals.js";
import { parseTiers } from "./referral-tiers.js";
import { currentStandardVersion } from "../repositories/adnet-money.js";
import { spreadsheet } from "./xlsx.js";
import { staffReferrersCsv, staffRelationshipsCsv, staffCommissionsCsv, EXPORT_MAX } from "./referral-export.js";
import * as base from "../repositories/adnet.js";
import * as repo from "../repositories/adnet-referrals.js";
import { addAdjustment } from "../repositories/adnet-payouts.js";
import { renderStaffReferrals, STAFF_TABS } from "../views/pages/adnet-staff-referrals.js";

const PAGE = 25;
const program_ = (s) => programFrom(s);
const ID = /^[A-Za-z0-9-]{8,64}$/;
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max);

export async function handleStaffReferrals(c) {
  const { env, admin, db, method, a, url, pageNo, isApi, json, html, can, deny, done, readBody, audit, a0 } = c;
  if (!a && method === "GET") {
    if (!(await can("read"))) return deny();
    const tab = STAFF_TABS.some(([id]) => id === url.searchParams.get("tab")) ? url.searchParams.get("tab") : "overview";
    const q = clean(url.searchParams.get("q"), 80);
    const status = ["credited", "clawed_back", "clawback_review"].includes(url.searchParams.get("status")) ? url.searchParams.get("status") : "";
    const settings = await base.getSettings(db, SETTING_DEFAULTS);
    const off = (pageNo - 1) * PAGE;
    const data = { tab, q, status, page: pageNo, settings, program: programFrom(settings), canEdit: await can("update") };
    data.totals = await repo.programTotals(db);
    if (tab === "referrers") data.referrers = await repo.listReferrers(db, { q, limit: PAGE + 1, offset: off });
    if (tab === "partners") { data.relationships = await repo.listRelationships(db, { q, review: url.searchParams.get("review") === "1", limit: PAGE + 1, offset: off }); data.choices = await repo.referrerChoices(db); }
    if (tab === "commissions") data.commissions = await repo.listCommissionsStaff(db, { status, limit: PAGE + 1, offset: off });
    if (tab === "overview") {
      const terms = await currentStandardVersion(db).catch(() => null);
      data.terms = { version: terms ? terms.version : null, mentions: terms ? mentionsReferrals(terms.body) : false, ack: settings.referral_terms_ack === "on", clause: REFERRAL_CLAUSE };
      data.month = { spent: await repo.creditedSince(db, monthStart(new Date())), waiting: await repo.countUndecided(db, program_(settings).minReferredMicro) };
    }
    if (tab === "overview") { data.review = await repo.listRelationships(db, { review: true, limit: 10, offset: 0 }); data.clawReview = await repo.listCommissionsStaff(db, { status: "clawback_review", limit: 10, offset: 0 }); }
    for (const k of ["referrers", "relationships", "commissions"]) if (data[k]) { data.hasMore = data[k].length > PAGE; data[k] = data[k].slice(0, PAGE); }
    return isApi ? json({ success: true, data: { totals: data.totals, program: data.program, rows: data.referrers || data.relationships || data.commissions || [] } }) : html(await renderStaffReferrals(env, admin, { ...data, flash: c.flash }));
  }
  if (a === "export" && method === "GET") {
    if (!(await can("read"))) return deny();
    const kind = ["referrers", "partners", "commissions"].includes(url.searchParams.get("kind")) ? url.searchParams.get("kind") : "commissions";
    const q = clean(url.searchParams.get("q"), 80);
    const status = ["credited", "clawed_back", "clawback_review"].includes(url.searchParams.get("status")) ? url.searchParams.get("status") : "";
    const lim = { limit: EXPORT_MAX, offset: 0 };
    let list; let csv;
    if (kind === "referrers") { list = await repo.listReferrers(db, { q, ...lim }); csv = staffReferrersCsv(list); }
    else if (kind === "partners") { list = await repo.listRelationships(db, { q, review: url.searchParams.get("review") === "1", ...lim }); csv = staffRelationshipsCsv(list); }
    else { list = await repo.listCommissionsStaff(db, { status, ...lim }); csv = staffCommissionsCsv(list); }
    await audit("adnet_referral", kind, "export", true, 200);
    return spreadsheet(url, new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="referral-${kind}-${new Date().toISOString().slice(0, 10)}.csv"`, "cache-control": "no-store", "x-export-truncated": list.length >= EXPORT_MAX ? "yes" : "no" } }));
  }
  if (method !== "POST") return null;
  if (!(await can("update"))) return deny();
  const body = await readBody();
  const pid = clean(body.partner_id, 64);
  const to = "/platform/ads/referrals";
  if (a === "override") {
    if (!ID.test(pid)) return done(false, "unknown_partner", {}, to);
    const raw = clean(body.rate_percent, 8);
    let bps = null;
    if (raw !== "") { const n = Number(raw); if (!/^\d{1,2}(\.\d{1,2})?$/.test(raw) || !Number.isFinite(n) || n > 50) return done(false, "rate_must_be_0_to_50_percent", {}, `${to}?tab=referrers`); bps = Math.round(n * 100); }
    const tiers = parseTiers(clean(body.tiers, 200));
    if (!tiers.ok) return done(false, tiers.error, {}, `${to}?tab=referrers`);
    if (!(await repo.setOverride(db, { id: pid, rateBps: bps, tiers: tiers.value, blocked: body.blocked === "on" || body.blocked === "1" }, a0))) return done(false, "unknown_partner", { status: 404 }, `${to}?tab=referrers`);
    await audit("adnet_referral", pid, "override", true, 200);
    return done(true, "Referrer settings saved", {}, `${to}?tab=referrers`);
  }
  if (a === "review") {
    const approve = body.decision === "approve"; if (!approve && body.decision !== "reject") return done(false, "choose_approve_or_reject", {}, to);
    if (!ID.test(pid) || !(await repo.decideReview(db, { id: pid, approve }, a0))) return done(false, "nothing_to_review", { status: 404 }, to);
    await audit("adnet_referral", pid, approve ? "review_approve" : "review_reject", true, 200);
    return done(true, approve ? "Referral approved: commission can accrue" : "Referral rejected and unlinked", {}, to);
  }
  if (a === "reassign") {
    const reason = clean(body.reason, 300); if (reason.length < 5) return done(false, "reason_required_5_to_300_characters", {}, `${to}?tab=partners`);
    const referrerId = clean(body.referrer_id, 64);
    if (!ID.test(pid) || (referrerId && !ID.test(referrerId))) return done(false, "unknown_partner", {}, `${to}?tab=partners`);
    const r = await repo.reassign(db, { id: pid, referrerId: referrerId || null, reason }, a0);
    if (!r.ok) return done(false, r.error, {}, `${to}?tab=partners`);
    await audit("adnet_referral", pid, referrerId ? "reassign" : "detach", true, 200);
    return done(true, referrerId ? "Referrer changed" : "Referrer removed", {}, `${to}?tab=partners`);
  }
  if (a === "code-reset") {
    if (!ID.test(pid)) return done(false, "unknown_partner", {}, `${to}?tab=referrers`);
    let ok = false; for (let i = 0; i < 5 && !ok; i += 1) ok = await repo.replaceCode(db, pid, newCode(), a0);
    if (!ok) return done(false, "could_not_reset_code", { status: 409 }, `${to}?tab=referrers`);
    await audit("adnet_referral", pid, "code_reset", true, 200);
    return done(true, "New referral code created. The old link no longer works.", {}, `${to}?tab=referrers`);
  }
  if (a === "settle") {
    const visitId = clean(body.visit_id, 90); const k = visitId ? await repo.getCommission(db, visitId) : null;
    if (!k || k.status !== "clawback_review") return done(false, "nothing_to_settle", { status: 404 }, `${to}?tab=commissions&status=clawback_review`);
    await addAdjustment(db, { partnerId: k.referrer_id, amountMicro: -Number(k.amount_micro), reason: "Referral commission reversed (already paid out)", actorId: admin.id, requestId: a0.requestId });
    await repo.settleClaw(db, visitId, a0);
    await audit("adnet_referral", visitId, "settle", true, 200);
    return done(true, "Commission taken back from the referrer's balance", {}, `${to}?tab=commissions&status=clawback_review`);
  }
  return null;
}
