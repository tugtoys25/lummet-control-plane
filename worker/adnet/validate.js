// Partner application checks. Pure functions: no database, no environment. Every error is a stable code the pages turn into a sentence.
import { CONTACT_CHANNELS, normalizeContact, normalizePhone } from "./contact.js";

export const CHANNEL_KINDS = ["website", "youtube", "instagram", "tiktok", "x", "facebook", "telegram", "newsletter", "other"];
export const MAX_CHANNELS = 5;
export const PASSWORD_MIN = 10;

const EMAIL = /^[^\s@<>"',;:()[\]\\]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max + 1);

export function normalizeEmail(v) { const e = String(v ?? "").trim().toLowerCase(); return e.length <= 254 && EMAIL.test(e) ? e : null; }

/** https only, no credentials, no spaces, 300 characters at most. Returns the normalised address or null. */
export function normalizeChannelUrl(v) {
  const raw = String(v ?? "").trim();
  if (!raw || raw.length > 300 || /\s/.test(raw)) return null;
  let u; try { u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`); } catch (_) { return null; }
  if (u.protocol !== "https:" || u.username || u.password || !u.hostname.includes(".")) return null;
  return u.toString();
}

export function validateApplication(input) {
  const errors = {};
  const i = input || {};
  const email = normalizeEmail(i.email);
  if (!email) errors.email = "invalid_email";
  const password = String(i.password ?? "");
  if (password.length < PASSWORD_MIN) errors.password = "password_too_short";
  else if (password.length > 200) errors.password = "password_too_long";
  else if (email && password.toLowerCase() === email) errors.password = "password_same_as_email";
  const displayName = clean(i.display_name, 80);
  if (displayName.length < 2 || displayName.length > 80) errors.display_name = "name_2_to_80";
  const businessName = clean(i.business_name, 120);
  if (businessName.length > 120) errors.business_name = "too_long";
  const country = String(i.country ?? "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) errors.country = "invalid_country";
  const phone = normalizePhone(country, i.phone);
  if (!phone) errors.phone = "invalid_phone";
  const contactChannel = CONTACT_CHANNELS.includes(i.contact_channel) ? i.contact_channel : null;
  const contactValue = contactChannel ? normalizeContact(contactChannel, i.contact_value, country, normalizeEmail) : null;
  if (!contactChannel) errors.contact_channel = "choose_contact";
  else if (!contactValue) errors.contact_value = contactChannel === "email" ? "invalid_email_contact" : `invalid_${contactChannel}`;
  if (!(i.terms === "on" || i.terms === true)) errors.terms = "must_accept_terms";
  const strategy = clean(i.strategy, 2000);
  if (strategy.length < 20 || strategy.length > 2000) errors.strategy = "strategy_20_to_2000";
  const trafficSources = clean(i.traffic_sources, 500);
  if (trafficSources.length > 500) errors.traffic_sources = "too_long";
  if (!(i.accurate === "on" || i.accurate === true || i.accurate === "1" || i.accurate === "true")) errors.accurate = "must_confirm";

  const channels = [];
  const rawChannels = Array.isArray(i.channels) ? i.channels : [];
  for (const c of rawChannels.slice(0, MAX_CHANNELS + 1)) {
    const url = String(c?.url ?? "").trim();
    if (!url && !String(c?.kind ?? "").trim()) continue; // an untouched form row
    const kind = CHANNEL_KINDS.includes(c?.kind) ? c.kind : null;
    const norm = normalizeChannelUrl(url);
    const size = c?.audience_size === "" || c?.audience_size == null ? null : Number(c.audience_size);
    if (!kind || !norm || (size !== null && !(Number.isInteger(size) && size >= 0 && size <= 1e9))) { errors.channels = "invalid_channel"; break; }
    channels.push({ kind, url: norm, audienceSize: size });
  }
  if (!errors.channels && channels.length === 0) errors.channels = "need_one_channel";
  if (!errors.channels && channels.length > MAX_CHANNELS) errors.channels = "too_many_channels";

  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value: { email, password, displayName, businessName, country, phone, contactChannel, contactValue, strategy, trafficSources, channels } };
}

/** The details a partner can change after applying. Email and country stay as approved (they decide payouts and rates); contact the team to change those. */
export function validateProfile(input, country) {
  const errors = {};
  const i = input || {};
  const displayName = clean(i.display_name, 80);
  if (displayName.length < 2 || displayName.length > 80) errors.display_name = "name_2_to_80";
  const businessName = clean(i.business_name, 120);
  if (businessName.length > 120) errors.business_name = "too_long";
  const phone = normalizePhone(country, i.phone);
  if (!phone) errors.phone = "invalid_phone";
  const contactChannel = CONTACT_CHANNELS.includes(i.contact_channel) ? i.contact_channel : null;
  const contactValue = contactChannel ? normalizeContact(contactChannel, i.contact_value, country, normalizeEmail) : null;
  if (!contactChannel) errors.contact_channel = "choose_contact";
  else if (!contactValue) errors.contact_value = contactChannel === "email" ? "invalid_email_contact" : `invalid_${contactChannel}`;
  const trafficSources = clean(i.traffic_sources, 500);
  if (trafficSources.length > 500) errors.traffic_sources = "too_long";
  const channels = [];
  for (const c of (Array.isArray(i.channels) ? i.channels : []).slice(0, MAX_CHANNELS + 1)) {
    const url = String(c?.url ?? "").trim();
    if (!url && !String(c?.kind ?? "").trim()) continue;
    const kind = CHANNEL_KINDS.includes(c?.kind) ? c.kind : null;
    const norm = normalizeChannelUrl(url);
    const size = c?.audience_size === "" || c?.audience_size == null ? null : Number(c.audience_size);
    if (!kind || !norm || (size !== null && !(Number.isInteger(size) && size >= 0 && size <= 1e9))) { errors.channels = "invalid_channel"; break; }
    channels.push({ kind, url: norm, audienceSize: size });
  }
  if (!errors.channels && channels.length === 0) errors.channels = "need_one_channel";
  if (!errors.channels && channels.length > MAX_CHANNELS) errors.channels = "too_many_channels";
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value: { displayName, businessName, phone, contactChannel, contactValue, trafficSources, channels } };
}

/** A new password: long enough, different from the old one and from the email. */
export function validateNewPassword({ current, next, confirm }, email) {
  const errors = {};
  const n = String(next ?? "");
  if (!String(current ?? "")) errors.current = "current_required";
  if (n.length < PASSWORD_MIN) errors.next = "password_too_short";
  else if (n.length > 200) errors.next = "password_too_long";
  else if (n.toLowerCase() === String(email || "").toLowerCase()) errors.next = "password_same_as_email";
  else if (n === String(current ?? "")) errors.next = "password_unchanged";
  if (!errors.next && n !== String(confirm ?? "")) errors.confirm = "password_mismatch";
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true };
}

/** The new password chosen from a reset link: no "current password" (that is the point of a reset), otherwise the same rules. */
export function validateResetPassword({ next, confirm }, email) {
  const errors = {};
  const n = String(next ?? "");
  if (n.length < PASSWORD_MIN) errors.next = "password_too_short";
  else if (n.length > 200) errors.next = "password_too_long";
  else if (n.toLowerCase() === String(email || "").toLowerCase()) errors.next = "password_same_as_email";
  else if (n !== String(confirm ?? "")) errors.confirm = "password_mismatch";
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true };
}

export function validateDecision(input, DECISIONS, REASON_MAX) {
  const decision = String(input?.decision ?? "");
  const rule = Object.prototype.hasOwnProperty.call(DECISIONS, decision) ? DECISIONS[decision] : null;
  if (!rule) return { ok: false, error: "unknown_decision" };
  const reason = clean(input?.reason, REASON_MAX);
  if (reason.length > REASON_MAX) return { ok: false, error: "reason_too_long" };
  if (rule.reasonRequired && reason.length < 5) return { ok: false, error: "reason_required" };
  return { ok: true, decision, rule, reason };
}
