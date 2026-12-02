// Partner Ads: the per-country rates a partner sees, grouped by tier (Tier 1, Tier 2, ...). Everything from data goes through h().
import { groupRatesByTier } from "../../adnet/rates.js";
import { DEFAULT_RATES_NOTE, DEFAULT_CUSTOM_RATE_LABEL } from "../../adnet/config.js";

const h = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const RATES_CSS = `<style>.pa .tier-rates h3{margin:14px 0 4px;font-size:1rem}.pa .tier-rates .muted{font-weight:400}</style>`;

/** The staff wording and switches from the settings, in the shape the views take. */
export const ratesTextFrom = (s) => ({ note: s.partner_rates_note, customLabel: s.partner_rates_custom_label, show: s.partner_rates_show !== "off", showNote: s.partner_rates_show_note !== "off", showCustom: s.partner_rates_show_custom !== "off" });

/** What partners may see: nothing when staff turned the list off, and no hidden tier (or no custom-rate group) when staff hid those. */
export const shownRates = (rates, text) => (text && text.show === false ? [] : rates.filter((r) => r.tierVisible !== false && (r.tierId || !text || text.showCustom !== false)));

/** True when there are rates but staff chose to show none of them: the section is left out, not shown as "no rates". */
export const ratesHiddenByStaff = (rates, text) => rates.length > 0 && shownRates(rates, text).length === 0 || (text && text.show === false);

/** One heading and one table per tier. `money` formats an amount in micro-dollars (the page's own formatter). */
export function ratesByTier(rates, money, text = null) {
  // `text` is { note, customLabel } from the staff settings. Not given (or settings not loaded): the built-in wording. A note staff emptied stays hidden.
  const note = text && text.showNote === false ? "" : text && text.note !== undefined && text.note !== null ? String(text.note) : DEFAULT_RATES_NOTE;
  const label = (text && String(text.customLabel || "").trim()) || DEFAULT_CUSTOM_RATE_LABEL;
  return `${RATES_CSS}<div class="tier-rates">${note ? `<p class="muted">${h(note)}</p>` : ""}${groupRatesByTier(shownRates(rates, text), label).map((g) => `<h3>${h(g.name)} <span class="muted">· ${g.rows.length} ${g.rows.length === 1 ? "country" : "countries"}</span></h3><table><tbody>${g.rows.map((r) => `<tr><th>${h(r.country)}</th><td>${money(r.amountMicro)}</td></tr>`).join("")}</tbody></table>`).join("")}</div>`;
}
