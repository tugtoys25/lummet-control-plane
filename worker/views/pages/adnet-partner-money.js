// Partner Ads phase 4: partner-facing earnings and terms pages. Plain forms. Everything from data goes through h().
import { wrap, tag } from "./adnet-partner-campaigns.js";
import { formatMoney } from "../../adnet/money.js";
import { PRESETS } from "../../adnet/date-range.js";
import { CHART_CSS, kpiCards, earningsChart } from "./adnet-partner-charts.js";
import { LINK_UI_CSS, sortHead } from "./adnet-partner-link-ui.js";
import { nbaStrip } from "./adnet-partner-nba.js";
import { KIT_CSS, card } from "./adnet-ui-kit.js";
import { ratesByTier, ratesHiddenByStaff } from "./adnet-partner-rates.js";
import { holdText, sectionAction } from "../../adnet/partner-guidance.js";

const h = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const flash = (f) => (f ? `<div class="flash flash-${f.type === "success" ? "success" : "error"}">${h(f.message)}</div>` : "");
// Partner-safe wording for why a verified visit earned nothing.
const WHY = { agreement_not_accepted: "Terms not accepted yet", partner_not_approved: "Account was not approved at the time", attributed_to_other_partner: "Credited to another partner", unknown_country: "Country unknown", country_not_in_a_tier: "No rate for that country", no_rate_for_tier: "No rate for that country", no_rate: "No rate set", zero_rate_rule: "No payment for that country" };
export const whyText = (r) => (String(r || "").startsWith("limit_") ? "A budget limit was reached" : WHY[r] || "No earning");

const EARN_SORTS = ["name", "visits", "pending", "approved"];
export const EARN_SORT_LIST = EARN_SORTS;
export const earnHref = (range, extra = {}) => `/partner-ads/earnings?${new URLSearchParams({ range: range.id, ...(range.id === "custom" ? { from: range.from, to: range.to } : {}), ...extra })}`;
export const earnExportHref = (range, kind, format, extra = {}) => `/partner-ads/earnings.csv?${new URLSearchParams({ range: range.id, ...(range.id === "custom" ? { from: range.from, to: range.to } : {}), kind, ...(format ? { format } : {}), ...extra })}`;

export function renderEarnings({ balances, byCampaign, reasons, rates, flashMessage, range, totals, days, state, campaigns = [], campaignId = "", nextStep = null, minMicro = 0, holdHours = 0, ratesText = null }) {
  const scope = campaignId ? { campaign: campaignId } : {};
  const picked = campaigns.find((c) => c.id === campaignId);
  const total = balances.pending + balances.available + balances.paid;
  const money = (m) => h(formatMoney(m));
  const chips = PRESETS.map((p) => `<a href="${h(earnHref({ id: p.id }, scope))}"${p.id === range.id ? ' aria-current="true"' : ""}>${h(p.label)}</a>`).join("");
  const custom = `<form class="range-custom" method="get" action="/partner-ads/earnings"><input type="hidden" name="range" value="custom" />${campaignId ? `<input type="hidden" name="campaign" value="${h(campaignId)}" />` : ""}<div><label for="e-from">From (UTC)</label><input type="date" id="e-from" name="from" value="${h(range.from)}" max="${h(range.to)}" /></div><div><label for="e-to">To (UTC)</label><input type="date" id="e-to" name="to" value="${h(range.to)}" /></div><button class="btn" type="submit">Show custom range</button></form>`;
  const kpi = kpiCards([
    { label: "Earned in period", text: formatMoney(totals.earned), delta: false },
    { label: "Reversed in period", text: formatMoney(totals.reversed), delta: false },
    { label: "Released from hold", text: formatMoney(totals.released), delta: false },
    campaignId ? { label: "Earning visits", value: totals.visits, delta: false } : { label: "Paid out in period", text: formatMoney(totals.paid), delta: false }
  ]);
  const heads = [["Campaign", "name"], ["Earning visits", "visits"], ["Pending", "pending"], ["Available", "approved"]];
  const keep = { range: range.id, ...(range.id === "custom" ? { from: range.from, to: range.to } : {}), ...scope };
  const campaignTable = byCampaign.length ? `<table><thead><tr>${heads.map(([label, key]) => sortHead(label, key, state, keep)).join("")}</tr></thead><tbody>${byCampaign.map((r) => `<tr><td><a href="/partner-ads/campaigns/${h(r.campaign_id)}">${h(r.name)}</a></td><td>${h(r.visits)}</td><td>${money(r.pending)}</td><td>${money(r.approved)}</td></tr>`).join("")}</tbody></table>` : `<div class="empty">Nothing earned in this period.</div>`;
  const picker = campaigns.length ? `<form class="filters" method="get" action="/partner-ads/earnings"><input type="hidden" name="range" value="${h(range.id === "custom" ? "30d" : range.id)}" /><div><label for="e-campaign">Campaign</label><select id="e-campaign" name="campaign"><option value="">All campaigns</option>${campaigns.map((c) => `<option value="${h(c.id)}"${campaignId === c.id ? " selected" : ""}>${h(c.name)}</option>`).join("")}</select></div><button class="btn" type="submit">Show</button></form>` : "";
  const facts = card(`<h2>How earnings work for you</h2><p class="muted">New earnings are held for <strong>${h(holdText(holdHours))}</strong> and then become available. ${minMicro > 0 ? `The minimum payout is <strong>${money(minMicro)}</strong> (a payment method can ask for more). ` : ""}Your <a href="/partner-ads/payments">Payments</a> page lists exactly what is needed before a payout.</p>`);
  const scopeNote = campaignId ? `<p class="muted">Showing <strong>${h(picked ? picked.name : "one campaign")}</strong> only. The balances above cover all your campaigns. <a href="${h(earnHref(range, {}))}">Show all campaigns</a></p>` : "";
  return wrap("Earnings", `${KIT_CSS}${CHART_CSS}${LINK_UI_CSS}<h1>Earnings</h1><p class="muted">Every verified visit that earned you money. New earnings are <strong>held</strong> for a short period, then become <strong>available</strong>. When you have enough available, <a href="/partner-ads/payments?tab=request">request a payout</a>. Not sure how it all works? See <a href="/partner-ads/payments">Payments</a>.</p>${nbaStrip(nextStep)}${flash(flashMessage)}
  <div class="kpis"><div class="kpi"><div class="k-label">Pending (held)</div><div class="k-value">${money(balances.pending)}</div></div><div class="kpi"><div class="k-label">Available</div><div class="k-value">${money(balances.available)}</div></div><div class="kpi"><div class="k-label">Requested for payment</div><div class="k-value">${money(balances.in_payout)}</div></div><div class="kpi"><div class="k-label">Paid</div><div class="k-value">${money(balances.paid)}</div></div></div>
  <p class="muted">Balances are as of now. Verified visits are held for a while before they become available. A visit can still be reversed during the hold if it turns out not to be genuine. Request a payout on the <a href="/partner-ads/payments">Payments</a> page.${total < 0 ? " Your balance is negative because of reversals; it is settled against future earnings." : ""}</p>
  ${facts}
  <h2>Period</h2>${picker}${scopeNote}<p class="muted">${h(range.label)}: ${h(range.from)}${range.from === range.to ? "" : ` to ${h(range.to)}`} (UTC).</p>
  ${range.error ? `<div class="flash flash-error">${h(range.error)} Showing ${h(range.label.toLowerCase())} instead.</div>` : ""}
  <nav class="range-bar" aria-label="Earnings period">${chips}</nav>${custom}${kpi}${earningsChart(days)}
  <div class="export-row"><strong>Export:</strong> <span>Earnings per visit: <a href="${h(earnExportHref(range, "earnings", undefined, scope))}">CSV</a> · <a href="${h(earnExportHref(range, "earnings", "xlsx", scope))}">Excel</a></span><span>Balance history (ledger): <a href="${h(earnExportHref(range, "ledger", undefined, scope))}">CSV</a> · <a href="${h(earnExportHref(range, "ledger", "xlsx", scope))}">Excel</a></span><span>Monthly <a href="/partner-ads/statements">statements</a></span></div>
  <h2>By campaign</h2>${campaignTable}
  ${reasons.length ? `<h2>Verified visits that earned nothing</h2><table><tbody>${reasons.map((r) => `<tr><td>${h(whyText(r.reason))}</td><td>${h(r.n)}</td></tr>`).join("")}</tbody></table>` : ""}
  ${ratesHiddenByStaff(rates, ratesText) ? "" : `<h2>Rates</h2>${rates.length ? `<details open><summary>Per verified visit, by country</summary>${ratesByTier(rates, money, ratesText)}</details>` : `<p class="muted">No rates are set yet.</p>`}`}`);
}

export function renderTerms({ versions, flashMessage }) {
  return wrap("Terms", `<h1>Terms</h1><p class="muted">The rules for earning and being paid. You need to accept the current terms before you can request a payout. You can read earlier versions here too, and your acceptance is recorded. Questions? Use <a href="/partner-ads/account?tab=application">your application page</a> to see your details, then contact us.</p>${flash(flashMessage)}${nbaStrip(sectionAction("terms", { total: versions.length, pending: versions.filter((v) => !v.accepted).length }))}${versions.length ? versions.map((v) => `<h2${v === versions.find((x) => !x.accepted) ? ' id="accept-terms"' : ""}>${h(v.title)} ${tag(v.accepted ? "accepted" : "not accepted")}</h2><pre style="white-space:pre-wrap;font:inherit">${h(v.body)}</pre>
    ${v.accepted ? "" : `<form method="post" action="/partner-ads/terms/${h(v.id)}/accept"><label class="check" style="display:flex;gap:8px;font-weight:400"><input type="checkbox" name="agree" required /> I have read and accept these terms.</label><button class="btn" type="submit">Accept</button></form>`}`).join("") : `<p class="muted">There are no terms to accept at the moment.</p>`}`);
}
