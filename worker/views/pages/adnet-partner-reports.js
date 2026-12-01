// Partner Ads: the partner's Reports page. Date range, KPI cards with a comparison, charts, tables and CSV/Excel exports.
// Detection rules stay hidden: "not counted" reasons use the partner-safe wording from partnerReason().
import { wrap, guide } from "./adnet-partner-campaigns.js";
import { PRESETS } from "../../adnet/date-range.js";
import { CHART_CSS, kpiCards, trendChart, outcomeChart, fmt } from "./adnet-partner-charts.js";
import { BREAKDOWNS, breakdownLabel } from "../../adnet/partner-breakdowns.js";
import { LINK_UI_CSS } from "./adnet-partner-link-ui.js";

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

// Each report table sorts on its own: the sort of table "day" lives in day_sort / day_dir, so sorting one never moves another.
// Every other query parameter (period, break-down, filter, the other tables' sorts) is kept in the heading links.
export const TABLE_KEYS = { day: ["k", "clicks", "landed", "qualified", "in_review", "not_counted"], cut: ["k", "clicks", "landed", "qualified", "in_review", "not_counted"], why: ["k", "n"] };
const num = (r, key) => (key === "not_counted" ? Number(r.rejected || 0) + Number(r.abandoned || 0) : Number(r[key] || 0));
export function tableState(params, id, defaults) {
  const allowed = TABLE_KEYS[id], sort = params.get(`${id}_sort`), dir = params.get(`${id}_dir`);
  return { sort: allowed.includes(sort) ? sort : defaults.sort, dir: dir === "asc" || dir === "desc" ? dir : defaults.dir };
}
export function sortReportRows(rows, state) {
  const dir = state.dir === "asc" ? 1 : -1;
  return rows.map((r, i) => [r, i]).sort(([a, i], [b, j]) => {
    const c = state.sort === "k" ? String(a.k).localeCompare(String(b.k)) : num(a, state.sort) - num(b, state.sort);
    return c ? c * dir : i - j;
  }).map(([r]) => r);
}
function head(label, key, id, state, base) {
  const on = state.sort === key, next = on && state.dir === "asc" ? "desc" : "asc";
  const q = new URLSearchParams(base); q.set(`${id}_sort`, key); q.set(`${id}_dir`, next);
  return `<th><a class="sort" href="?${h(q.toString())}"${on ? ` aria-sort="${state.dir === "asc" ? "ascending" : "descending"}"` : ""}>${h(label)}${on ? (state.dir === "asc" ? " ▲" : " ▼") : ""}</a></th>`;
}
function sortable(id, labels, rows, state, base, cells, empty = "No visits in this period.") {
  if (!rows.length) return `<div class="empty">${h(empty)}</div>`;
  return `<table class="nw"><thead><tr>${labels.map((l, i) => head(l, TABLE_KEYS[id][i], id, state, base)).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${cells(r).map((c) => `<td>${h(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}

export function renderPartnerReports({ range, daysFilled, byCountry, reasons, totals, prevTotals, delta, cut = "country", cutRows = byCountry, params = new URLSearchParams(), filter = "" }) {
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
  const base = new URLSearchParams(params);
  const dayState = tableState(params, "day", { sort: "k", dir: "desc" }), cutState = tableState(params, "cut", { sort: "clicks", dir: "desc" }), whyState = tableState(params, "why", { sort: "n", dir: "desc" });
  const byDay = sortReportRows(daysFilled.filter((d) => d.clicks > 0), dayState);
  const needle = String(filter || "").trim().toLowerCase();
  const cutShown = sortReportRows(needle ? cutRows.filter((r) => String(r.k).toLowerCase().includes(needle)) : cutRows, cutState);
  const whyRows = sortReportRows(reasons, whyState);
  const cutFilter = `<form class="filters" method="get" action="/partner-ads/reports">${[...params.entries()].filter(([k]) => k !== "q").map(([k, v]) => `<input type="hidden" name="${h(k)}" value="${h(v)}" />`).join("")}<div><label for="f-q">Find ${h(breakdownLabel(cut).toLowerCase())}</label><input id="f-q" name="q" value="${h(filter)}" maxlength="60" /></div><button class="btn" type="submit">Filter</button>${needle ? `<a class="btn-small" href="/partner-ads/reports?${h(new URLSearchParams([...params.entries()].filter(([k]) => k !== "q")).toString())}">Clear</a>` : ""}</form>`;
  return wrap("Reports", `${CHART_CSS}${LINK_UI_CSS}<h1>Reports</h1>
  ${guide("Reading your report", "<strong>Clicks</strong> are all visits through your links. <strong>Verified</strong> visits passed our quality checks and earn money. Pick a date range, switch the breakdown to see which countries, campaigns or sources work best, and export what you see. Think visits were wrongly not counted?", [["/partner-ads/claims", "Open a claim", 1], ["/partner-ads/earnings", "Earnings", 1]])}
  <p class="muted">${h(range.label)}: ${h(range.from)}${range.from === range.to ? "" : ` to ${h(range.to)}`} (${range.days} day${range.days === 1 ? "" : "s"}, UTC). Compared with ${h(range.prev.from)}${range.prev.from === range.prev.to ? "" : ` to ${h(range.prev.to)}`}.</p>
  ${range.error ? `<div class="flash flash-error">${h(range.error)} Showing ${h(range.label.toLowerCase())} instead.</div>` : ""}
  ${rangeBar(range, cut)}${cards}
  ${trendChart(daysFilled)}${outcomeChart(daysFilled)}
  <p class="muted">Visit counts. Money is under Earnings.</p>
  <div class="export-row"><strong>Export:</strong> ${exports}</div>
  <h2>By day</h2>${sortable("day", ["Day", ...heads], byDay, dayState, base, row)}
  <h2>Break down by</h2>${cutTabs(range, cut)}${cutFilter}${sortable("cut", [breakdownLabel(cut), ...heads], cutShown, cutState, base, row, needle ? "Nothing matches that filter." : "No visits in this period.")}
  <h2>Visits that were not counted</h2>${sortable("why", ["Why", "Visits"], whyRows, whyState, base, (r) => [r.k, fmt(r.n)], "No visits were left out in this period.")}
  <p class="muted">Think genuine visits were flagged as automated or not counted? <a href="/partner-ads/claims?from=${h(range.from)}&amp;to=${h(range.to)}">Send staff a claim</a>.</p>`);
}
