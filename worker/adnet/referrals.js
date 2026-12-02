// Partner Ads: partner referrals (two levels only). Rules, in one place:
//  - A partner is referred by at most one partner, chosen at sign-up from the link (nothing is typed), or set by staff.
//  - The referrer earns commission_bps of what the referred partner earns, once that earning is released (past the hold). It is paid by us on top; the referred partner's earnings are not touched.
//  - Only the direct referrer earns. Nobody earns on their own earnings, and the referrer's own referrer earns nothing from this.
//  - The rate is frozen on each commission. A reversed earning takes its commission back.
//  - Rate order: a rate staff set for one referrer, else the volume tier the referrer has reached (the referrer's own tiers if staff set them, else the program tiers), else the program rate.
//  - Minimum earnings: a referred partner earns nothing for their referrer until their released earnings reach referral_min_referred_micro (then earlier earnings count too).
//  - Monthly budget: when a UTC month's commission reaches referral_monthly_budget_micro, later commissions wait (they stay undecided) and are paid next month, oldest first.
import { SETTING_DEFAULTS, DEFAULT_REFERRAL_NOTE } from "./config.js";
import * as base from "../repositories/adnet.js";
import * as repo from "../repositories/adnet-referrals.js";
import { tiersFrom, tierRate } from "./referral-tiers.js";

// No 0/O/1/I/L: a code read aloud or copied by hand is not confused.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const CODE_LENGTH = 8;
export const CODE_RE = /^[A-HJKMNP-Z2-9]{8}$/;
export const REFERRAL_COOKIE = "pa_ref";

export function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("");
}
export const normalizeCode = (v) => { const c = String(v ?? "").trim().toUpperCase(); return CODE_RE.test(c) ? c : ""; };

/** The staff settings in the shape the pages and the sweep use. */
export function programFrom(s = SETTING_DEFAULTS) {
  return {
    enabled: s.referral_enabled === "on",
    rateBps: Number(s.referral_rate_bps) || 0,
    durationDays: Number(s.referral_duration_days) || 0,
    capMicro: Number(s.referral_cap_per_referred_micro) || 0,
    showRate: s.referral_show_rate !== "off",
    showNote: s.referral_show_note !== "off",
    note: s.referral_note === undefined || s.referral_note === null ? DEFAULT_REFERRAL_NOTE : String(s.referral_note),
    minReferredMicro: Number(s.referral_min_referred_micro) || 0,
    tiers: tiersFrom(s.referral_tiers),
    budgetMicro: Number(s.referral_monthly_budget_micro) || 0,
    notify: s.referral_notify !== "off",
    trackClicks: s.referral_track_clicks !== "off"
  };
}
/** The tiers that apply to this referrer: the ones staff typed for them, else the program tiers. A stored value that no longer parses counts as none. */
export const tiersFor = (referrer, program) => {
  const own = referrer && referrer.referral_tiers ? tiersFrom(referrer.referral_tiers) : [];
  return own.length ? own : (program.tiers || []);
};
/** Staff rate for this referrer, else the tier their `active` partners reach, else the program rate. */
export const rateFor = (referrer, program, active = 0) => {
  if (referrer && referrer.referral_rate_bps !== null && referrer.referral_rate_bps !== undefined) return Number(referrer.referral_rate_bps);
  const tiers = tiersFor(referrer, program);
  const tier = tiers.length ? tierRate(tiers, active) : null;
  return tier === null ? program.rateBps : tier;
};
export const commissionFor = (baseMicro, rateBps) => Math.floor((Number(baseMicro) * Number(rateBps)) / 10000);
export const percentText = (bps) => `${Number((Number(bps) / 100).toFixed(2))}%`;
export const monthStart = (now) => `${new Date(now).toISOString().slice(0, 7)}-01 00:00:00`;

/** A draft clause for the partner terms. Staff paste it into a new version of the standard agreement (Agreements page) and publish it; this system never edits published terms. */
export const REFERRAL_CLAUSE = `Referral commission. If a partner you refer through your personal referral link is approved, we may pay you a commission on that partner's released earnings, at the rate, for the period and up to the limits we publish on your Referrals page. The commission is paid by us on top of their earnings and is never taken from them. It applies to partners you refer directly only, never to your own earnings, and not to accounts that sign up from your own network or that we reasonably believe were created to earn a commission. If a referred partner's earning is reversed, the commission on it is reversed too. We may change the commission rate for future earnings, hold commission while we review a sign-up, and pause or end referral commission for abuse. Referral commission is paid and withdrawn in the same way as your other earnings.`;
/** Does this agreement text talk about referrals at all? A plain check, so staff are warned before the program is switched on. */
export const mentionsReferrals = (body) => /referral/i.test(String(body ?? ""));

/** The partner's code, created on first use. */
export async function ensureCode(db, partnerId) {
  const p = await repo.profile(db, partnerId);
  if (!p) return null;
  if (p.referral_code) return p.referral_code;
  for (let i = 0; i < 6; i += 1) {
    const code = newCode();
    if (await repo.setCode(db, partnerId, code)) return code;
    const again = await repo.profile(db, partnerId);
    if (again && again.referral_code) return again.referral_code;
  }
  return null;
}

/**
 * At sign-up: remember the network, and link the referrer when the program is on and the code belongs to an approved, unblocked partner.
 * A code that does not work is ignored silently (the form must not reveal which codes exist). Same network as the referrer: linked, but held for staff.
 */
export async function attachReferral(db, { partnerId, code, ipHash }) {
  const settings = await base.getSettings(db, SETTING_DEFAULTS);
  const program = programFrom(settings);
  let referrerId = null; let review = false;
  const c = normalizeCode(code);
  if (program.enabled && c) {
    const ref = await repo.byCode(db, c);
    if (ref && ref.id !== partnerId && ref.status === "approved" && !ref.referral_blocked) {
      referrerId = ref.id;
      review = !!(ipHash && ref.signup_ip_hash && ref.signup_ip_hash === ipHash);
    }
  }
  await repo.recordSignup(db, { partnerId, ipHash, referrerId, review });
  return { referrerId, review };
}

/**
 * Decides commissions for released earnings of referred partners, and takes back commissions whose earning was reversed.
 * Safe to run any number of times, together or apart: every decision is written once per earning. Does nothing while the program is off.
 * The monthly budget is enforced inside the credit statement, so concurrent sweeps cannot overshoot it.
 */
export async function sweepReferrals(db, { now = new Date(), limit = 200 } = {}) {
  const out = { credited: 0, skipped: 0, clawed: 0, review: 0 };
  const program = programFrom(await base.getSettings(db, SETTING_DEFAULTS));
  if (!program.enabled) return out;
  // The month's budget is read once to plan the run; a commission that would pass it waits for next month. The credit itself re-checks the budget in SQL.
  const since = monthStart(now);
  let left = Infinity; let spent = 0;
  if (program.budgetMicro > 0) { spent = await repo.creditedSince(db, since); left = program.budgetMicro - spent; }
  const referrers = new Map();
  const stateOf = async (id) => {
    if (!referrers.has(id)) { const ref = await repo.referrerState(db, id); referrers.set(id, { ref, active: ref && tiersFor(ref, program).length ? await repo.activeReferred(db, id) : 0 }); }
    return referrers.get(id);
  };
  if (left <= 0) out.deferred = await repo.countUndecided(db, program.minReferredMicro);
  else for (const e of await repo.listUndecided(db, limit, program.minReferredMicro)) {
    const { ref, active } = await stateOf(e.referrer_id);
    const rateBps = rateFor(ref, program, active);
    const c = { visitId: e.visit_id, referrerId: e.referrer_id, referredId: e.referred_id, baseMicro: Number(e.amount_micro), rateBps };
    const skip = async (reason) => { await repo.recordSkipped(db, { ...c, reason }); out.skipped += 1; };
    if (!ref || ref.status !== "approved") { await skip("referrer_not_approved"); continue; }
    if (ref.referral_blocked) { await skip("referrer_blocked"); continue; }
    if (program.durationDays > 0) {
      const sinceJoin = Date.parse(`${String(e.referred_at || "").replace(" ", "T")}Z`);
      const at = Date.parse(`${String(e.released_at || "").replace(" ", "T")}Z`);
      if (Number.isFinite(sinceJoin) && Number.isFinite(at) && at > sinceJoin + program.durationDays * 86400000) { await skip("outside_duration"); continue; }
    }
    let amount = commissionFor(c.baseMicro, rateBps);
    if (program.capMicro > 0) {
      const room = program.capMicro - (await repo.creditedFor(db, e.referred_id));
      if (room <= 0) { await skip("cap_reached"); continue; }
      amount = Math.min(amount, room);
    }
    if (!(amount > 0)) { await skip("too_small"); continue; }
    let reason = null;
    if (program.budgetMicro > 0) {
      // Nothing paid yet this month: a commission larger than the whole budget is cut to it (and says so in its reason). Otherwise one that does not fit waits, and so does everything behind it (oldest first).
      if (amount > left) { if (spent > 0) { out.deferred = (out.deferred || 0) + 1; break; } amount = left; reason = "cut_to_budget"; }
    }
    // The database re-checks the budget as it writes, so a second sweep running at the same moment cannot push the month past it.
    const result = await repo.credit(db, { ...c, amountMicro: amount, reason }, { budgetMicro: program.budgetMicro, since });
    if (result === "credited") { out.credited += 1; spent += amount; left -= amount; }
    else if (result === "budget") { out.deferred = (out.deferred || 0) + 1; break; }
  }
  for (const k of await repo.listToClaw(db, limit)) {
    const earning = await repo.refEarning(db, k.visit_id);
    if (earning && earning.state === "approved" && !earning.payout_id) { if (await repo.clawBack(db, k)) out.clawed += 1; }
    else { await repo.markClawReview(db, k.visit_id); out.review += 1; }
  }
  await repo.pruneVisits(db).catch(() => {});
  return out;
}
