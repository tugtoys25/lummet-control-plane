// Partner Ads phase 5: payout rules that need no database. Pure functions; every error is a stable code the pages turn into a sentence.
import { formatMoney } from "./money.js";
import { FIELD_TYPES, validateFieldList, checkValue } from "./payout-fields.js";

export const PAYOUT_STATUSES = ["requested", "approved", "processing", "paid", "rejected", "failed", "cancelled"];
export const LIVE_STATUSES = ["requested", "approved", "processing"];
export const METHOD_KINDS = ["bank", "mobile_money", "wallet", "crypto", "other"];
export const MAX_PROFILES = 5;

/**
 * Who may move a payout where. `perm` is the staff permission (area platform) the action needs: approvers (adnet_payouts) never see the
 * payee's details, payers (adnet_payments) do. `partner` actions are done by the partner. `releases` frees the reserved earnings.
 */
export const TRANSITIONS = {
  approve: { from: ["requested"], to: "approved", perm: "adnet_payouts", needsPartnerApproved: true },
  reject: { from: ["requested", "approved"], to: "rejected", perm: "adnet_payouts", reason: true, releases: true },
  processing: { from: ["approved"], to: "processing", perm: "adnet_payments", needsPartnerApproved: true },
  paid: { from: ["processing"], to: "paid", perm: "adnet_payments", pays: true },
  fail: { from: ["approved", "processing"], to: "failed", perm: "adnet_payments", reason: true, releases: true },
  cancel: { from: ["requested"], to: "cancelled", partner: true, releases: true }
};

const CTRL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
export const cleanText = (v, max) => String(v ?? "").replace(CTRL, "").trim().slice(0, max + 1);

// ---------- method field lists. Staff write one line per field: key | Label | required (yes/no) | max length
// Optional extra columns (older four-column lines keep working): | type | help text | choices
//   type     text (default), textarea, email, phone, select, country, currency, iban, swift, aba, sort_code, ifsc, account_number,
//            crypto_address (write crypto_address:network_key to tie it to the select field with that key)
//   choices  for select: value=Label; value=Label   (or just Label; Label)
// Ready-made methods (payout-templates.js) are the easier way; this text form is for anything they do not cover.
const KEY = /^[a-z][a-z0-9_]{1,29}$/;
export function parseFieldSpec(text) {
  const out = []; const seen = new Set();
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = raw.trim(); if (!line) continue;
    const [key, label, req, max, typeCol, help, choices] = line.split("|").map((x) => x.trim());
    if (!KEY.test(key || "") || seen.has(key)) return { ok: false, error: "field_keys_must_be_lowercase_letters_digits_underscore_and_unique" };
    if (!label || label.length > 60) return { ok: false, error: "every_field_needs_a_label_of_60_characters_or_less" };
    const m = max === undefined || max === "" ? 120 : Number(max);
    if (!Number.isInteger(m) || m < 1 || m > 300) return { ok: false, error: "field_max_length_must_be_1_to_300" };
    if (req !== undefined && req !== "" && !["yes", "no"].includes(req.toLowerCase())) return { ok: false, error: "required_must_be_yes_or_no" };
    const field = { key, label, required: (req || "yes").toLowerCase() !== "no", max: m };
    if (typeCol) {
      const [type, network] = typeCol.toLowerCase().split(":");
      if (!FIELD_TYPES.includes(type)) return { ok: false, error: "unknown_field_type" };
      field.type = type; if (network) field.network_field = network;
      if (type === "select") field.options = String(choices || "").split(";").map((c) => c.trim()).filter(Boolean).map((c) => { const [v, ...l] = c.split("="); return l.length ? { value: v.trim(), label: l.join("=").trim() } : { value: c, label: c }; });
    }
    if (help) field.help = help;
    seen.add(key); out.push(field);
  }
  if (out.length < 1 || out.length > 16) return { ok: false, error: "a_method_needs_1_to_16_fields" };
  const checked = validateFieldList(out);
  return checked.ok ? { ok: true, fields: checked.fields.map((f, i) => (out[i].type ? f : { key: f.key, label: f.label, required: f.required, max: f.max })) } : { ok: false, error: checked.error };
}
export const fieldSpecText = (fields) => fields.map((f) => {
  const base = `${f.key} | ${f.label} | ${f.required ? "yes" : "no"} | ${f.max}`;
  if (!f.type || (f.type === "text" && !f.help)) return base;
  const type = f.type === "crypto_address" && f.network_field ? `crypto_address:${f.network_field}` : f.type;
  return `${base} | ${type} | ${f.help || ""}${f.options ? ` | ${f.options.map((o) => (o.value === o.label ? o.value : `${o.value}=${o.label}`)).join("; ")}` : ""}`;
}).join("\n");
export function readFields(json) { try { const f = JSON.parse(json); return Array.isArray(f) ? f : []; } catch (_) { return []; } }

/** The partner's answers for a method: every required field present, in the right shape, nothing longer than its limit, nothing extra. */
export function validateDetails(fields, input) {
  const errors = {}; const values = {};
  const raw = {}; for (const f of fields) raw[f.key] = String(input?.[`f_${f.key}`] ?? input?.[f.key] ?? "").replace(CTRL, "").trim();
  for (const f of fields) {
    const r = checkValue(f, raw[f.key], raw);
    if (r.error) errors[f.key] = r.error;
    else if (r.value) values[f.key] = r.value;
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, values };
}
/** The only part of payment details shown in lists: the last 4 characters, masked, of the answer with the most digits (the account or phone number). */
export function maskHint(fields, values) {
  const given = fields.filter((x) => values[x.key]);
  if (!given.length) return "";
  const digits = (x) => (String(values[x.key]).match(/\d/g) || []).length;
  const f = given.reduce((best, x) => (digits(x) > digits(best) ? x : best), given[0]);
  const v = String(values[f.key]).replace(/\s+/g, "");
  return v.length <= 4 ? "••••" : `••••${v.slice(-4)}`;
}

// ---------- references and dates
export function validateTxnRef(ref) {
  const t = String(ref ?? "").trim();
  return /^[A-Za-z0-9][A-Za-z0-9 ._:/#-]{1,98}[A-Za-z0-9]$/.test(t) ? { ok: true, value: t } : { ok: false, error: "transaction_reference_3_to_100_letters_digits_and_._:/#-" };
}
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const validDay = (s) => DAY.test(s) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
/** The day the money was sent: a real date, not after tomorrow (UTC, allowing time zones), and not before the request was made. */
export function validatePaidDate(day, requestedAt, now = new Date()) {
  if (!validDay(day)) return { ok: false, error: "paid_date_must_be_a_real_date_YYYY_MM_DD" };
  if (day > new Date(now.getTime() + 86400000).toISOString().slice(0, 10)) return { ok: false, error: "paid_date_is_in_the_future" };
  if (requestedAt && day < String(requestedAt).slice(0, 10)) return { ok: false, error: "paid_date_is_before_the_request" };
  return { ok: true, value: day };
}

// ---------- eligibility (what a partner sees as the reason they cannot request yet)
/** Returns [] when a payout can be requested, else stable reason codes in the order a partner should fix them. */
export function payoutBlockers({ settings, partner, balances, method, profile, hasLive, mfaEnabled, agreementOk, now = new Date() }) {
  const out = [];
  if (settings.payouts_enabled !== "on") out.push("payouts_not_open");
  if (!partner || partner.status !== "approved") out.push("account_not_approved");
  if (settings.require_agreement === "on" && !agreementOk) out.push("terms_not_accepted");
  if (hasLive) out.push("payout_already_open");
  if (settings.payout_require_mfa === "on" && !mfaEnabled) out.push("two_factor_required");
  if (!profile) out.push("no_payment_details");
  else if (profile.status !== "active" || !method || method.status !== "active") out.push("payment_details_not_usable");
  else if (String(profile.usable_after) > new Date(now.getTime()).toISOString().slice(0, 19).replace("T", " ")) out.push("payment_details_waiting");
  const min = Math.max(Number(settings.payout_min_micro) || 0, Number(method?.min_micro) || 0);
  if (!(balances.available >= Math.max(min, 1))) out.push("below_minimum");
  return out;
}
export const BLOCKER_TEXT = {
  payouts_not_open: "Payouts are not open yet.", account_not_approved: "Your account must be approved.", terms_not_accepted: "Accept the current terms first.",
  payout_already_open: "You already have a payout in progress.", two_factor_required: "Turn on two-factor sign-in first.", no_payment_details: "Add payment details first.",
  payment_details_not_usable: "Those payment details can no longer be used.", payment_details_waiting: "New payment details can be used after their waiting period.",
  below_minimum: "Your available balance is below the minimum payout."
};

export const minimumFor = (settings, method) => Math.max(Number(settings.payout_min_micro) || 0, Number(method?.min_micro) || 0);

/** A payout this large must be paid by someone other than the person who approved it. 0 = every payout. */
export const needsDualControl = (settings, amountMicro) => amountMicro >= (Number(settings.payout_dual_control_micro) || 0);

// ---------- CSV (spreadsheet formula injection: text that starts with = + - @ tab or CR gets a leading apostrophe; real numbers stay numbers)
export function csvCell(v) {
  if (v === null || v === undefined) return "";
  let s = typeof v === "number" ? String(v) : String(v);
  // A plain decimal such as "-0.01" (a reversal or debit) is a number, not a formula: it must stay a number. Everything else that starts with = + - @ tab CR is guarded.
  if (typeof v !== "number" && /^[=+\-@\t\r]/.test(s) && !/^[+-]?\d+(?:\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const csvRow = (cells) => `${cells.map(csvCell).join(",")}\r\n`;
/** Money for CSV: plain dollars with 6 decimals trimmed to at least 2, no symbol, so a spreadsheet reads a number. */
export function csvMoney(micro) { return formatMoney(micro).replace(/[$,]/g, ""); }

// ---------- months
/** "2026-11" -> { start: "2026-11-01 00:00:00", end: "2026-12-01 00:00:00" } (UTC), or null. */
export function monthRange(month) {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(month ?? ""));
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]);
  if (y < 2020 || y > 2100) return null;
  const f = (yy, mm) => `${String(yy).padStart(4, "0")}-${String(mm).padStart(2, "0")}-01 00:00:00`;
  return { start: f(y, mo), end: mo === 12 ? f(y + 1, 1) : f(y, mo + 1) };
}
export const currentMonth = (now = new Date()) => now.toISOString().slice(0, 7);
