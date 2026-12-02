// Partner Ads: partner referrals (two levels only). Rules, in one place:
//  - A partner is referred by at most one partner, chosen at sign-up from the link (nothing is typed), or set by staff.
//  - The referrer earns commission_bps of what the referred partner earns, once that earning is released (past the hold). It is paid by us on top; the referred partner's earnings are not touched.
//  - Only the direct referrer earns. Nobody earns on their own earnings, and the referrer's own referrer earns nothing from this.
//  - The rate is frozen on each commission. A reversed earning takes its commission back.
import { SETTING_DEFAULTS, DEFAULT_REFERRAL_NOTE } from "./config.js";
import * as base from "../repositories/adnet.js";
import * as repo from "../repositories/adnet-referrals.js";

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
    note: s.referral_note === undefined || s.referral_note === null ? DEFAULT_REFERRAL_NOTE : String(s.referral_note)
  };
}
export const rateFor = (referrer, program) => (referrer && referrer.referral_rate_bps !== null && referrer.referral_rate_bps !== undefined ? Number(referrer.referral_rate_bps) : program.rateBps);
export const commissionFor = (baseMicro, rateBps) => Math.floor((Number(baseMicro) * Number(rateBps)) / 10000);
export const percentText = (bps) => `${Number((Number(bps) / 100).toFixed(2))}%`;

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
 */
export async function sweepReferrals(db, { now = new Date(), limit = 200 } = {}) {
  const out = { credited: 0, skipped: 0, clawed: 0, review: 0 };
  const program = programFrom(await base.getSettings(db, SETTING_DEFAULTS));
  if (!program.enabled) return out;
  const referrers = new Map();
  for (const e of await repo.listUndecided(db, limit)) {
    if (!referrers.has(e.referrer_id)) referrers.set(e.referrer_id, await repo.referrerState(db, e.referrer_id));
    const ref = referrers.get(e.referrer_id);
    const rateBps = rateFor(ref, program);
    const c = { visitId: e.visit_id, referrerId: e.referrer_id, referredId: e.referred_id, baseMicro: Number(e.amount_micro), rateBps };
    const skip = async (reason) => { await repo.recordSkipped(db, { ...c, reason }); out.skipped += 1; };
    if (!ref || ref.status !== "approved") { await skip("referrer_not_approved"); continue; }
    if (ref.referral_blocked) { await skip("referrer_blocked"); continue; }
    if (program.durationDays > 0) {
      const since = Date.parse(`${String(e.referred_at || "").replace(" ", "T")}Z`);
      const at = Date.parse(`${String(e.released_at || "").replace(" ", "T")}Z`);
      if (Number.isFinite(since) && Number.isFinite(at) && at > since + program.durationDays * 86400000) { await skip("outside_duration"); continue; }
    }
    let amount = commissionFor(c.baseMicro, rateBps);
    if (program.capMicro > 0) {
      const left = program.capMicro - (await repo.creditedFor(db, e.referred_id));
      if (left <= 0) { await skip("cap_reached"); continue; }
      amount = Math.min(amount, left);
    }
    if (!(amount > 0)) { await skip("too_small"); continue; }
    if (await repo.credit(db, { ...c, amountMicro: amount })) out.credited += 1;
  }
  for (const k of await repo.listToClaw(db, limit)) {
    const earning = await repo.refEarning(db, k.visit_id);
    if (earning && earning.state === "approved" && !earning.payout_id) { if (await repo.clawBack(db, k)) out.clawed += 1; }
    else { await repo.markClawReview(db, k.visit_id); out.review += 1; }
  }
  return out;
}
