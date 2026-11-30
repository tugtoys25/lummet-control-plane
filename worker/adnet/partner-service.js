// Partner sign-up, sign-in and sessions for Partner Ads. Partners are NOT customers: separate table, separate cookie, separate
// database (ADS_DB), so a partner session can never reach a customer organization, a site or billing data.
import { currentStandardVersion } from "../repositories/adnet-money.js";
import { hashPasswordForEnv, verifyPasswordHash } from "../password-hash.js";
import { constantTimeEqual } from "../auth.js";
import * as repo from "../repositories/adnet.js";
import { validateApplication, normalizeEmail } from "./validate.js";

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
