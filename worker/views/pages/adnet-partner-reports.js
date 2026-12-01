// Partner Ads: the partner's Reports page. Date range, KPI cards with a comparison, charts, tables and CSV/Excel exports.
// Detection rules stay hidden: "not counted" reasons use the partner-safe wording from partnerReason().
import { wrap } from "./adnet-partner-campaigns.js";
import { PRESETS } from "../../adnet/date-range.js";
import { CHART_CSS, kpiCards, trendChart, outcomeChart, fmt } from "./adnet-partner-charts.js";
import { BREAKDOWNS, breakdownLabel } from "../../adnet/partner-breakdowns.js";

const h = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = (a, b) => (b > 0 ? `${Math.round((a / b) * 1000) / 10}%` : "—");

export const exportHref = (range, by, format) => `/partner-ads/reports.csv?${new URLSearchParams({ range: range.id, ...(range.id === "custom" ? { from: range.from, to: range.to } : {}), by, ...(format ? { format } : {}) })}`;
const rangeHref = (id, cut) => `/partner-ads/reports?range=${id}${cut && cut !== "country" ? `&cut=${cut}` : ""}`;

function rangeBar(range, cut) {
  const chips = PRESETS.map((p) => `<a href="${h(rangeHref(p.id, cut))}"${p.id === range.id ? ' aria-current="true"' : ""}>${h(p.label)}</a>`).join("");
  return `<nav class="range-bar" aria-label="Report period">${chips}</nav>
  <form class="range-custom" method="get" action="/partner-ads/reports"><input type="hidden" name="range" value="custom" />${cut && cut !== "country" ? `<input type="hidden" name="cut" value="${h(cut)}" />` : ""}
    <div><label for="r-from">From (UTC)</label><input type="date" id="r-from" name="from" value="${h(range.from)}" max="${h(range.to)}" /></div>
    <div><label for="r-to">To (UTC)</label><input type="date" id="r-to" name="to" value="${h(range.to)}" /></div>
    <button class="btn" type="submit">Show custom range</button></form>`;
}

function cutTabs(range, cut) {
  const q = (id) => `/partner-ads/reports?${new URLSearchParams({ range: range.id, ...(range.id === "custom" ? { from: range.from, to: range.to } : {}), cut: id })}`;
  return `<nav class="range-bar" aria-label="Break the report down by">${BREAKDOWNS.map((b) => `<a href="${h(q(b.id))}"${b.id === cut ? ' aria-current="true"' : ""}>${h(b.label)}</a>`).join("")}</nav>`;
}

function table(heads, rows) {
  if (!rows.length) return `<div class="empty">No visits in this period.</div>`;
  return `<table class="nw"><thead><tr>${heads.map((x) => `<th>${h(x)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${h(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}

export function renderPartnerReports({ range, daysFilled, byCountry, reasons, totals, prevTotals, delta, cut = "country", cutRows = byCountry }) {
  const notCounted = totals.rejected + totals.abandoned, prevNot = prevTotals.rejected + prevTotals.abandoned;
  const cards = kpiCards([
    { label: "Clicks", value: totals.clicks, delta: delta(totals.clicks, prevTotals.clicks) },
    { label: "Verified visits", value: totals.qualified, delta: delta(totals.qualified, prevTotals.qualified) },
    { label: "Under review", value: totals.in_review, delta: delta(totals.in_review, prevTotals.in_review), goodWhenUp: false },
    { label: "Not counted", value: notCounted, delta: delta(notCounted, prevNot), goodWhenUp: false },
    { label: "Verified rate", text: pct(totals.qualified, totals.clicks), delta: false }
  ]);
  const row = (r) => [r.k, fmt(r.clicks), fmt(r.landed), fmt(r.qualified), fmt(r.in_review), fmt(r.rejected + r.abandoned)];
  const heads = ["Clicks", "Reached page", "Verified", "Under review", "Not counted"];
  const exportBys = ["day", ...(cut === "country" ? ["country"] : ["country", cut]), "reason"];
  const exports = exportBys.map((by) => `<span>${by === "day" ? "By day" : by === "reason" ? "Not counted" : `By ${breakdownLabel(by).toLowerCase()}`}: <a href="${h(exportHref(range, by))}">CSV</a> · <a href="${h(exportHref(range, by, "xlsx"))}">Excel</a></span>`).join("");
  const byDayDesc = [...daysFilled].reverse().filter((d) => d.clicks > 0);
  return wrap("Reports", `${CHART_CSS}<h1>Reports</h1>
  <p class="muted">${h(range.label)}: ${h(range.from)}${range.from === range.to ? "" : ` to ${h(range.to)}`} (${range.days} day${range.days === 1 ? "" : "s"}, UTC). Compared with ${h(range.prev.from)}${range.prev.from === range.prev.to ? "" : ` to ${h(range.prev.to)}`}.</p>
  ${range.error ? `<div class="flash flash-error">${h(range.error)} Showing ${h(range.label.toLowerCase())} instead.</div>` : ""}
  ${rangeBar(range, cut)}${cards}
  ${trendChart(daysFilled)}${outcomeChart(daysFilled)}
  <p class="muted">Visit counts. Money is under Earnings.</p>
  <div class="export-row"><strong>Export:</strong> ${exports}</div>
  <h2>By day</h2>${table(["Day", ...heads], byDayDesc.map(row))}
  <h2>Break down by</h2>${cutTabs(range, cut)}${table([breakdownLabel(cut), ...heads], cutRows.map(row))}
  <h2>Visits that were not counted</h2>${table(["Why", "Visits"], reasons.map((r) => [r.k, fmt(r.n)]))}
  <p class="muted">Think genuine visits were flagged as automated or not counted? <a href="/partner-ads/claims?from=${h(range.from)}&amp;to=${h(range.to)}">Send staff a claim</a>.</p>`);
}
