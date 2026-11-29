// =====================================================
// ONE-TIME RECOVERY OF CREDENTIAL_KEK (temporary tool)
//
// For an owner who has no copy of the key. The Worker encrypts the key to an RSA public key and returns only that
// sealed text; the matching private key never leaves the owner's device. The plain key is never returned or logged.
//
// OFF unless the Worker secret KEK_ESCROW_PUBLIC_KEY is set. Setting it needs Cloudflare account access, so a stolen
// console session alone cannot choose where the key goes. Super admins only; every use is audited.
// Remove the secret as soon as the key is saved, then remove this feature (docs/KEY_RECOVERY.md).
// =====================================================
import { activeKeyId } from "./crypto.js";

const MIN_BITS = 3072;
const toBase64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));

export const recoveryEnabled = (env) => Boolean(String(env?.KEK_ESCROW_PUBLIC_KEY || "").trim());

/** The configured public key (base64 DER, or PEM) and its short fingerprint. Throws a plain code if unusable. */
export async function escrowPublicKey(env) {
  const text = String(env.KEK_ESCROW_PUBLIC_KEY || "").replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  let der, key;
  try {
    der = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
    key = await crypto.subtle.importKey("spki", der, { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]);
  } catch (_) { throw new Error("escrow_public_key_invalid"); }
  if (key.algorithm.modulusLength < MIN_BITS) throw new Error("escrow_public_key_too_short");
  const fingerprint = [...new Uint8Array(await crypto.subtle.digest("SHA-256", der))].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
  return { key, fingerprint };
}

export async function sealCredentialKek(env) {
  if (!recoveryEnabled(env)) return { ok: false, status: 404, error: "key_recovery_disabled" };
  try {
    const { key, fingerprint } = await escrowPublicKey(env);
    const keyId = await activeKeyId(env);
    const sealed = await crypto.subtle.encrypt({ name: "RSA-OAEP" }, key, new TextEncoder().encode(String(env.CREDENTIAL_KEK).trim()));
    return { ok: true, sealed: toBase64(sealed), keyId, fingerprint };
  } catch (e) {
    const known = /^escrow_public_key_/.test(e?.message);
    return { ok: false, status: 422, error: known ? e.message : "encryption_key_not_configured" };
  }
}
