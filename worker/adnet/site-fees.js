// Partner Ads phase 27: helpers for the optional site fee (setting site_fee_percent, 0 = off). Pure functions: the SQL is in repositories/adnet-site-fees.js.
// The rule in one place: a fee is a percentage of what promoters earned on a partner-added site in a finished UTC month. It is prepared (frozen) by staff,
// then taken from the owner's AVAILABLE balance one fee at a time, only if the balance covers it (never below zero), or waived with a written reason.
import { formatMoney } from "./money.js";
import { PERIOD_RE, lastFullMonth, monthIsOver } from "../repositories/adnet-site-fees.js";

export const feePercent = (settings) => { const p = Math.floor(Number(settings?.site_fee_percent) || 0); return p >= 1 && p <= 100 ? p : 0; };
/** The month in the query string when it is a real, finished month; otherwise the last finished month. */
export const feePeriod = (v, now = Date.now()) => (PERIOD_RE.test(String(v || "")) && monthIsOver(String(v), now) ? String(v) : lastFullMonth(now));
export const FEE_ERRORS = {
  not_found: "no_such_fee",
  not_open: "that_fee_was_already_charged_or_waived",
  insufficient_balance: "the_owners_available_balance_does_not_cover_it_yet"
};
const safe = (v) => { const t = String(v ?? ""); return /^[=+\-@\t\r]/.test(t) ? `'${t}` : t; };
const csvLine = (cells) => cells.map((c) => `"${safe(c).replace(/"/g, '""')}"`).join(",");

export const feeRows = (rows) => rows.map((r) => ({
  id: r.id, period: r.period, site_id: r.site_id, host: r.host || "", owner_partner_id: r.owner_partner_id, owner_name: r.owner_name || "", owner_email: r.owner_email || "",
  basis_micro: Number(r.basis_micro || 0), percent: Number(r.percent || 0), fee_micro: Number(r.fee_micro || 0), fee: formatMoney(Number(r.fee_micro || 0)), basis: formatMoney(Number(r.basis_micro || 0)),
  status: r.status, note: r.note || "", settled_at: r.settled_at || "", owner_available_micro: Number(r.owner_available_micro || 0), covered: Number(r.owner_available_micro || 0) >= Number(r.fee_micro || 0)
}));
export const feeTotals = (rows) => {
  const sum = (status) => rows.filter((r) => !status || r.status === status).reduce((s, r) => s + Number(r.fee_micro || 0), 0);
  return { all_micro: sum(""), open_micro: sum("open"), charged_micro: sum("charged"), waived_micro: sum("waived") };
};
export function feeCsv(rows) {
  const lines = [csvLine(["period", "host", "owner", "owner_email", "promoter_earnings", "percent", "fee", "status", "note"]), ...feeRows(rows).map((r) => csvLine([r.period, r.host, r.owner_name, r.owner_email, r.basis, `${r.percent}%`, r.fee, r.status, r.note]))];
  return `${lines.join("\r\n")}\r\n`;
}
