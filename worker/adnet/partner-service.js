// Partner sign-up, sign-in and sessions for Partner Ads. Partners are NOT customers: separate table, separate cookie, separate
// database (ADS_DB), so a partner session can never reach a customer organization, a site or billing data.
import { currentStandardVersion } from "../repositories/adnet-money.js";
import { hashPasswordForEnv, verifyPasswordHash } from "../password-hash.js";
import { constantTimeEqual } from "../auth.js";
import * as repo from "../repositories/adnet.js";
import { validateApplication, validateProfile, validateNewPassword, validateResetPassword, normalizeEmail } from "./validate.js";
import { queueEmail, portalLink } from "../email.js";

export const COOKIE = "lummet_partner_session";
const enc = new TextEncoder();
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export async function sha256Hex(text) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text)));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}
const isoSeconds = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

export function readCookie(request, name = COOKIE) {
  const m = (request.headers.get("Cookie") || "").match(new RegExp(`(?:^|;\\s*)${name}=([A-Za-z0-9_-]{20,100})`));
  return m ? m[1] : null;
}
export const sessionCookie = (token, days) => `${COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${days * 86400}`;
export const clearCookie = () => `${COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;

// A hash of a random password, derived once per isolate, so an unknown email costs the same as a wrong password.
let dummyHash = null;
const dummy = async (env) => (dummyHash ||= await hashPasswordForEnv(crypto.randomUUID() + crypto.randomUUID(), env));

/** Counts this attempt; true means "over the limit, refuse". An address that cannot be read shares one bucket, which is stricter, not looser. */
async function overLimit(db, bucket, limit, windowSec) {
  return (await repo.throttleHit(db, bucket, windowSec, Math.floor(Date.now() / 1000))) > limit;
}

export async function register(env, db, input, { ipHash, requestId }) {
  if (await overLimit(db, `reg:${ipHash || "none"}`, 5, 3600)) return { ok: false, status: 429, error: "too_many_attempts" };
  const checked = validateApplication(input);
  if (!checked.ok) return { ok: false, status: 422, errors: checked.errors };
  const v = checked.value;
  const existing = await repo.findPartnerByEmail(db, v.email);
  // Same answer for a new and an existing address, so the form cannot be used to find out who has an account.
  if (existing) { await dummy(env); return { ok: true, duplicate: true }; }
  const id = crypto.randomUUID();
  const created = await repo.createPartner(db, {
    id, email: v.email, passwordHash: await hashPasswordForEnv(v.password, env), displayName: v.displayName, businessName: v.businessName,
    country: v.country, strategy: v.strategy, trafficSources: v.trafficSources,
    phone: v.phone, contactChannel: v.contactChannel, contactValue: v.contactValue,
    // Proof of what was accepted: the published standard agreement at that moment. Money terms are still accepted after approval.
    termsVersion: (await currentStandardVersion(db))?.id || "none-published",
    channels: v.channels.map((c) => ({ ...c, id: crypto.randomUUID() }))
  }, { requestId });
  return created ? { ok: true, id } : { ok: true, duplicate: true };
}

export async function login(env, db, { email, password }, { ipHash, sessionDays }) {
  const e = normalizeEmail(email);
  const emailKey = e ? await sha256Hex(e) : "invalid";
  if (await overLimit(db, `login-ip:${ipHash || "none"}`, 20, 900) || await overLimit(db, `login-email:${emailKey}`, 8, 900)) return { ok: false, status: 429, error: "too_many_attempts" };
  const partner = e ? await repo.findPartnerByEmail(db, e) : null;
  const pw = String(password ?? "").slice(0, 200);
  const good = await verifyPasswordHash(pw, partner ? partner.password_hash : await dummy(env), constantTimeEqual);
  if (!partner || !good) return { ok: false, status: 401, error: "invalid_credentials" };
  if (partner.status === "disabled") return { ok: false, status: 403, error: "account_disabled" };
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  await repo.createSession(db, { tokenHash: await sha256Hex(token), partnerId: partner.id, expiresAt: isoSeconds(Date.now() + sessionDays * 86400000), ipHash });
  return { ok: true, token, partner };
}

export async function currentPartner(request, db) {
  const token = readCookie(request);
  if (!token) return null;
  const partner = await repo.getSessionPartner(db, await sha256Hex(token));
  return partner && partner.status !== "disabled" ? partner : null;
}

export async function logout(request, db) {
  const token = readCookie(request);
  if (token) await repo.deleteSession(db, await sha256Hex(token));
}

const CHANGED_FIELDS = [["display_name", (p, v) => p.display_name !== v.displayName], ["business_name", (p, v) => (p.business_name || "") !== v.businessName], ["phone", (p, v) => p.phone !== v.phone], ["contact", (p, v) => p.contact_channel !== v.contactChannel || p.contact_value !== v.contactValue], ["traffic_sources", (p, v) => (p.traffic_sources || "") !== v.trafficSources]];

/** A partner edits their own details. Approved partners keep earning while they edit; a disabled one cannot get here. */
export async function updateProfile(db, partner, input, { requestId }) {
  if (await overLimit(db, `profile:${partner.id}`, 20, 3600)) return { ok: false, status: 429, error: "too_many_attempts" };
  const checked = validateProfile(input, partner.country);
  if (!checked.ok) return { ok: false, status: 422, errors: checked.errors };
  const v = checked.value;
  const before = await repo.listChannels(db, partner.id);
  const norm = (list) => JSON.stringify(list.map((c) => [c.kind, c.url, c.audienceSize ?? c.audience_size ?? null]));
  const changed = CHANGED_FIELDS.filter(([, differs]) => differs(partner, v)).map(([name]) => name);
  if (norm(before) !== norm(v.channels)) changed.push("channels");
  if (!changed.length) return { ok: true, changed: [] };
  await repo.updatePartnerProfile(db, partner.id, { ...v, channels: v.channels.map((c) => ({ ...c, id: crypto.randomUUID() })) }, { changed, requestId });
  return { ok: true, changed };
}

export async function changePassword(env, db, request, partner, input, { requestId }) {
  if (await overLimit(db, `pw-change:${partner.id}`, 6, 3600)) return { ok: false, status: 429, error: "too_many_attempts" };
  const checked = validateNewPassword(input, partner.email);
  if (!checked.ok) return { ok: false, status: 422, errors: checked.errors };
  const row = await repo.getPartner(db, partner.id);
  if (!row || !(await verifyPasswordHash(String(input.current).slice(0, 200), row.password_hash, constantTimeEqual))) return { ok: false, status: 403, errors: { current: "invalid_credentials" } };
  const token = readCookie(request);
  await repo.setPartnerPassword(db, partner.id, await hashPasswordForEnv(String(input.next), env), token ? await sha256Hex(token) : "", { requestId });
  return { ok: true };
}

// ---- forgot / reset password
export const RESET_MINUTES = 60;
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/**
 * "Send me a reset link". The answer is the same for a known, an unknown and a closed account, so the form cannot be used to find out
 * who has an account. The link goes only to the address on file, is valid for RESET_MINUTES and works once. Email is queued in the
 * control plane's outbox; if email is not set up the link is simply not sent (nothing is shown to the asker either way).
 */
export async function requestPasswordReset(env, db, { email }, { ipHash, requestId }) {
  const e = normalizeEmail(email);
  const emailKey = e ? await sha256Hex(e) : "invalid";
  if (await overLimit(db, `reset-ip:${ipHash || "none"}`, 10, 3600) || await overLimit(db, `reset-email:${emailKey}`, 3, 3600)) return { ok: false, status: 429, error: "too_many_attempts" };
  const partner = e ? await repo.findPartnerByEmail(db, e) : null;
  if (!partner || partner.status === "disabled") { await dummy(env); return { ok: true }; }
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const link = portalLink(env, "/partner-ads/reset-password", { token });
  if (!link) return { ok: true, sent: false }; // PORTAL_BASE_URL is never taken from the request Host header (host-header poisoning)
  await repo.createPasswordReset(db, { tokenHash: await sha256Hex(token), partnerId: partner.id, expiresAt: isoSeconds(Date.now() + RESET_MINUTES * 60000), ipHash }, { requestId });
  const queued = await queueEmail(env, { to: partner.email, template: "password_reset", vars: { link } }).catch(() => ({ ok: false }));
  return { ok: true, sent: !!queued.ok };
}

/** Is this link still good? Used to show the form or the "link no longer works" page without using the link up. */
export async function checkResetToken(db, token) {
  const t = String(token ?? "");
  if (!TOKEN_SHAPE.test(t)) return null;
  return repo.getPasswordReset(db, await sha256Hex(t));
}

/** Chooses the new password. The link is used up first, so two requests with the same link cannot both win. */
export async function resetPassword(env, db, { token, next, confirm }, { ipHash, requestId }) {
  if (await overLimit(db, `reset-use:${ipHash || "none"}`, 20, 900)) return { ok: false, status: 429, error: "too_many_attempts" };
  const row = await checkResetToken(db, token);
  if (!row || row.status === "disabled") return { ok: false, status: 400, error: "invalid_link" };
  const checked = validateResetPassword({ next, confirm }, row.email);
  if (!checked.ok) return { ok: false, status: 422, errors: checked.errors };
  const passwordHash = await hashPasswordForEnv(String(next), env);
  if (!(await repo.claimPasswordReset(db, row.token_hash))) return { ok: false, status: 400, error: "invalid_link" };
  await repo.finishPasswordReset(db, row.partner_id, passwordHash, { requestId, throttleBucket: `login-email:${await sha256Hex(row.email)}` });
  return { ok: true };
}
