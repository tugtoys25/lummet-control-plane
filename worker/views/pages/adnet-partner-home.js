// Partner Ads: the overview at the top of the partner dashboard: earnings cards, the last 30 days, top campaigns and what needs a look.
// Visit counts and money only; detection rules are never named. Everything from data goes through h().
import { CHART_CSS, kpiCards, trendChart, fmt } from "./adnet-partner-charts.js";
import { formatMoney } from "../../adnet/money.js";
import { KIT_CSS, earningsBar } from "./adnet-ui-kit.js";

const h = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const pct = (a, b) => (b > 0 ? `${Math.round((a / b) * 1000) / 10}%` : "—");

export function renderOverview({ balances, report, byCampaign, campaigns, unread, mfaEnabled, hold = "" }) {
  const { totals, prevTotals, delta, daysFilled } = report;
  const notCounted = totals.rejected + totals.abandoned;
  const money = kpiCards([
    { label: "Available to pay out", text: formatMoney(balances.available), delta: false },
    { label: "Pending (held)", text: formatMoney(balances.pending), delta: false },
    { label: "Requested for payment", text: formatMoney(balances.in_payout), delta: false },
    { label: "Paid so far", text: formatMoney(balances.paid), delta: false }
  ]);
  const traffic = kpiCards([
    { label: "Clicks (30 days)", value: totals.clicks, delta: delta(totals.clicks, prevTotals.clicks) },
    { label: "Verified visits", value: totals.qualified, delta: delta(totals.qualified, prevTotals.qualified) },
    { label: "Not counted", value: notCounted, delta: delta(notCounted, prevTotals.rejected + prevTotals.abandoned), goodWhenUp: false },
    { label: "Verified rate", text: pct(totals.qualified, totals.clicks), delta: false }
  ]);
  const attention = [];
  const waiting = campaigns.filter((c) => c.status === "pending_approval").length;
  if (waiting) attention.push(`${waiting} campaign${waiting === 1 ? " is" : "s are"} waiting for approval`);
  const paused = campaigns.filter((c) => c.status === "paused").length;
  if (paused) attention.push(`${paused} campaign${paused === 1 ? " is" : "s are"} paused, so visits are not counted`);
  if (unread) attention.push(`${unread} new notice${unread === 1 ? "" : "s"} below`);
  if (mfaEnabled === false) attention.push(`Protect your payouts: <a href="/partner-ads/security">turn on two-factor protection</a>`);
  if (balances.available > 0) attention.push(`You have ${formatMoney(balances.available)} you can request on the <a href="/partner-ads/payments">Payments</a> page`);
  const top = byCampaign.slice(0, 5);
  return `${CHART_CSS}${KIT_CSS}<h2>Earnings</h2>${money}<section class="pcard"><h3 style="margin-top:0">Pending, available and paid</h3>${earningsBar(balances, formatMoney)}</section><p class="muted">Verified visits are held for ${hold ? h(hold) : "a while"} before they become available. <a href="/partner-ads/earnings">Earnings details</a></p>
  <h2>Last 30 days</h2>${traffic}${trendChart(daysFilled)}<p class="muted"><a href="/partner-ads/reports">Full reports</a> · <a href="/partner-ads/links">Links &amp; banners</a></p>
  ${attention.length ? `<h2>Needs a look</h2><ul>${attention.map((a) => `<li>${a.includes("<a ") ? a : h(a)}</li>`).join("")}</ul>` : ""}
  <h2>Top campaigns by earnings</h2>${top.length ? `<table><thead><tr><th>Campaign</th><th>Earning visits</th><th>Pending</th><th>Available</th></tr></thead><tbody>${top.map((r) => `<tr><td><a href="/partner-ads/campaigns/${h(r.campaign_id)}">${h(r.name)}</a></td><td>${fmt(r.visits)}</td><td>${h(formatMoney(r.pending))}</td><td>${h(formatMoney(r.approved))}</td></tr>`).join("")}</tbody></table>` : `<div class="empty">Nothing earned yet. Make a link on an active campaign and share it.</div>`}`;
}
