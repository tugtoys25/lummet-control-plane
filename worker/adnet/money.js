// Partner Ads money helpers. All amounts are whole micro-dollars (millionths): $0.01 = 10000, $0.002 = 2000, $5 = 5000000.
// A decimal never touches the database: dollars typed by staff are converted here, exactly, from the text.
export const MICRO = 1000000;
/** "12.5" -> 12500000. At most 6 decimals, no signs, no exponent, at most 1,000,000,000 dollars. Returns null when it is not exact money. */
export function parseMoney(text) {
  const m = /^(\d{1,10})(?:\.(\d{1,6}))?$/.exec(String(text ?? "").trim());
  if (!m) return null;
  const micro = Number(m[1]) * MICRO + Number((m[2] || "").padEnd(6, "0"));
  return Number.isSafeInteger(micro) && micro <= 1e9 * MICRO ? micro : null;
}
/** 12500000 -> "$12.50" (at least 2 decimals, up to 6 when needed: 2000 -> "$0.002"). Negative amounts show a minus. */
export function formatMoney(micro) {
  const n = Number(micro) || 0, sign = n < 0 ? "-" : "", a = Math.abs(n);
  const whole = Math.floor(a / MICRO), frac = String(a % MICRO).padStart(6, "0").replace(/0+$/, "").padEnd(2, "0");
  return `${sign}$${whole.toLocaleString("en-US")}.${frac}`;
}
/** UTC period keys. Weeks start on Monday. */
export function periodKey(period, at = new Date()) {
  const d = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  if (period === "total") return "total";
  if (period === "day") return d.toISOString().slice(0, 10);
  if (period === "month") return d.toISOString().slice(0, 7);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
