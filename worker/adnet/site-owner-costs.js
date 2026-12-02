// Partner Ads: the staff-only "promotion cost" statement for partner-added sites. It only reads: nobody is charged by it.
// Staff use it to see what promotion on each owner's site cost Lummet (promoter earnings that are pending or released) and to invoice off-platform if they choose to.
import { formatMoney } from "./money.js";
import { COST_DAY_CHOICES } from "../repositories/adnet-site-owner-tools.js";

export const costDays = (v) => { const d = Number(v); return COST_DAY_CHOICES.includes(d) ? d : 30; };
const safe = (v) => { const t = String(v ?? ""); return /^[=+\-@\t\r]/.test(t) ? `'${t}` : t; };
const csvLine = (cells) => cells.map((c) => `"${safe(c).replace(/"/g, '""')}"`).join(",");

/** One row per site. Money is whole micro-dollars in the data and shown with formatMoney. */
export const costRows = (rows) => rows.map((r) => ({ site_id: r.site_id, host: r.host, owner_name: r.owner_name || "", owner_email: r.owner_email || "", visits: Number(r.visits || 0), amount_micro: Number(r.amount_micro || 0), amount: formatMoney(Number(r.amount_micro || 0)) }));
export const costTotals = (rows) => ({ visits: rows.reduce((s, r) => s + Number(r.visits || 0), 0), amount_micro: rows.reduce((s, r) => s + Number(r.amount_micro || 0), 0) });
export function costCsv(rows, days) {
  const lines = [csvLine([`last_${days}_days`, "host", "owner", "owner_email", "paid_visits", "promoter_earnings"]), ...costRows(rows).map((r) => csvLine([r.site_id, r.host, r.owner_name, r.owner_email, r.visits, r.amount]))];
  return `${lines.join("\r\n")}\r\n`;
}
