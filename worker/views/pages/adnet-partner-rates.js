// Partner Ads: the per-country rates a partner sees, grouped by tier (Tier 1, Tier 2, ...). Everything from data goes through h().
import { groupRatesByTier } from "../../adnet/rates.js";

const h = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const RATES_CSS = `<style>.pa .tier-rates h3{margin:14px 0 4px;font-size:1rem}.pa .tier-rates .muted{font-weight:400}</style>`;

const WHO = `<p class="muted">Tiers and rates are set and updated by our team. You cannot change them. A change applies to visits counted from then on, and a visit keeps the rate it was counted at. If you accepted a custom agreement, its tiers and rates apply to you.</p>`;

/** One heading and one table per tier. `money` formats an amount in micro-dollars (the page's own formatter). */
export function ratesByTier(rates, money) {
  return `${RATES_CSS}<div class="tier-rates">${WHO}${groupRatesByTier(rates).map((g) => `<h3>${h(g.name)} <span class="muted">· ${g.rows.length} ${g.rows.length === 1 ? "country" : "countries"}</span></h3><table><tbody>${g.rows.map((r) => `<tr><th>${h(r.country)}</th><td>${money(r.amountMicro)}</td></tr>`).join("")}</tbody></table>`).join("")}</div>`;
}
