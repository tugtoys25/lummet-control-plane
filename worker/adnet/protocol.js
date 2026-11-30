// Partner Ads: the signed protocol between a site and lummet-ads, visit tokens, link codes and path rules.
// Request signing uses the same canonical string as the tenant Super API, so there is one pattern to review:
//   `${METHOD}\n${PATH}\n${TIMESTAMP_MS}\n${NONCE}\n${SHA256_HEX(BODY)}`  signed with HMAC-SHA256 over the integration's secret.
// Headers: X-Ads-Integration, X-Ads-Timestamp, X-Ads-Nonce, X-Ads-Signature. Window: 5 minutes. Each nonce is accepted once.
import { decryptSecret, aadFor } from "../crypto.js";
import { adsKeyEnv } from "./key.js";
import { constantTimeEqual } from "../auth.js";
import * as repo from "../repositories/adnet-ads.js";

export const WINDOW_MS = 5 * 60 * 1000;
export const MAX_BODY = 4096;
export const TOKEN_TTL_MS = 15 * 60 * 1000;
const enc = new TextEncoder();
const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
export const sha256Hex = async (text) => hex(await crypto.subtle.digest("SHA-256", enc.encode(text)));
export async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(message)));
}
export const canonical = (method, path, ts, nonce, bodyHash) => `${method.toUpperCase()}\n${path}\n${ts}\n${nonce}\n${bodyHash}`;

/** Used by sites and by tests. Returns the headers to send with `body` (a string) to `path`. */
export async function signRequest({ integrationId, secret, method = "POST", path, body, now = Date.now(), nonce = crypto.randomUUID().replace(/-/g, "") }) {
  const sig = await hmacHex(secret, canonical(method, path, String(now), nonce, await sha256Hex(body || "")));
  return { "X-Ads-Integration": integrationId, "X-Ads-Timestamp": String(now), "X-Ads-Nonce": nonce, "X-Ads-Signature": sig };
}

export const integrationSecret = (env, row) => decryptSecret(adsKeyEnv(env), row.secret_enc, row.secret_iv, aadFor("adnet_site_integrations", row.id, "secret_enc"));

/**
 * Checks one signed request. Order matters: cheap shape checks, then the key, then the signature, and only a request with a valid
 * signature may claim a nonce (so forged traffic cannot fill the nonce table). A revoked key is refused before anything else is learnt.
 */
export async function verifyRequest(env, db, request, bodyText, path) {
  const h = (n) => request.headers.get(n) || "";
  const id = h("X-Ads-Integration"), tsRaw = h("X-Ads-Timestamp"), nonce = h("X-Ads-Nonce"), sig = h("X-Ads-Signature");
  if (!/^[0-9a-f-]{36}$/.test(id) || !/^\d{10,16}$/.test(tsRaw) || !/^[A-Za-z0-9]{16,64}$/.test(nonce) || !/^[0-9a-f]{64}$/.test(sig)) return { ok: false, status: 401, error: "bad_signature_headers" };
  if (bodyText.length > MAX_BODY) return { ok: false, status: 413, error: "body_too_large" };
  if (Math.abs(Date.now() - Number(tsRaw)) > WINDOW_MS) return { ok: false, status: 401, error: "timestamp_out_of_window" };
  const integration = await repo.getIntegration(db, id);
  if (!integration || integration.status !== "active") return { ok: false, status: 401, error: "unknown_or_revoked_integration" };
  let secret;
  try { secret = await integrationSecret(env, integration); } catch (_) { return { ok: false, status: 500, error: "integration_key_unreadable" }; }
  const expected = await hmacHex(secret, canonical(request.method, path, tsRaw, nonce, await sha256Hex(bodyText)));
  if (!constantTimeEqual(expected, sig)) return { ok: false, status: 401, error: "bad_signature" };
  const nowSec = Math.floor(Date.now() / 1000);
  if (!(await repo.claimNonce(db, `${id}:${nonce}`, nowSec))) return { ok: false, status: 401, error: "replayed_request" };
  if (Math.random() < 0.02) await repo.pruneNonces(db, nowSec - 3600).catch(() => {});
  return { ok: true, integration, secret };
}

// ---------- visit tokens: base64url(payload) "." hmac(secret of the integration named in the payload)
const b64url = (s) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (s) => decodeURIComponent(escape(atob(s.replace(/-/g, "+").replace(/_/g, "/"))));
export async function makeToken({ visitId, integrationId, secret, now = Date.now() }) {
  const payload = b64url(JSON.stringify({ v: 1, vid: visitId, kid: integrationId, exp: now + TOKEN_TTL_MS }));
  return `${payload}.${await hmacHex(secret, `adnet-token\n${payload}`)}`;
}
/** Returns { ok, visitId, integrationId } after checking shape, expiry and signature. The caller still checks site and single use. */
export async function readToken(env, db, token, { ignoreExpiry = false } = {}) {
  if (typeof token !== "string" || token.length > 400 || !/^[A-Za-z0-9_-]+\.[0-9a-f]{64}$/.test(token)) return { ok: false, error: "bad_token" };
  const [payload, sig] = token.split(".");
  let data; try { data = JSON.parse(unb64url(payload)); } catch (_) { return { ok: false, error: "bad_token" }; }
  if (!data || data.v !== 1 || typeof data.vid !== "string" || typeof data.kid !== "string" || !Number.isFinite(data.exp)) return { ok: false, error: "bad_token" };
  const expired = data.exp < Date.now();
  if (expired && !ignoreExpiry) return { ok: false, error: "token_expired" };
  const integration = await repo.getIntegration(db, data.kid);
  if (!integration || integration.status !== "active") return { ok: false, error: "token_key_revoked" };
  let secret; try { secret = await integrationSecret(env, integration); } catch (_) { return { ok: false, error: "token_key_unreadable" }; }
  if (!constantTimeEqual(await hmacHex(secret, `adnet-token\n${payload}`), sig)) return { ok: false, error: "bad_token" };
  return { ok: true, visitId: data.vid, integrationId: data.kid, siteId: integration.site_id, expired };
}

// ---------- link codes and paths
const B62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
export function newLinkCode(length = 8) {
  let out = "";
  while (out.length < length) for (const b of crypto.getRandomValues(new Uint8Array(16))) if (b < 248 && out.length < length) out += B62[b % 62];
  return out;
}
export const CODE_RE = /^[0-9A-Za-z]{4,16}$/;

/** A site path a campaign may point at: starts with one slash, no scheme, no //, no dot segments, no query, no controls. */
export function validDestinationPath(p) {
  const s = String(p ?? "");
  return s.length >= 1 && s.length <= 200 && /^\/[A-Za-z0-9/_\-.~%]*$/.test(s) && !s.includes("//") && !/(^|\/)\.\.?(\/|$)/.test(s);
}

export const DEVICES = (ua) => { const u = String(ua || ""); return /ipad|tablet/i.test(u) ? "tablet" : /mobi|android|iphone/i.test(u) ? "mobile" : u ? "desktop" : "unknown"; };
export const referrerHost = (r) => { try { return new URL(String(r)).hostname.slice(0, 100) || null; } catch (_) { return null; } };
/**
 * The network a visitor is on, as text. IPv4: the address. IPv6: the /64 (the first four groups), because one household or phone gets a whole /64
 * and rotates addresses inside it, so the full address would never repeat. Sites use the same function (tenant worker/ads/integration.js).
 */
export function ipKey(ip) {
  const s = String(ip || "").trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  if (!s.includes(":")) return s;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s); if (mapped) return mapped[1];
  const [head, tail = null] = s.split("::");
  const a = head ? head.split(":") : [], b = tail === null ? [] : tail ? tail.split(":") : [];
  const groups = tail === null ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b];
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "") || "0").join(":")}::/64`;
}
/** What is hashed for the day's network hash. `now` shifted back a day gives the previous day's input for the same visitor. */
export const dayHashInput = (ip, now = new Date()) => `${ipKey(ip)}|${now.toISOString().slice(0, 10)}`;
export const prevDayHashInput = (ip, now = new Date()) => dayHashInput(ip, new Date(now.getTime() - 86400000));
