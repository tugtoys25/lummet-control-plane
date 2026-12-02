// Staff routes for Partner Ads phase 4: rates, agreements, finance (balances, ledger, budgets, reversals). Pages and forms under
// /platform/ads/..., the same actions as JSON under /api/platform/ads/... Amounts are typed as dollars and converted exactly to micro-dollars.
//
//   rates       GET rates[?campaign=&country=] | POST rates/countries | POST rates/countries/:cc/delete | POST rates/rules | POST rates/rules/:id/retire
//               POST rates/agreement-tiers                                                            (adnet_rates read / update)
//   agreements  GET agreements | POST agreements | GET agreements/:id | POST agreements/:id/versions | POST agreements/versions/:vid/update|publish
//                                                                                                     (adnet_agreements read / update)
//   finance     GET finance | GET finance/ledger | POST finance/budgets | POST finance/budgets/:id/retire | POST finance/reverse | POST finance/release
//               money settings are saved through POST /platform/ads/settings                           (adnet_finance read / update)
import { expandTargets } from "./targets.js";
import { adsOptions } from "../repositories/adnet-pickers.js";
import { hasPermission } from "../rbac.js";
import { adsDb, SETTING_DEFAULTS, REASON_MAX, settingsInGroup } from "./config.js";
import { parseMoney } from "./money.js";
import { resolveRate } from "./rates.js";
import { reverseVisitEarning, sweepMoney } from "./earnings.js";
import * as base from "../repositories/adnet.js";
import * as ads from "../repositories/adnet-ads.js";
import * as repo from "../repositories/adnet-money.js";
import { handleStaffReferrals } from "./staff-referral-routes.js";
import { renderRates, renderAgreements, renderAgreement, renderFinance, renderLedger } from "../views/pages/adnet-staff-money.js";

const PAGE = 25;
const ID = /^[A-Za-z0-9-]{8,64}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SAFE = /[^a-z_ ]/g;
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max);
const validDay = (s) => DAY.test(s) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);

export async function handleAdnetMoneyRoute(ctx) {
  const { env, request, url, method, path, admin, requestId, logAudit, json, html } = ctx;
  const m = /^\/(api\/)?platform\/ads\/(rates|agreements|finance|referrals)(?:\/([^/]+))?(?:\/([^/]+))?(?:\/([^/]+))?$/.exec(path);
  if (!m) return null;
  const isApi = !!m[1];
  const [, , area, a, b, c] = m;
  const resource = { rates: "adnet_rates", agreements: "adnet_agreements", finance: "adnet_finance", referrals: "adnet_referrals" }[area];
  // Referrals have their own permission (adnet_referrals). Finance holders keep access, so nobody is locked out by phase 24; grant adnet_referrals alone to give someone Referrals without Finance.
  const can = area === "referrals"
    ? async (action) => (await hasPermission(env, admin, "platform", "adnet_referrals", action)) || (await hasPermission(env, admin, "platform", "adnet_finance", action))
    : (action) => hasPermission(env, admin, "platform", resource, action);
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
  const home = `/platform/ads/${area}`;
  const done = (ok, message, extra = {}, to = home) => (isApi ? json(ok ? { success: true, ...extra } : { success: false, error: message }, ok ? 200 : extra.status || 422) : back(to, ok ? message : `Could not save: ${String(message).replace(SAFE, "")}`, ok ? "success" : "error"));
  const a0 = { actorId: admin.id, requestId };
  const audit = (res, id, action, ok, status) => logAudit(env, { adminId: admin.id, endpoint: path, method, resource: res, resourceId: id, action, success: ok, statusCode: status, requestId, ipHash: ctx.ipHash });
  const pageNo = Math.min(10000, Math.max(1, Number.parseInt(url.searchParams.get("page") || "1", 10) || 1));
  const today = () => new Date().toISOString().slice(0, 10);

  // ================= rates
  if (area === "rates") {
    if (!a && method === "GET") {
      if (!(await can("read"))) return deny();
      const [tiers, countryTiers, rules] = await Promise.all([repo.listTiers(db), repo.listCountryTiers(db), repo.listRateRules(db)]);
      let preview = null;
      const cid = url.searchParams.get("campaign"), country = String(url.searchParams.get("country") || "").toUpperCase();
      if (cid && ID.test(cid) && /^[A-Z]{2}$/.test(country)) { const camp = await ads.getCampaign(db, cid); if (camp) preview = { country, ...(await resolveRate(db, { partnerId: camp.partner_id, campaignId: cid, country })) }; }
      return isApi ? json({ success: true, data: { tiers, countryTiers, rules, preview } }) : html(await renderRates(env, admin, { pick: await adsOptions(db), tiers, countryTiers, rules, preview, canEdit: await can("update"), flash }));
    }
    if (method !== "POST") return null;
    if (!(await can("update"))) return deny();
    const body = expandTargets(await readBody());
    if (a === "countries" && !b) {
      const country = clean(body.country, 8).toUpperCase(); const tier = clean(body.tier_id, 20);
      if (!/^[A-Z]{2}$/.test(country) || ["XX", "T1"].includes(country)) return done(false, "two_letter_country_code_required");
      if (!(await repo.listTiers(db)).some((t) => t.id === tier)) return done(false, "unknown_tier");
      await repo.setCountryTier(db, { country, tierId: tier }, a0); await audit("adnet_country_tier", country, "set", true, 200);
      return done(true, `${country} is in ${tier}`);
    }
    if (a === "tiers" && /^[a-z0-9_-]{1,20}$/.test(b || "") && c === "visibility") {
      const show = clean(body.show, 4); if (show !== "on" && show !== "off") return done(false, "choose_on_or_off");
      if (!(await repo.setTierVisible(db, { id: b, visible: show === "on" }, a0))) return done(false, "unknown_tier", { status: 404 });
      await audit("adnet_tier_visibility", b, show, true, 200); return done(true, `${b} is now ${show === "on" ? "shown to" : "hidden from"} partners`);
    }
    if (a === "countries" && /^[A-Za-z]{2}$/.test(b || "") && c === "delete") { const ok = await repo.removeCountryTier(db, b.toUpperCase(), a0); return ok ? done(true, "Removed") : done(false, "not_found", { status: 404 }); }
    if (a === "rules" && !b) {
      const scope = ["global", "agreement", "campaign"].includes(body.scope) ? body.scope : null, kind = ["country", "tier", "flat"].includes(body.kind) ? body.kind : null;
      if (!scope || !kind) return done(false, "scope_and_kind_required");
      const scopeId = scope === "global" ? "" : clean(body.scope_id, 64);
      if (scope === "campaign" && !(ID.test(scopeId) && (await ads.getCampaign(db, scopeId)))) return done(false, "unknown_campaign");
      if (scope === "agreement" && !(ID.test(scopeId) && (await repo.getVersion(db, scopeId)))) return done(false, "unknown_agreement_version");
      if (kind === "flat" && scope !== "campaign") return done(false, "flat_rates_are_for_campaigns_only");
      let value = kind === "flat" ? "" : clean(body.value, 20);
      if (kind === "country") { value = value.toUpperCase(); if (!/^[A-Z]{2}$/.test(value) || ["XX", "T1"].includes(value)) return done(false, "two_letter_country_code_required"); }
      if (kind === "tier" && !(await repo.listTiers(db)).some((t) => t.id === value)) return done(false, "unknown_tier");
      const amount = parseMoney(body.amount);
      if (amount === null) return done(false, "amount_must_be_dollars_with_up_to_6_decimals");
      const from = clean(body.from, 10) || today(), to = clean(body.to, 10) || null;
      if (!validDay(from) || (to && (!validDay(to) || to < from))) return done(false, "bad_dates");
      if ((await repo.listRateRules(db, { activeOnly: true })).some((r) => r.scope === scope && r.scope_id === scopeId && r.target_kind === kind && r.target_value === value && r.effective_from === from)) return done(false, "a_rule_for_that_start_date_exists_retire_it_first", { status: 409 });
      const id = await repo.addRateRule(db, { scope, scopeId, kind, value, amountMicro: amount, from, to }, a0); await audit("adnet_rate", id, "add", true, 200);
      return done(true, "Rate added", { id });
    }
    if (a === "rules" && ID.test(b || "") && c === "retire") { const ok = await repo.retireRateRule(db, b, a0); await audit("adnet_rate", b, "retire", ok, ok ? 200 : 404); return ok ? done(true, "Rate retired") : done(false, "not_found_or_already_retired", { status: 404 }); }
    if (a === "agreement-tiers" && !b) {
      const country = clean(body.country, 8).toUpperCase(), tier = clean(body.tier_id, 20), vid = clean(body.version_id, 64);
      const v = ID.test(vid) ? await repo.getVersion(db, vid) : null;
      if (!v || !v.agreement_partner_id) return done(false, "custom_agreement_version_required", {}, `/platform/ads/agreements`);
      if (!/^[A-Z]{2}$/.test(country) || !(await repo.listTiers(db)).some((t) => t.id === tier)) return done(false, "country_and_tier_required", {}, `/platform/ads/agreements/${v.agreement_id}`);
      await repo.setAgreementTier(db, { versionId: vid, country, tierId: tier }); await audit("adnet_agreement_tier", vid, "set", true, 200);
      return done(true, "Saved", {}, `/platform/ads/agreements/${v.agreement_id}`);
    }
    return null;
  }

  // ================= agreements
  if (area === "agreements") {
    if (!a && method === "GET") {
      if (!(await can("read"))) return deny();
      const list = await repo.listAgreements(db);
      return isApi ? json({ success: true, data: list }) : html(await renderAgreements(env, admin, { pick: await adsOptions(db), agreements: list, canEdit: await can("update"), hasStandard: list.some((x) => !x.partner_id), flash }));
    }
    if (!a && method === "POST") {
      if (!(await can("update"))) return deny();
      const body = expandTargets(await readBody()); const name = clean(body.name, 100); const partnerId = clean(body.partner_id, 64) || null;
      if (name.length < 3) return done(false, "name_required");
      if (partnerId && !(ID.test(partnerId) && (await base.getPartner(db, partnerId)))) return done(false, "unknown_partner");
      if (!partnerId && (await repo.standardAgreement(db))) return done(false, "a_standard_agreement_already_exists", { status: 409 });
      const id = crypto.randomUUID(); await repo.createAgreement(db, { id, name, partnerId }, a0); await audit("adnet_agreement", id, "create", true, 200);
      return isApi ? json({ success: true, id }) : back(`/platform/ads/agreements/${id}`, "Agreement created");
    }
    if (a === "versions" && ID.test(b || "") && (c === "update" || c === "publish") && method === "POST") {
      if (!(await can("update"))) return deny();
      const v = await repo.getVersion(db, b); if (!v) return isApi ? json({ success: false, error: "not_found" }, 404) : html("Not found", 404);
      const to = `/platform/ads/agreements/${v.agreement_id}`;
      if (c === "update") {
        const body = expandTargets(await readBody()); const title = clean(body.title, 150), text = String(body.body ?? "").replace(/\u0000/g, "").trim().slice(0, 20000);
        if (!title || text.length < 10) return done(false, "title_and_terms_required", {}, to);
        return (await repo.updateDraft(db, { id: b, title, body: text })) ? done(true, "Draft saved", {}, to) : done(false, "only_drafts_can_be_edited", { status: 409 }, to);
      }
      const ok = await repo.publishVersion(db, { id: b, agreementId: v.agreement_id }, a0); await audit("adnet_agreement", b, "publish", ok, ok ? 200 : 409);
      return ok ? done(true, "Published", {}, to) : done(false, "only_drafts_can_be_published", { status: 409 }, to);
    }
    if (ID.test(a || "")) {
      const ag = await repo.getAgreement(db, a); if (!ag) return isApi ? json({ success: false, error: "not_found" }, 404) : html("Not found", 404);
      if (!b && method === "GET") {
        if (!(await can("read"))) return deny();
        const versions = await repo.listVersions(db, a); const acceptances = {};
        for (const v of versions) if (v.status !== "draft") acceptances[v.id] = await repo.listAcceptances(db, v.id);
        return isApi ? json({ success: true, data: { agreement: ag, versions, acceptances } }) : html(await renderAgreement(env, admin, { agreement: ag, versions, tiers: await repo.listTiers(db), acceptances, canEdit: await can("update"), flash }));
      }
      if (b === "versions" && !c && method === "POST") {
        if (!(await can("update"))) return deny();
        const body = expandTargets(await readBody()); const title = clean(body.title, 150), text = String(body.body ?? "").replace(/\u0000/g, "").trim().slice(0, 20000);
        if (!title || text.length < 10) return done(false, "title_and_terms_required", {}, `/platform/ads/agreements/${a}`);
        const id = await repo.addDraftVersion(db, { agreementId: a, title, body: text }, a0);
        return isApi ? json({ success: true, id }) : back(`/platform/ads/agreements/${a}`, "Draft saved");
      }
    }
    return null;
  }

  if (area === "referrals") return handleStaffReferrals({ env, admin, db, method, a, url, pageNo, isApi, json, html, can, deny, done, readBody, audit, a0, flash });

  // ================= finance
  if (!a && method === "GET") {
    if (!(await can("read"))) return deny();
    const [bal, budgets, settings] = await Promise.all([repo.allBalances(db, { limit: PAGE, offset: (pageNo - 1) * PAGE }), repo.listBudgets(db), base.getSettings(db, SETTING_DEFAULTS)]);
    const moneySettings = Object.fromEntries(settingsInGroup("money").map((k) => [k, settings[k]]));
    return isApi ? json({ success: true, data: { balances: bal.rows, total: bal.total, budgets, settings: moneySettings } }) : html(await renderFinance(env, admin, { pick: await adsOptions(db), balances: bal.rows, total: bal.total, page: pageNo, pageSize: PAGE, budgets, settings: moneySettings, canEdit: await can("update"), canSettings: await can("update"), flash }));
  }
  if (a === "ledger" && !b && method === "GET") {
    if (!(await can("read"))) return deny();
    const partnerId = url.searchParams.get("partner"); const pid = partnerId && ID.test(partnerId) ? partnerId : null;
    const list = await repo.listLedger(db, { partnerId: pid, limit: PAGE + 1, offset: (pageNo - 1) * PAGE });
    return isApi ? json({ success: true, data: list.slice(0, PAGE), hasMore: list.length > PAGE }) : html(await renderLedger(env, admin, { rows: list.slice(0, PAGE), page: pageNo, hasMore: list.length > PAGE, partnerId: pid }));
  }
  if (method !== "POST") return null;
  if (!(await can("update"))) return deny();
  const body = expandTargets(await readBody());
  if (a === "budgets" && !b) {
    const scope = ["global", "site", "campaign", "partner"].includes(body.scope) ? body.scope : null, period = ["total", "day", "week", "month"].includes(body.period) ? body.period : null;
    if (!scope || !period) return done(false, "scope_and_period_required");
    const scopeId = scope === "global" ? "*" : clean(body.scope_id, 64);
    if (scope === "campaign" && !(ID.test(scopeId) && (await ads.getCampaign(db, scopeId)))) return done(false, "unknown_campaign");
    if (scope === "site" && scopeId !== "*" && !(ID.test(scopeId) && (await ads.getSite(db, scopeId)))) return done(false, "unknown_site");
    if (scope === "partner" && scopeId !== "*" && !(ID.test(scopeId) && (await base.getPartner(db, scopeId)))) return done(false, "unknown_partner");
    const capText = clean(body.cap, 20), visitsText = clean(body.cap_visits, 12);
    const capMicro = capText ? parseMoney(capText) : null, capVisits = visitsText ? (/^\d{1,9}$/.test(visitsText) ? Number(visitsText) : NaN) : null;
    if ((capText && capMicro === null) || Number.isNaN(capVisits)) return done(false, "caps_must_be_dollars_and_whole_numbers");
    if (capMicro === null && capVisits === null) return done(false, "a_money_cap_or_a_visit_cap_is_required");
    const id = await repo.addBudget(db, { scope, scopeId, period, capMicro, capVisits }, a0); await audit("adnet_budget", id || "dup", "add", !!id, id ? 200 : 409);
    return id ? done(true, "Budget added", { id }) : done(false, "that_scope_and_period_already_has_a_budget_retire_it_first", { status: 409 });
  }
  if (a === "budgets" && ID.test(b || "") && c === "retire") { const ok = await repo.retireBudget(db, b, a0); await audit("adnet_budget", b, "retire", ok, ok ? 200 : 404); return ok ? done(true, "Budget retired") : done(false, "not_found", { status: 404 }); }
  if (a === "reverse" && !b) {
    const visitId = clean(body.visit_id, 64), reason = clean(body.reason, REASON_MAX + 1);
    if (!ID.test(visitId) || reason.length < 5 || reason.length > REASON_MAX) return done(false, "visit_id_and_reason_required");
    const r = await reverseVisitEarning(db, visitId, { reason, actor: { type: "staff", id: admin.id }, requestId }); await audit("adnet_earning", visitId, "reverse", r.ok, r.ok ? 200 : 409);
    return r.ok ? done(true, "Earning reversed", { from: r.from }) : done(false, r.error, { status: 409 });
  }
  if (a === "release" && !b) { const r = await sweepMoney(db); await audit("adnet_finance", "sweep", "release", true, 200); return done(true, `${r.decided} earnings decided, ${r.released} released`, { result: r }); }
  return null;
}
