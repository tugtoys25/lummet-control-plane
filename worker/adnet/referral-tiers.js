// Partner Ads: volume tiers for referral commission. Pure functions, no database.
// Staff type a list such as "5:7, 20:10": from 5 active referred partners the referrer's rate is 7%, from 20 it is 10%.
// "Active" = referred partners who are approved and not held for review. A staff rate for one referrer always beats the tiers; the tiers beat the program rate.
export const MAX_TIERS = 6;
const PAIR = /^(\d{1,6})\s*:\s*(\d{1,2}(?:\.\d{1,2})?)\s*%?$/;

/** Reads the typed list. Returns { ok: true, tiers: [{ min, bps }], value } with value in one canonical form, or { ok: false, error }. Empty is valid (no tiers). */
export function parseTiers(text) {
  const raw = String(text ?? "").trim();
  if (raw === "") return { ok: true, tiers: [], value: "" };
  const parts = raw.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
  if (parts.length > MAX_TIERS) return { ok: false, error: `at_most_${MAX_TIERS}_tiers` };
  const tiers = [];
  for (const p of parts) {
    const m = PAIR.exec(p);
    if (!m) return { ok: false, error: "use_partners_colon_percent_like_5_colon_7" };
    const min = Number(m[1]); const percent = Number(m[2]);
    if (min < 1) return { ok: false, error: "partner_count_must_be_at_least_1" };
    if (percent > 50) return { ok: false, error: "rate_must_be_0_to_50_percent" };
    tiers.push({ min, bps: Math.round(percent * 100) });
  }
  for (let i = 1; i < tiers.length; i += 1) {
    if (tiers[i].min <= tiers[i - 1].min) return { ok: false, error: "partner_counts_must_go_up" };
    if (tiers[i].bps <= tiers[i - 1].bps) return { ok: false, error: "rates_must_go_up" };
  }
  return { ok: true, tiers, value: tiers.map((t) => `${t.min}:${Number((t.bps / 100).toFixed(2))}`).join(",") };
}

/** Tiers from a stored setting. A stored value that no longer parses means no tiers (never a crash in the sweep). */
export const tiersFrom = (value) => { const r = parseTiers(value); return r.ok ? r.tiers : []; };

/** The rate in basis points for a referrer with `active` referred partners, or null when no tier is reached. */
export function tierRate(tiers, active) {
  let rate = null;
  for (const t of tiers) if (Number(active) >= t.min) rate = t.bps;
  return rate;
}
/** The next tier above `active`, or null. */
export const nextTier = (tiers, active) => tiers.find((t) => t.min > Number(active)) || null;
