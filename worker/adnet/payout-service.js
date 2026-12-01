// Partner Ads phase 5: the payout workflow. Partner side: two-factor sign-in, payment profiles, payout requests. Staff side: the
// state machine (approve, reject, start processing, mark paid, fail), viewing payment details, adjustments, statements and CSV.
// All SQL is in worker/repositories/adnet-payouts.js. Nothing here sends money: staff pay outside the platform and record the reference.
import { encryptSecret, decryptSecret, aadFor } from "../crypto.js";
import { adsKeyEnv } from "./key.js";
import { generateBase32Secret, verifyTotpCode, buildOtpAuthUrl } from "../totp.js";
import { verifyPasswordHash } from "../password-hash.js";
import { constantTimeEqual } from "../auth.js";
import * as base from "../repositories/adnet.js";
import * as money from "../repositories/adnet-money.js";
import * as repo from "../repositories/adnet-payouts.js";
import { SETTING_DEFAULTS } from "./config.js";
import { parseMoney, formatMoney } from "./money.js";
import { sqlTime } from "./time.js";
import { TRANSITIONS, MAX_PROFILES, cleanText, readFields, validateDetails, maskHint, validateTxnRef, validatePaidDate, payoutBlockers, minimumFor, needsDualControl, csvRow, csvMoney, monthRange } from "./payouts.js";

const AAD = { details: (id) => aadFor("adnet_payment_profiles", id, "details"), payee: (id) => aadFor("adnet_payout_requests", id, "payee"), mfa: (id) => aadFor("adnet_partner_mfa", id, "secret") };
export const loadSettings = (db) => base.getSettings(db, SETTING_DEFAULTS);
export const MAX_ADJUSTMENT_MICRO = 100000 * 1000000;

// ================= partner two-factor
const CODE = /^\d{6}$/;
async function checkCode(env, db, partnerId, code, now) {
  const clean = String(code ?? "").replace(/\s+/g, "");
  if (!CODE.test(clean)) return false;
  const row = await repo.getMfa(db, partnerId);
  if (!row || row.pending) return false;
  let secret; try { secret = await decryptSecret(adsKeyEnv(env), row.secret_enc, row.secret_iv, AAD.mfa(partnerId)); } catch (_) { return false; }
  if (!(await verifyTotpCode(secret, clean, now.getTime()))) return false;
  return repo.recordMfaUse(db, partnerId, clean, sqlTime(now.getTime()), sqlTime(now.getTime() - 90000)); // one use per code
}

/** Starts enrolment: returns the secret and the otpauth:// address for the authenticator app. Not active until confirmed with a code. */
export async function startMfa(env, db, partner, { requestId }) {
  const secret = generateBase32Secret();
  const sealed = await encryptSecret(adsKeyEnv(env), secret, AAD.mfa(partner.id));
  const ok = await repo.startMfa(db, partner.id, { enc: sealed.encryptedSecret, iv: sealed.secretIv }, { requestId });
  return ok ? { ok: true, secret, url: buildOtpAuthUrl({ secret, accountLabel: partner.email, issuer: "Lummet Partner Ads" }) } : { ok: false, error: "already_enabled" };
}
export async function confirmMfa(env, db, partner, code, { requestId, now = new Date() }) {
  if ((await base.throttleHit(db, `pay-confirm:${partner.id}`, 900, Math.floor(now.getTime() / 1000))) > 10) return { ok: false, error: "too_many_attempts" };
  const row = await repo.getMfa(db, partner.id);
  if (!row || !row.pending) return { ok: false, error: "nothing_to_confirm" };
  let secret; try { secret = await decryptSecret(adsKeyEnv(env), row.secret_enc, row.secret_iv, AAD.mfa(partner.id)); } catch (_) { return { ok: false, error: "nothing_to_confirm" }; }
  if (!CODE.test(String(code ?? "").replace(/\s+/g, "")) || !(await verifyTotpCode(secret, String(code).replace(/\s+/g, ""), now.getTime()))) return { ok: false, error: "wrong_code" };
  return (await repo.enableMfa(db, partner.id, { requestId })) ? { ok: true } : { ok: false, error: "nothing_to_confirm" };
}
export async function disableMfa(env, db, partner, { password, code }, { requestId, now = new Date() }) {
  if ((await base.throttleHit(db, `pay-confirm:${partner.id}`, 900, Math.floor(now.getTime() / 1000))) > 10) return { ok: false, error: "too_many_attempts" };
  if (!(await verifyPasswordHash(String(password ?? "").slice(0, 200), partner.password_hash, constantTimeEqual))) return { ok: false, error: "wrong_password" };
  if (!(await checkCode(env, db, partner.id, code, now))) return { ok: false, error: "wrong_code" };
  return (await repo.removeMfa(db, partner.id, { actor: { type: "partner", id: partner.id }, reason: "turned off by the partner", requestId })) ? { ok: true } : { ok: false, error: "not_enabled" };
}
/** Staff reset for a partner who lost their authenticator. The audit row names the staff member and the reason; payment details stay as they are. */
export async function staffResetMfa(db, partnerId, admin, reason, { requestId }) {
  const r = cleanText(reason, 500);
  if (r.length < 5 || r.length > 500) return { ok: false, error: "reason_required" };
  return (await repo.removeMfa(db, partnerId, { actor: { type: "staff", id: admin.id }, reason: r, requestId })) ? { ok: true } : { ok: false, error: "not_enabled" };
}

/**
 * Re-confirms the partner before a sensitive step. With two-factor on (or required) the current code is needed; otherwise the password.
 * Counted against one throttle bucket so neither can be guessed.
 */
async function confirmSensitive(env, db, partner, input, settings, now) {
  if ((await base.throttleHit(db, `pay-confirm:${partner.id}`, 900, Math.floor(now.getTime() / 1000))) > 10) return { ok: false, error: "too_many_attempts" };
  const mfa = await repo.getMfa(db, partner.id); const enabled = !!mfa && !mfa.pending;
  if (settings.payout_require_mfa === "on" && !enabled) return { ok: false, error: "two_factor_required" };
  if (enabled) return (await checkCode(env, db, partner.id, input.code, now)) ? { ok: true } : { ok: false, error: "wrong_code" };
  return (await verifyPasswordHash(String(input.password ?? "").slice(0, 200), partner.password_hash, constantTimeEqual)) ? { ok: true } : { ok: false, error: "wrong_password" };
}

// ================= partner: payment profiles
export async function addProfile(env, db, partner, input, { requestId, now = new Date() }) {
  const settings = await loadSettings(db);
  if (settings.payouts_enabled !== "on") return { ok: false, error: "payouts_not_open" };
  if (partner.status !== "approved") return { ok: false, error: "account_not_approved" };
  const method = await repo.getMethod(db, String(input.method_id ?? ""));
  if (!method || method.status !== "active") return { ok: false, error: "unknown_method" };
  // An uninstalled method is not offered to new partners; a partner who already uses it may still replace or add details for it.
  if (!method.accepting_new && !(await repo.hasActiveProfileOnMethod(db, partner.id, method.id))) return { ok: false, error: "unknown_method" };
  if ((await repo.countActiveProfiles(db, partner.id)) >= MAX_PROFILES) return { ok: false, error: "too_many_payment_details" };
  const fields = readFields(method.fields);
  const checked = validateDetails(fields, input);
  if (!checked.ok) return { ok: false, error: "check_the_details", errors: checked.errors };
  const label = cleanText(input.label, 60) || method.name;
  if (label.length > 60) return { ok: false, error: "label_too_long" };
  const sure = await confirmSensitive(env, db, partner, input, settings, now);
  if (!sure.ok) return sure;
  const id = crypto.randomUUID();
  const sealed = await encryptSecret(adsKeyEnv(env), JSON.stringify(checked.values), AAD.details(id));
  const usableAfter = sqlTime(now.getTime() + Number(settings.payout_details_delay_hours) * 3600000);
  await repo.createProfile(db, { id, partnerId: partner.id, methodId: method.id, label, hint: maskHint(fields, checked.values), enc: sealed.encryptedSecret, iv: sealed.secretIv, usableAfter }, { requestId });
  return { ok: true, id, usableAfter };
}
export async function retireProfile(env, db, partner, id, input, { requestId, now = new Date() }) {
  const settings = await loadSettings(db);
  const sure = await confirmSensitive(env, db, partner, input, settings, now);
  if (!sure.ok) return sure;
  return (await repo.retireProfile(db, id, partner.id, { requestId })) ? { ok: true } : { ok: false, error: "not_found" };
}

// ================= partner: what they can do now
export async function payoutOverview(db, partner, { now = new Date() } = {}) {
  const settings = await loadSettings(db);
  const [balances, payable, profiles, methods, payouts, live, mfa] = await Promise.all([money.balances(db, partner.id), repo.payableNow(db, partner.id), repo.listProfiles(db, partner.id), repo.listMethods(db), repo.listPartnerPayouts(db, partner.id), repo.livePayoutOf(db, partner.id), repo.getMfa(db, partner.id)]);
  const active = profiles.filter((p) => p.status === "active" && p.method_status === "active");
  const std = settings.require_agreement === "on" ? await money.currentStandardVersion(db) : null;
  const agreementOk = settings.require_agreement !== "on" || (!!std && (await money.hasAccepted(db, partner.id, std.id)));
  const mfaEnabled = !!mfa && !mfa.pending;
  // Blockers are worked out against the best profile (usable now, else the one that becomes usable soonest), so the page says what is left to do.
  const pick = [...active].sort((a, b) => String(a.usable_after).localeCompare(String(b.usable_after)))[0] || null;
  // Blockers look at every method (an uninstalled one still works for the partners who use it); the picker shows what this partner may choose.
  const method = pick ? methods.find((m) => m.id === pick.method_id) || null : null;
  const inUse = new Set(profiles.filter((p) => p.status === "active").map((p) => p.method_id));
  const offered = methods.filter((m) => m.status === "active" && (m.accepting_new || inUse.has(m.id)));
  const blockers = payoutBlockers({ settings, partner, balances, method, profile: pick, hasLive: !!live, mfaEnabled, agreementOk, now });
  return { settings, balances, payable, profiles, methods: offered, payouts, live, mfaEnabled, mfaPending: !!mfa && !!mfa.pending, blockers, minMicro: minimumFor(settings, method), now: sqlTime(now.getTime()) };
}

export async function requestPayout(env, db, partner, input, { requestId, now = new Date() }) {
  const o = await payoutOverview(db, partner, { now });
  const profile = await repo.getProfile(db, String(input.profile_id ?? ""), partner.id);
  if (!profile) return { ok: false, error: "no_payment_details" };
  const method = await repo.getMethod(db, profile.method_id);
  const std = o.settings.require_agreement === "on" ? await money.currentStandardVersion(db) : null;
  const blockers = payoutBlockers({ settings: o.settings, partner, balances: o.balances, method, profile, hasLive: !!o.live, mfaEnabled: o.mfaEnabled, agreementOk: o.settings.require_agreement !== "on" || (!!std && (await money.hasAccepted(db, partner.id, std.id))), now });
  if (blockers.length) return { ok: false, error: blockers[0], blockers };
  const sure = await confirmSensitive(env, db, partner, input, o.settings, now);
  if (!sure.ok) return sure;
  let details; try { details = await decryptSecret(adsKeyEnv(env), profile.details_enc, profile.details_iv, AAD.details(profile.id)); } catch (_) { return { ok: false, error: "payment_details_unreadable" }; }
  const id = crypto.randomUUID();
  const sealed = await encryptSecret(adsKeyEnv(env), details, AAD.payee(id));
  const r = await repo.createPayout(db, { id, partnerId: partner.id, methodId: method.id, profileId: profile.id, methodName: method.name, payeeEnc: sealed.encryptedSecret, payeeIv: sealed.secretIv, payeeHint: profile.hint, capMicro: Math.max(0, o.balances.available), maxItems: Number(o.settings.payout_max_items), minMicro: Math.max(minimumFor(o.settings, method), 1), nowStr: sqlTime(now.getTime()) }, { requestId });
  return r.ok ? { ok: true, id } : r;
}
export async function cancelPayout(db, partner, id, { requestId }) {
  const p = await repo.getPartnerPayout(db, id, partner.id);
  if (!p) return { ok: false, error: "not_found" };
  const r = await repo.transitionPayout(db, id, { name: "cancel", t: TRANSITIONS.cancel, actor: { type: "partner", id: partner.id }, requestId, reason: "cancelled by the partner", notice: { title: "Payout cancelled", body: "Your payout request was cancelled and the money is back in your available balance." } });
  return r.ok ? { ok: true } : { ok: false, error: "only_a_new_request_can_be_cancelled" };
}

// ================= staff: the state machine
const NOTICE = {
  approve: () => ({ title: "Payout approved", body: "Your payout was approved and will be paid soon." }),
  reject: (reason) => ({ title: "Payout rejected", body: `Your payout was not approved: ${reason}. The money is back in your available balance.` }),
  processing: () => null,
  paid: (ref) => ({ title: "Payout paid", body: `Your payout was sent. Reference: ${ref}.` }),
  fail: (reason) => ({ title: "Payout could not be completed", body: `${reason}. The money is back in your available balance; check your payment details and request again.` })
};
/** Runs one action on a payout. The caller has already checked the staff permission for t.perm (approvers and payers are different permissions). */
export async function staffMovePayout(db, admin, id, name, input, { requestId, now = new Date() }) {
  const t = Object.prototype.hasOwnProperty.call(TRANSITIONS, name) && !TRANSITIONS[name].partner ? TRANSITIONS[name] : null;
  if (!t) return { ok: false, error: "unknown_action", status: 404 };
  const payout = await repo.getPayout(db, id);
  if (!payout) return { ok: false, error: "not_found", status: 404 };
  if (!t.from.includes(payout.status)) return { ok: false, error: "the_payout_is_no_longer_in_that_state", status: 409 };
  const settings = await loadSettings(db);
  const a = { name, t, actor: { type: "staff", id: admin.id }, requestId };
  if (t.needsPartnerApproved && payout.partner_status !== "approved") return { ok: false, error: "the_partner_account_is_not_approved", status: 409 };
  if (t.reason) { const reason = cleanText(input.reason, 500); if (reason.length < 5 || reason.length > 500) return { ok: false, error: "reason_required_5_to_500_characters", status: 422 }; a.reason = reason; }
  if (t.pays) {
    const ref = validateTxnRef(input.txn_ref); if (!ref.ok) return { ...ref, status: 422 };
    const day = validatePaidDate(cleanText(input.paid_date, 10) || now.toISOString().slice(0, 10), payout.requested_at, now); if (!day.ok) return { ...day, status: 422 };
    a.ref = ref.value; a.paidDate = day.value; a.dualMicro = Number(settings.payout_dual_control_micro) || 0;
    if (needsDualControl(settings, Number(payout.amount_micro)) && payout.approved_by === String(admin.id)) return { ok: false, error: "a_payout_this_large_must_be_marked_paid_by_someone_other_than_its_approver", status: 403 };
  }
  a.notice = NOTICE[name]?.(a.reason || a.ref) || null;
  const r = await repo.transitionPayout(db, id, a);
  if (!r.ok) return { ok: false, error: r.error || "the_payout_changed_while_you_were_working_reload", status: 409 };
  return { ok: true, to: t.to };
}

/** Shows a payout's payment details to a payer. Every view is written to the permanent history. */
export async function revealPayee(env, db, admin, id, { requestId }) {
  const payout = await repo.getPayout(db, id);
  if (!payout) return { ok: false, error: "not_found" };
  const method = await repo.getMethod(db, payout.method_id);
  let values; try { values = JSON.parse(await decryptSecret(adsKeyEnv(env), payout.payee_enc, payout.payee_iv, AAD.payee(id))); } catch (_) { return { ok: false, error: "payment_details_unreadable" }; }
  await repo.logEvent(db, { actorType: "staff", actorId: admin.id, action: "payout.details_viewed", entityType: "payout", entityId: id, requestId });
  return { ok: true, fields: readFields(method?.fields).map((f) => ({ label: f.label, value: values[f.key] ?? "" })), method };
}

// ================= staff: adjustments
export async function adjust(db, admin, input, { requestId }) {
  const partnerId = String(input.partner_id ?? "").trim();
  const partner = /^[A-Za-z0-9-]{8,64}$/.test(partnerId) ? await base.getPartner(db, partnerId) : null;
  if (!partner) return { ok: false, error: "unknown_partner" };
  const amount = parseMoney(input.amount);
  if (amount === null || amount === 0) return { ok: false, error: "amount_must_be_dollars_above_zero" };
  if (amount > MAX_ADJUSTMENT_MICRO) return { ok: false, error: "adjustment_too_large" };
  const direction = input.direction === "credit" ? 1 : input.direction === "debit" ? -1 : 0;
  if (!direction) return { ok: false, error: "choose_credit_or_debit" };
  const reason = cleanText(input.reason, 500); if (reason.length < 5 || reason.length > 500) return { ok: false, error: "reason_required_5_to_500_characters" };
  const id = await repo.addAdjustment(db, { partnerId, amountMicro: direction * amount, reason, actorId: admin.id, requestId });
  return { ok: true, id };
}

// ================= statements and exports
export async function partnerStatement(db, partnerId, month) {
  const range = monthRange(month); if (!range) return null;
  return { month, ...(await repo.statement(db, partnerId, range)) };
}
export function statementCsv(partner, st) {
  let out = csvRow(["Statement", st.month]) + csvRow(["Partner", partner.display_name]) + csvRow(["Currency", "USD"]) + csvRow([]);
  out += csvRow(["Line", "Amount"]);
  for (const [k, v] of [["Opening balance owed", st.opening], ["Earned", st.earned], ["Reversals", st.reversals], ["Adjustments", st.adjustments], ["Paid out", -st.paid], ["Closing balance owed", st.closing]]) out += csvRow([k, csvMoney(v)]);
  out += csvRow([]) + csvRow(["Payout", "Status", "Amount", "Method", "Requested (UTC)", "Paid date", "Reference"]);
  for (const p of st.payouts) out += csvRow([p.id, p.status, csvMoney(p.amount_micro), p.method_name, p.requested_at, p.paid_date || "", p.txn_ref || ""]);
  return out;
}
export const payoutsCsv = (list) => csvRow(["Payout", "Partner", "Email", "Status", "Amount", "Earnings", "Method", "Requested (UTC)", "Approved by", "Paid by", "Paid (UTC)", "Reference"])
  + list.map((r) => csvRow([r.id, r.display_name, r.email, r.status, csvMoney(r.amount_micro), r.item_count, r.method_name, r.requested_at, r.approved_by, r.paid_by, r.paid_at, r.txn_ref])).join("");
export const ledgerCsv = (list) => csvRow(["#", "When (UTC)", "Partner", "Bucket", "Amount", "Kind", "Visit", "Campaign", "Reference", "Reason"])
  + list.map((r) => csvRow([r.id, r.at, r.display_name || r.partner_id, r.bucket, csvMoney(r.amount_micro), r.kind, r.visit_id, r.campaign_id, r.ref, r.reason])).join("");
export { formatMoney };
