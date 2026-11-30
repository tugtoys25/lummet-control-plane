// Partner Ads: a small QR code generator (byte mode, error correction M, versions 1 to 10, so up to 213 bytes). No dependencies and no
// network: a tracking link is turned into an inline SVG on the server. Longer text returns null (the page then shows no QR).
// Tables are from ISO/IEC 18004: [data codewords per block group..., ec codewords per block].
const VERSIONS = [
  null,
  { ec: 10, groups: [[1, 16]] }, { ec: 16, groups: [[1, 28]] }, { ec: 26, groups: [[1, 44]] }, { ec: 18, groups: [[2, 32]] },
  { ec: 24, groups: [[2, 43]] }, { ec: 16, groups: [[4, 27]] }, { ec: 18, groups: [[4, 31]] }, { ec: 22, groups: [[2, 38], [2, 39]] },
  { ec: 22, groups: [[3, 36], [2, 37]] }, { ec: 26, groups: [[4, 43], [1, 44]] }
];
const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
export const QR_MAX_BYTES = 213;

// ---- Reed-Solomon over GF(256), polynomial 0x11d
const EXP = new Array(512), LOG = new Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
function rsGenerator(n) {
  let g = [1];
  for (let i = 0; i < n; i++) { const next = new Array(g.length + 1).fill(0); for (let j = 0; j < g.length; j++) { next[j] ^= g[j]; next[j + 1] ^= mul(g[j], EXP[i]); } g = next; }
  return g;
}
function rsRemainder(data, n) {
  const g = rsGenerator(n), out = new Array(n).fill(0);
  for (const d of data) { const f = d ^ out.shift(); out.push(0); if (f) for (let i = 0; i < n; i++) out[i] ^= mul(g[i + 1], f); }
  return out;
}

function dataCodewords(bytes, version) {
  const total = VERSIONS[version].groups.reduce((s, [n, k]) => s + n * k, 0);
  const bits = [];
  const put = (value, len) => { for (let i = len - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
  put(0b0100, 4); put(bytes.length, version >= 10 ? 16 : 8);
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, total * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const out = [];
  for (let i = 0; i < bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  for (let pad = 0; out.length < total; pad++) out.push(pad % 2 ? 0x11 : 0xec);
  return out;
}

function interleave(codewords, version) {
  const { ec, groups } = VERSIONS[version];
  const blocks = []; let at = 0;
  for (const [count, size] of groups) for (let i = 0; i < count; i++) { const d = codewords.slice(at, at + size); at += size; blocks.push({ d, e: rsRemainder(d, ec) }); }
  const out = [], longest = Math.max(...blocks.map((b) => b.d.length));
  for (let i = 0; i < longest; i++) for (const b of blocks) if (i < b.d.length) out.push(b.d[i]);
  for (let i = 0; i < ec; i++) for (const b of blocks) out.push(b.e[i]);
  return out;
}

// ---- matrix
function bchFormat(data) { let v = data << 10; for (let i = 14; i >= 10; i--) if ((v >>> i) & 1) v ^= 0x537 << (i - 10); return ((data << 10) | v) ^ 0x5412; }
function bchVersion(version) { let v = version << 12; for (let i = 17; i >= 12; i--) if ((v >>> i) & 1) v ^= 0x1f25 << (i - 12); return (version << 12) | v; }
const MASKS = [(r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0, (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0, (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0];

function build(codewords, version, mask) {
  const n = version * 4 + 17;
  const m = Array.from({ length: n }, () => new Array(n).fill(false)), fn = Array.from({ length: n }, () => new Array(n).fill(false));
  const set = (r, c, v) => { m[r][c] = v; fn[r][c] = true; };
  const finder = (r0, c0) => { for (let dr = -1; dr <= 7; dr++) for (let dc = -1; dc <= 7; dc++) { const r = r0 + dr, c = c0 + dc; if (r < 0 || c < 0 || r >= n || c >= n) continue; const on = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)); set(r, c, on); } };
  finder(0, 0); finder(0, n - 7); finder(n - 7, 0);
  for (let i = 8; i < n - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  const pos = ALIGN[version];
  for (const r of pos) for (const c of pos) { if ((r === 6 && c === 6) || (r === 6 && c === pos[pos.length - 1]) || (r === pos[pos.length - 1] && c === 6)) continue; for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1); }
  set(n - 8, 8, true); // the dark module
  // reserve format areas, then write them
  for (let i = 0; i < 9; i++) { fn[8][i] = true; fn[i][8] = true; }
  for (let i = 0; i < 8; i++) { fn[8][n - 1 - i] = true; fn[n - 1 - i][8] = true; }
  const fmt = bchFormat((0b00 << 3) | mask); // error correction M = 00
  const bit = (v, i) => ((v >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) m[i][8] = bit(fmt, i);
  m[7][8] = bit(fmt, 6); m[8][8] = bit(fmt, 7); m[8][7] = bit(fmt, 8);
  for (let i = 9; i < 15; i++) m[8][14 - i] = bit(fmt, i);
  for (let i = 0; i < 8; i++) m[8][n - 1 - i] = bit(fmt, i);
  for (let i = 8; i < 15; i++) m[n - 15 + i][8] = bit(fmt, i);
  m[n - 8][8] = true;
  if (version >= 7) { const v = bchVersion(version); for (let i = 0; i < 18; i++) { const b = bit(v, i), a = n - 11 + (i % 3), q = Math.floor(i / 3); set(q, a, b); set(a, q, b); } }
  // data, zig-zag from the bottom right, skipping the vertical timing column
  const bits = []; for (const cw of codewords) for (let i = 7; i >= 0; i--) bits.push((cw >>> i) & 1);
  let k = 0, up = true;
  for (let c = n - 1; c > 0; c -= 2) {
    if (c === 6) c--;
    for (let step = 0; step < n; step++) {
      const r = up ? n - 1 - step : step;
      for (const cc of [c, c - 1]) { if (fn[r][cc]) continue; const v = k < bits.length ? bits[k++] === 1 : false; m[r][cc] = v !== MASKS[mask](r, cc); }
    }
    up = !up;
  }
  return m;
}

function penalty(m) {
  const n = m.length; let p = 0;
  for (let pass = 0; pass < 2; pass++) {
    for (let a = 0; a < n; a++) {
      let run = 1;
      for (let b = 1; b < n; b++) { const x = pass ? m[b][a] : m[a][b], y = pass ? m[b - 1][a] : m[a][b - 1]; if (x === y) { run++; if (run === 5) p += 3; else if (run > 5) p++; } else run = 1; }
    }
  }
  for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++) if (m[r][c] === m[r][c + 1] && m[r][c] === m[r + 1][c] && m[r][c] === m[r + 1][c + 1]) p += 3;
  const pat = [true, false, true, true, true, false, true, false, false, false, false], rev = [...pat].reverse();
  const at = (r, c, i, horiz) => (horiz ? m[r][c + i] : m[r + i][c]);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) for (const horiz of [true, false]) {
    if (horiz ? c + 11 > n : r + 11 > n) continue;
    let a = true, b = true;
    for (let i = 0; i < 11; i++) { const v = at(r, c, i, horiz); if (v !== pat[i]) a = false; if (v !== rev[i]) b = false; }
    if (a || b) p += 40;
  }
  let dark = 0; for (const row of m) for (const v of row) if (v) dark++;
  p += Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
  return p;
}

/** The QR matrix (array of rows of booleans) for the text, or null when it does not fit. */
export function qrMatrix(text) {
  const bytes = [...new TextEncoder().encode(String(text))];
  let version = 1;
  const cap = (v) => VERSIONS[v].groups.reduce((s, [n, k]) => s + n * k, 0) - (v >= 10 ? 3 : 2);
  while (version <= 10 && bytes.length > cap(version)) version++;
  if (version > 10) return null;
  const words = interleave(dataCodewords(bytes, version), version);
  let best = null, bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) { const m = build(words, version, mask), s = penalty(m); if (s < bestScore) { best = m; bestScore = s; } }
  return best;
}

/** Inline SVG of the QR with the standard four-module quiet zone. Dark modules use currentColor on a white square so it scans in dark mode. */
export function qrSvg(text, { size = 192, label = "QR code" } = {}) {
  const m = qrMatrix(text);
  if (!m) return null;
  const n = m.length, q = 4, t = n + q * 2;
  let d = "";
  for (let r = 0; r < n; r++) { let c = 0; while (c < n) { if (!m[r][c]) { c++; continue; } let e = c; while (e < n && m[r][e]) e++; d += `M${c + q} ${r + q}h${e - c}v1h-${e - c}z`; c = e; } }
  const esc = String(label).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${t} ${t}" width="${size}" height="${size}" role="img" aria-label="${esc}" shape-rendering="crispEdges"><title>${esc}</title><rect width="${t}" height="${t}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
