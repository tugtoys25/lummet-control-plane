// Partner Ads staff page: what promotion on partner-added sites cost Lummet (read only). Plain HTML, every value goes through h().
import { renderShell, escapeHtml as h } from "../layout.js";
import { COST_DAY_CHOICES } from "../../repositories/adnet-site-owner-tools.js";
import { costRows, costTotals } from "../../adnet/site-owner-costs.js";
import { formatMoney } from "../../adnet/money.js";

const dim = (t) => `<span style="color:var(--text-dim);font-size:12px">${h(t)}</span>`;

export function renderOwnerCosts(env, admin, { rows, days }) {
  const list = costRows(rows), total = costTotals(rows);
  const tabs = COST_DAY_CHOICES.map((d) => (d === days ? `<strong>${d} days</strong>` : `<a href="/platform/ads/sites/owner-costs?days=${d}">${d} days</a>`)).join(" · ");
  const table = list.length
    ? `<div style="overflow-x:auto"><table><thead><tr><th>Site</th><th>Owner</th><th>Paid visits</th><th>Promoter earnings</th></tr></thead><tbody>${list.map((r) => `<tr><td><a href="/platform/ads/sites/${h(r.site_id)}">${h(r.host)}</a></td><td>${h(r.owner_name || "—")}<div>${dim(r.owner_email)}</div></td><td>${h(r.visits)}</td><td>${h(r.amount)}</td></tr>`).join("")}</tbody></table></div><p><strong>Total: ${h(total.visits)} visits, ${h(formatMoney(total.amount_micro))}</strong></p>`
    : `<p style="color:var(--text-dim)">No paid visits landed on a partner-added site in this period.</p>`;
  return renderShell({ title: "Promotion cost · Partner Ads", activeKey: "ads-sites", admin, env, bodyHtml: `<h1>Promotion cost of partner-added sites</h1>
    <p style="color:var(--text-dim);max-width:720px">What promoters earned (pending or released, not reversed) for visits that landed on sites partners added in My sites. Lummet pays it from its budgets today and nobody is charged by this page: use it to decide on a fee or to invoice off-platform. Promoters are never named.</p>
    <p style="display:flex;gap:12px;flex-wrap:wrap">${tabs} · <a href="/platform/ads/sites/owner-costs/csv?days=${h(days)}">Download CSV</a> · <a href="/platform/ads/sites/owner-fees">Site fees</a> · <a href="/platform/ads/sites">Back to sites</a></p>${table}` });
}
