// Partner Ads: the live facts the Help center quotes, taken from the program's current settings and the partner's own payout state.
// Pure: settings in, plain text out. Only money, timing and payout rules are shared; detection rules (verify_*, risk_*) never are.
import { formatMoney } from "./money.js";
import { holdText } from "./partner-guidance.js";
import { BLOCKER_TEXT } from "./payouts.js";

const num = (v) => Math.max(0, Number(v) || 0);
const waitText = (hours) => (num(hours) === 0 ? "no waiting period" : holdText(hours));

/** Settings (as read by getSettings) to short phrases for Help. Missing settings fall back to safe wording. */
export function helpFacts(settings = {}, { appealDays = 30 } = {}) {
  const min = num(settings.payout_min_micro);
  return {
    hold: holdText(settings.hold_hours), holdHours: num(settings.hold_hours),
    minimum: min > 0 ? formatMoney(min) : null,
    detailsWait: waitText(settings.payout_details_delay_hours),
    payoutsOpen: settings.payouts_enabled === "on",
    twoFactor: settings.payout_require_mfa !== "off",
    terms: settings.require_agreement === "on",
    appealDays: num(appealDays) || 30
  };
}

// Where to fix each thing that blocks a payout request.
const FIX = {
  two_factor_required: ["/partner-ads/security", "Set up two-factor"], terms_not_accepted: ["/partner-ads/terms", "Read and accept the terms"],
  no_payment_details: ["/partner-ads/payments?tab=methods#add-details", "Add payment details"], payment_details_not_usable: ["/partner-ads/payments?tab=methods", "Choose payment details"],
  payment_details_waiting: ["/partner-ads/payments?tab=methods", "See your payment details"], below_minimum: ["/partner-ads/earnings", "See your earnings"],
  payout_already_open: ["/partner-ads/payments?tab=history", "See your payout"], account_not_approved: ["/partner-ads/account?tab=application", "See your application"]
};
/** Blocker codes from the payout overview to [{ code, text, href?, cta? }], in the order given. */
export const blockerList = (codes = []) => codes.filter((c) => BLOCKER_TEXT[c]).map((code) => ({ code, text: BLOCKER_TEXT[code], href: FIX[code]?.[0] || "", cta: FIX[code]?.[1] || "" }));
