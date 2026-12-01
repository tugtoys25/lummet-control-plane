// Partner Ads: small helpers for files kept in ADS_DB (banner images and claim evidence). Pure functions, no database.
// The type of a file is decided from its BYTES, never from the name or the type the sender claimed. Images are PNG, JPEG, GIF and WebP only
// (SVG can carry script, so it is never accepted). Files are stored as base64 text so they travel with ADS_DB backups.

export const MAX_BANNER_BYTES = 1024 * 1024;
export const MAX_EVIDENCE_BYTES = 1024 * 1024;
export const MAX_EVIDENCE_FILES = 3;
export const IMAGE_EXT = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
export const EVIDENCE_EXT = { ...IMAGE_EXT, "application/pdf": "pdf", "text/plain": "txt" };

const startsWith = (b, sig, at = 0) => sig.every((x, i) => b[at + i] === x);
const ascii = (b, from, to) => String.fromCharCode(...b.subarray(from, to));

/** "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "application/pdf" | "text/plain" | null. */
export function sniffType(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 4) return null;
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (ascii(bytes, 0, 4) === "GIF8") return "image/gif";
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") return "image/webp";
  if (ascii(bytes, 0, 5) === "%PDF-") return "application/pdf";
  // Plain text (including a CSV export): valid UTF-8, no NUL bytes, no other control characters except tab, newline, return.
  for (const x of bytes) if (x === 0 || (x < 32 && x !== 9 && x !== 10 && x !== 13)) return null;
  try { new TextDecoder("utf-8", { fatal: true }).decode(bytes); return "text/plain"; } catch (_) { return null; }
}

/** { width, height } of a PNG, GIF, JPEG or WebP, or null when the header cannot be read. */
export function imageSize(bytes) {
  const type = sniffType(bytes);
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    if (type === "image/png") return { width: v.getUint32(16), height: v.getUint32(20) };
    if (type === "image/gif") return { width: v.getUint16(6, true), height: v.getUint16(8, true) };
    if (type === "image/jpeg") {
      let i = 2;
      while (i + 9 < bytes.length) {
        if (bytes[i] !== 0xff) { i++; continue; }
        const marker = bytes[i + 1];
        if (marker === 0xff) { i++; continue; }
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: v.getUint16(i + 5), width: v.getUint16(i + 7) };
        i += 2 + v.getUint16(i + 2);
      }
      return null;
    }
    if (type === "image/webp") {
      const kind = ascii(bytes, 12, 16);
      if (kind === "VP8X") return { width: 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)), height: 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)) };
      if (kind === "VP8 ") return { width: v.getUint16(26, true) & 0x3fff, height: v.getUint16(28, true) & 0x3fff };
      if (kind === "VP8L") { const b = v.getUint32(21, true); return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 }; }
    }
  } catch (_) { /* header shorter than it claims */ }
  return null;
}

export function toBase64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function fromBase64(text) {
  const s = atob(String(text || ""));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** A file name safe to show and to put in a header: letters, digits, dots, dashes and underscores. */
export const safeName = (name, fallback = "file") => String(name || "").replace(/^.*[\\/]/, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 80) || fallback;

/**
 * Reads the uploaded files of one form field. Returns { files: [{ name, type, bytes }] } or { error }.
 * `allowed` maps a MIME type to an extension; `max` is the most bytes per file; `count` the most files.
 */
export async function readUploads(form, field, { allowed, max, count }) {
  const files = [];
  for (const f of form.getAll(field)) {
    if (!f || typeof f === "string" || !f.size) continue; // an empty file box
    if (files.length >= count) return { error: "too_many_files" };
    if (f.size > max) return { error: "file_too_large" };
    const bytes = new Uint8Array(await f.arrayBuffer());
    const type = sniffType(bytes);
    if (!type || !allowed[type]) return { error: "file_type_not_allowed" };
    files.push({ name: safeName(f.name), type, bytes });
  }
  return { files };
}

/** Headers for serving a stored file: always a download, never run as a page, never sniffed. */
export const fileHeaders = (type, filename, { inline = false } = {}) => ({
  "content-type": type,
  "content-disposition": `${inline ? "inline" : "attachment"}; filename="${safeName(filename)}"`,
  "content-security-policy": "sandbox; default-src 'none'",
  "x-content-type-options": "nosniff"
});
