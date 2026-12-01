// Partner Ads: the partner's earnings export. Per-visit earnings and ledger movements for a date range, as CSV rows (the same route turns
// them into Excel with ?format=xlsx). Scoped by partner id in every query. Reasons use partner-safe wording; detection rules are never named.
import * as money from "../repositories/adnet-money.js";
import { csvRow } from "./payouts.js"; // a plain "-0.01" stays a number; other text that starts with = + - @ is guarded against formulas
import { formatMoney } from "./money.js";
import { whyText } from "../views/pages/adnet-partner-money.js";

export const EARNINGS_EXPORTS = ["earnings", "ledger"];
const dollars = (micro) => formatMoney(Number(micro) || 0).replace(/[$,]/g, "");
const STATE = { pending: "Held", approved: "Available", reversed: "Reversed", none: "Earned nothing" };
const KIND = { earn: "Earned", hold_release: "Released from hold", reversal: "Reversed", adjustment: "Adjustment by finance", payout_reserve: "Set aside for a payout", payout_release: "Payout request cancelled", payout_paid: "Paid" };
const BUCKET = { pending: "Held", available: "Available", in_payout: "Requested for payment", paid: "Paid" };
const REVERSAL = { superseded_by_later_click: "Credited to another partner", partner_disabled: "Account disabled" };
const reverseText = (r) => (r ? REVERSAL[r] || "Reversed by staff" : "");

/** Rows for one export kind: { headers, rows }. */
export async function earningsExport(db, partnerId, range, kind, campaignId = "") {
  const q = { partnerId, since: range.since, until: range.until, campaignId };
  if (kind === "ledger") {
    const list = await money.exportLedger(db, q);
    return { headers: ["Date (UTC)", "What happened", "Balance", "Amount (USD)", "Campaign", "Visit", "Note"], rows: list.map((r) => [r.at, KIND[r.kind] || r.kind, BUCKET[r.bucket] || r.bucket, dollars(r.amount_micro), r.campaign_name || "", r.visit_id || "", r.kind === "reversal" ? reverseText(r.reason) : ""]) };
  }
  const list = await money.exportEarnings(db, q);
  return { headers: ["Decided (UTC)", "Visit time (UTC)", "Campaign", "Country", "Status", "Amount (USD)", "Held until (UTC)", "Why nothing was earned", "Visit"], rows: list.map((r) => [r.created_at, r.clicked_at || "", r.campaign_name || "", r.country || "", STATE[r.state] || r.state, dollars(r.amount_micro), r.hold_until || "", r.state === "none" ? whyText(r.reason) : r.state === "reversed" ? reverseText(r.reason) : "", r.visit_id]) };
}
export async function earningsCsv(db, partnerId, range, kind, campaignId = "") { const { headers, rows } = await earningsExport(db, partnerId, range, kind, campaignId); return csvRow(headers) + rows.map(csvRow).join(""); }
