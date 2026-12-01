// Partner Ads: banner pictures. A banner's picture is kept in ADS_DB (uploaded by staff, or copied once from the address staff pasted),
// so a partner's download never depends on another website being up. A banner added before this existed has only its address:
// the first successful download copies it, so every later download comes from here.
import { sniffType, imageSize, toBase64, fromBase64, MAX_BANNER_BYTES, IMAGE_EXT } from "./files.js";
import * as repo from "../repositories/adnet-ads.js";

export { MAX_BANNER_BYTES };
export const BANNER_ERRORS = {
  fetch_failed: "The banner could not be fetched right now. Try again later. If it keeps happening, contact us and we will upload the picture again.",
  not_an_image: "That banner is not an image file we can download.",
  too_large: "That banner is too large to download here.",
  bad_address: "That banner cannot be downloaded from here.",
  nothing_stored: "This banner has no downloadable picture yet. Staff have been asked to re-upload it."
};

/** Only a plain https address on a real hostname: no credentials, no ports, no IP numbers, nothing local. */
export function safeImageUrl(raw) {
  let u; try { u = new URL(String(raw)); } catch (_) { return null; }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase();
  if (!host.includes(".") || /^\d+(\.\d+){3}$/.test(host) || host.startsWith("[") || host === "localhost" || /\.(local|internal|localhost|lan|home|corp)$/.test(host)) return null;
  return u;
}

async function sha256Hex(bytes) { return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) => b.toString(16).padStart(2, "0")).join(""); }

/** Checks the bytes are a PNG, JPEG, GIF or WebP within the size limit and returns what the database keeps. { image } or { error }. */
export async function prepareImage(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.length) return { error: "not_an_image" };
  if (bytes.length > MAX_BANNER_BYTES) return { error: "too_large" };
  const type = sniffType(bytes);
  if (!type || !IMAGE_EXT[type]) return { error: "not_an_image" };
  const size = imageSize(bytes);
  return { image: { type, b64: toBase64(bytes), size: bytes.length, sha: await sha256Hex(bytes), width: size?.width || null, height: size?.height || null } };
}

/**
 * Downloads a banner from its public address. Redirects are followed by hand, at most MAX_HOPS, and every hop must pass safeImageUrl()
 * (a redirect could lead anywhere, so it is checked like the first address). { bytes } or { error }.
 */
const MAX_HOPS = 3;
export async function fetchRemoteImage(address, fetcher = fetch) {
  let u = safeImageUrl(address);
  if (!u) return { error: "bad_address" };
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    let res;
    try { res = await fetcher(u.toString(), { redirect: "manual", headers: { accept: "image/*", "user-agent": "LummetBannerCopy/1.0 (+https://lummet.com)" }, signal: AbortSignal.timeout?.(8000) }); } catch (_) { return { error: "fetch_failed" }; }
    if (!res) return { error: "fetch_failed" };
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const next = safeImageUrl(new URL(res.headers?.get?.("location") || "", u).toString());
      if (!next) return { error: "bad_address" };
      u = next; continue;
    }
    if (!res.ok) return { error: "fetch_failed" };
    if (Number(res.headers.get("content-length") || 0) > MAX_BANNER_BYTES) return { error: "too_large" };
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > MAX_BANNER_BYTES) return { error: "too_large" };
    return { bytes };
  }
  return { error: "fetch_failed" };
}

/** Where the picture's public address is when the copy is kept here (the address the embed code uses). */
export const publicBannerUrl = (origin, id) => `${String(origin || "").replace(/\/+$/, "")}/partner-ads/banner-files/${id}`;

/**
 * The bytes of one banner for a download. Order: the copy kept here; else the live address (and keep that copy, so the next download
 * cannot fail the same way). { bytes, type, from } or { error }.
 */
export async function bannerBytes(db, creative, { fetcher = fetch } = {}) {
  const stored = await repo.getCreativeImage(db, creative.id);
  if (stored?.image_data && stored.image_type) return { bytes: fromBase64(stored.image_data), type: stored.image_type, from: "stored" };
  const got = await fetchRemoteImage(creative.image_url, fetcher);
  if (got.error) return got;
  const prepared = await prepareImage(got.bytes);
  if (prepared.error) return prepared;
  await repo.storeCreativeImage(db, { id: creative.id, siteId: creative.site_id, image: prepared.image }).catch(() => {});
  return { bytes: got.bytes, type: prepared.image.type, from: "live" };
}
