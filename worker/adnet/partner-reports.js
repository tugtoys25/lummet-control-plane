// Partner Ads: loads a partner's report for a date range and turns it into CSV rows. Scoped by partner id in every query, so a
// partner can only ever read their own visits. Reasons use partner-safe wording (partnerReason); detection rules are never named.
import * as repo from "../repositories/adnet-ads.js";
import { fillDays, sumRows, delta } from "./date-range.js";
import { partnerReason } from "../views/pages/adnet-partner-campaigns.js";
import { toCsv } from "../revenue-analytics.js";
import { breakdownLabel } from "./partner-breakdowns.js";

export const EXPORT_GROUPS = ["day", "country", "reason"];

export async function loadPartnerReport(db, partnerId, range, { campaignId = "" } = {}) {
  const q = { partnerId, since: range.since, until: range.until, ...(campaignId ? { campaignId } : {}) };
  const [byDay, byCountry, byReason, prevByDay] = await Promise.all([
    repo.report(db, { ...q, by: "day", limit: 400 }), repo.report(db, { ...q, by: "country", limit: 300 }), repo.report(db, { ...q, by: "reason", limit: 100 }),
    repo.report(db, { partnerId, since: range.prev.since, until: range.prev.until, by: "day", limit: 400, ...(campaignId ? { campaignId } : {}) })
  ]);
  const reasons = new Map();
  for (const r of byReason) { const n = r.rejected + r.abandoned; if (n > 0 && r.k !== "—") reasons.set(partnerReason(r.k), (reasons.get(partnerReason(r.k)) || 0) + n); }
  const daysFilled = fillDays(byDay, range.from, range.to);
  return { daysFilled, byCountry, reasons: [...reasons].map(([k, n]) => ({ k, n })).sort((x, y) => y.n - x.n), totals: sumRows(daysFilled), prevTotals: sumRows(prevByDay), delta };
}

const HEADS = ["Clicks", "Reached page", "Verified", "Under review", "Not counted"];
const line = (r) => [r.k, r.clicks, r.landed, r.qualified, r.in_review, r.rejected + r.abandoned];

export function reportCsv(by, data) {
  if (by === "day") return toCsv(["Date (UTC)", ...HEADS], data.daysFilled.map(line));
  if (by === "country") return toCsv(["Country", ...HEADS], data.byCountry.map(line));
  return toCsv(["Why not counted", "Visits"], data.reasons.map((r) => [r.k, r.n]));
}

/** CSV for any other cut (continent, tier, campaign, link, source, device): same columns as the country export. */
export const breakdownCsv = (by, rows) => toCsv([breakdownLabel(by), ...HEADS], rows.map(line));
