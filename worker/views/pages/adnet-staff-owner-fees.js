// Partner Ads staff page: the optional monthly fee for owners of partner-added sites. Plain HTML, every value goes through h().
import { renderShell, escapeHtml as h } from "../layout.js";
import { feeRows, feeTotals } from "../../adnet/site-fees.js";
import { formatMoney } from "../../adnet/money.js";

const dim = (t) => `<span style="color:var(--text-dim);font-size:12px">${h(t)}</span>`;
const flashBox = (f) => (f ? `<div class="flash ${f.type === "error" ? "flash-error" : "flash-success"}">${h(f.message)}</div>` : "");
const badge = (s) => `<span class="role-badge">${h(s)}</span>`;
const form = (action, inner, btn) => `<form method="post" action="${h(action)}" style="display:inline-flex;gap:6px;flex-wrap:wrap;align-items:center">${inner}<button class="btn" type="submit">${h(btn)}</button></form>`;
const hid = (n, v) => `<input type="hidden" name="${h(n)}" value="${h(v)}" />`;

export function renderOwnerFees(env, admin, { period, percent, fees, preview, periods, canCharge, flash }) {
  const list = feeRows(fees), total = feeTotals(list);
  const pickers = [...new Set([period, ...periods.map((p) => p.period)])].slice(0, 24).map((p) => (p === period ? `<strong>${h(p)}</strong>` : `<a href="/platform/ads/sites/owner-fees?period=${h(p)}">${h(p)}</a>`)).join(" · ");
  const off = percent === 0 ? `<p><strong>Fees are off.</strong> ${dim("Set site_fee_percent (Partner Ads > Settings) above 0 to prepare fees. Nothing has been or will be charged while it is 0.")}</p>` : `<p>${dim(`Fee: ${percent}% of what promoters earned on the site in the month. The owner's own earnings and reversed earnings do not count.`)}</p>`;
  const previewBox = percent > 0 && preview.length
    ? `<div class="card" style="padding:14px;max-width:760px;margin:12px 0"><h2 style="margin:0 0 6px">Not prepared yet for ${h(period)}</h2><p>${h(preview.length)} site${preview.length === 1 ? "" : "s"}, ${h(formatMoney(preview.reduce((s, r) => s + r.fee_micro, 0)))} in fees at ${h(percent)}%. Preparing freezes the amounts; nobody is charged until you take each fee.</p>${canCharge ? form("/platform/ads/sites/owner-fees/prepare", hid("period", period), `Prepare ${period}`) : ""}</div>`
    : percent > 0 ? `<p style="color:var(--text-dim)">Nothing left to prepare for ${h(period)}.</p>` : "";
  const rows = list.map((r) => {
    const actions = r.status !== "open" || !canCharge ? dim(r.note || r.settled_at) : `<div style="display:grid;gap:6px">${r.covered ? form(`/platform/ads/sites/owner-fees/${r.id}/charge`, "", "Take from balance") : dim("Balance does not cover it yet")}${form(`/platform/ads/sites/owner-fees/${r.id}/waive`, `<input name="reason" placeholder="Why waive (10+ characters)" size="24" required minlength="10" maxlength="300" aria-label="Reason to waive this fee" />`, "Waive")}</div>`;
    return `<tr><td><a href="/platform/ads/sites/${h(r.site_id)}">${h(r.host)}</a></td><td>${h(r.owner_name || "—")}<div>${dim(r.owner_email)}</div></td><td>${h(r.basis)}</td><td>${h(r.percent)}%</td><td><strong>${h(r.fee)}</strong></td><td>${h(formatMoney(r.owner_available_micro))}</td><td>${badge(r.status)}</td><td>${actions}</td></tr>`;
  }).join("");
  const table = list.length
    ? `<div style="overflow-x:auto"><table><thead><tr><th>Site</th><th>Owner</th><th>Promoter earnings</th><th>Rate</th><th>Fee</th><th>Owner's available balance</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table></div><p><strong>${h(formatMoney(total.all_micro))} in fees</strong> ${dim(`open ${formatMoney(total.open_micro)} · charged ${formatMoney(total.charged_micro)} · waived ${formatMoney(total.waived_micro)}`)}</p>`
    : `<p style="color:var(--text-dim)">No fee has been prepared for ${h(period)}.</p>`;
  return renderShell({ title: "Site fees · Partner Ads", activeKey: "ads-sites", admin, env, bodyHtml: `<h1>Site fees for ${h(period)}</h1>${flashBox(flash)}
    <p style="color:var(--text-dim);max-width:720px">An optional monthly fee for partners who ask to have their own site promoted. It is a percentage of what promoters earned on the site in a finished month. Each fee is taken from the owner's available balance as one entry in their statement, only when the balance covers it (it never takes a balance below zero), or waived with a written reason. Every step is kept in the history.</p>
    ${off}<p style="display:flex;gap:12px;flex-wrap:wrap">${pickers}</p>${previewBox}${table}
    <p style="display:flex;gap:12px;flex-wrap:wrap"><a href="/platform/ads/sites/owner-fees/csv?period=${h(period)}">Download CSV</a> · <a href="/platform/ads/sites/owner-costs">Promotion cost</a> · <a href="/platform/ads/sites">Back to sites</a></p>` });
}
