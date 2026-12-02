// Partner Ads, phase 4: turning qualified visits into earnings, holding them, releasing them and reversing them.
//   qualified visit -> earning decision (once per visit) -> pending (held, budget reserved) -> available after the hold -> or reversed
// Everything that moves money is a guarded batch in worker/repositories/adnet-money.js. Nothing here pays anyone: payouts are Phase 5.
import * as repo from "../repositories/adnet-ads.js";
import * as base from "../repositories/adnet.js";
import { sweepReferrals } from "./referrals.js";
import * as money from "../repositories/adnet-money.js";
import { SETTING_DEFAULTS } from "./config.js";
import { periodKey } from "./money.js";
import { sqlTime } from "./time.js";

const KEY_SCOPE_ID = (b, ids) => (b.scope === "global" ? "all" : b.scope === "site" ? ids.siteId : b.scope === "partner" ? ids.partnerId : ids.campaignId);

/** Counter key for one budget in the period containing `at`. A '*' budget is counted separately for each site or partner. */
export const counterKey = (b, ids, at) => `${b.scope}:${KEY_SCOPE_ID(b, ids)}:${b.period}:${periodKey(b.period, at)}`;

/** Why a reservation failed: the first applicable cap that has no room left. */
async function limitReason(db, budgets, amount) {
  const counters = await money.getCounters(db, budgets.map((b) => b.key));
  for (const b of budgets) {
    const c = counters.get(b.key) || { spent: 0, visits: 0 };
    if ((b.capMicro != null && c.spent + amount > b.capMicro) || (b.capVisits != null && c.visits + 1 > b.capVisits)) return { reason: `limit_${b.scope}_${b.period}`, scope: b.scope, period: b.period, campaignWide: b.scope === "campaign" && b.period === "total" };
  }
  return { reason: "limit_reached" };
}

async function pauseForBudget(db, campaignId) {
  const c = await repo.getCampaign(db, campaignId);
  if (c && c.status === "active") await repo.changeCampaignStatus(db, { id: campaignId, partnerId: c.partner_id, from: "active", to: "paused", action: "campaign.budget_exhausted", reason: "The campaign budget is used up.", actor: { type: "system", id: "budget" }, notice: { title: "Your campaign was paused", body: "Its budget is used up." } });
}

/**
 * The earning decision for one qualified visit. Safe to call any number of times: the earning row's primary key means the first call decides
 * and every later call finds the decision and does nothing. Returns { state, amountMicro, reason }.
 */
export async function earnVisit(db, visitId, { now = new Date() } = {}) {
  const existing = await money.getEarning(db, visitId);
  if (existing) return { state: existing.state, amountMicro: Number(existing.amount_micro), reason: existing.reason, changed: false };
  const v = await repo.getVisit(db, visitId);
  if (!v || v.status !== "qualified") return { state: null, changed: false };
  const settings = await base.getSettings(db, SETTING_DEFAULTS);
  const none = async (reason) => { await money.recordNoEarning(db, { visitId, partnerId: v.partner_id, campaignId: v.campaign_id, siteId: v.site_id, rateRule: v.rate_rule, reason }); return { state: "none", amountMicro: 0, reason, changed: true }; };

  const partner = await base.getPartner(db, v.partner_id);
  if (!partner || partner.status !== "approved") return none("partner_not_approved");
  if (settings.require_agreement === "on") {
    const cur = await money.currentStandardVersion(db);
    if (!cur || !(await money.hasAccepted(db, v.partner_id, cur.id))) return none("agreement_not_accepted");
  }
  const amount = Number(v.rate_micro);
  if (!(amount > 0)) return none(v.rate_reason || "no_rate");

  // attribution between partners: the same network on the same site inside the window
  const win = Number(settings.attribution_window_hours);
  if (win > 0 && v.ip_hash) {
    const earlier = await money.earlierEarningsFromNetwork(db, v, sqlTime(now.getTime() - win * 3600000));
    if (earlier.length) {
      if (settings.attribution_model === "first" || earlier.some((e) => e.state === "approved")) return none("attributed_to_other_partner");
      for (const e of earlier) await money.reverseEarning(db, { ...e, from: "pending", visit_id: e.visit_id, partner_id: e.partner_id, campaign_id: e.campaign_id }, { reason: "superseded_by_later_click", actor: { type: "system", id: "attribution" } });
    }
  }

  const ids = { siteId: v.site_id, partnerId: v.partner_id, campaignId: v.campaign_id };
  const budgets = (await money.applicableBudgets(db, ids)).map((b) => ({ ...b, key: counterKey(b, ids, now), capMicro: b.cap_micro == null ? null : Number(b.cap_micro), capVisits: b.cap_visits == null ? null : Number(b.cap_visits) }));
  const holdUntil = sqlTime(now.getTime() + Number(settings.hold_hours) * 3600000);
  const reserved = await money.reserveEarning(db, { visitId, partnerId: v.partner_id, campaignId: v.campaign_id, siteId: v.site_id, amountMicro: amount, rateRule: v.rate_rule, holdUntil, budgets });
  if (reserved) return { state: "pending", amountMicro: amount, changed: true };
  const again = await money.getEarning(db, visitId); // another request decided first
  if (again) return { state: again.state, amountMicro: Number(again.amount_micro), reason: again.reason, changed: false };
  const why = await limitReason(db, budgets, amount);
  const r = await none(why.reason);
  if (why.campaignWide) await pauseForBudget(db, v.campaign_id);
  return r;
}

/** Staff or system: reverse an earning that is still pending or already available. Gives the budget back. */
export async function reverseVisitEarning(db, visitId, { reason, actor, requestId }) {
  const e = await money.getEarning(db, visitId);
  if (!e || !["pending", "approved"].includes(e.state) || Number(e.amount_micro) <= 0) return { ok: false, error: "nothing_to_reverse" };
  if (e.payout_id) return { ok: false, error: "in_a_payout_reject_the_payout_or_use_an_adjustment" };
  const ok = await money.reverseEarning(db, { ...e, from: e.state }, { reason, actor, requestId });
  return ok ? { ok: true, from: e.state } : { ok: false, error: "state_changed_meanwhile" };
}

/** A partner that is disabled loses what is still held; what was already released is left for finance to decide. */
export async function reversePartnerPending(db, partnerId, { actor, requestId, limit = 500 }) {
  let n = 0;
  for (const e of await money.listPartnerEarnings(db, partnerId, ["pending"])) {
    if (n >= limit) break;
    if (Number(e.amount_micro) > 0 && (await money.reverseEarning(db, { ...e, from: "pending" }, { reason: "partner_disabled", actor, requestId }))) n += 1;
  }
  return n;
}

/** The cron/staff pass for money: decide qualified visits that have no earning yet, then release holds that are due. */
export async function sweepMoney(db, { now = new Date(), limit = 200 } = {}) {
  const out = { decided: 0, released: 0 };
  for (const row of await money.listQualifiedWithoutEarning(db, limit)) { const r = await earnVisit(db, row.id, { now }); if (r.changed) out.decided += 1; }
  for (const e of await money.listDueHolds(db, sqlTime(now.getTime()), limit)) if (await money.releaseHold(db, e)) out.released += 1;
  // Referral commissions follow released earnings. A problem here (for example the migration is not applied yet) must never stop the money sweep above.
  try { await sweepReferrals(db, { now, limit }); } catch (err) { console.error(JSON.stringify({ level: "error", event: "referral_sweep_failed", message: String(err && err.message).slice(0, 200) })); }
  return out;
}
