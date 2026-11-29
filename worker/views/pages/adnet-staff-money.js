// Partner Ads phase 4: staff pages for rates, agreements and finance. Plain forms. Data goes through h().
import { renderShell, escapeHtml as h } from "../layout.js";
import { ADNET_SETTINGS, settingsInGroup } from "../../adnet/config.js";
import { formatMoney } from "../../adnet/money.js";

const dim = (t) => `<span style="color:var(--text-dim);font-size:12px">${h(t)}</span>`;
const flashBox = (f) => (f ? `<div class="flash ${f.type === "error" ? "flash-error" : "flash-success"}">${h(f.message)}</div>` : "");
const badge = (s) => `<span class="role-badge">${h(s)}</span>`;
const table = (heads, rows, empty) => rows.length
  ? `<div style="overflow-x:auto"><table><thead><tr>${heads.map((x) => `<th>${h(x)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
  : `<p style="color:var(--text-dim)">${h(empty)}</p>`;
const shell = (env, admin, key, title, body) => renderShell({ title, activeKey: key, admin, bodyHtml: body, env });
const post = (action, inner, btn) => `<form method="post" action="${h(action)}" style="display:inline-flex;gap:6px;flex-wrap:wrap;align-items:center">${inner}<button class="btn" type="submit">${h(btn)}</button></form>`;
const hid = (n, v) => `<input type="hidden" name="${h(n)}" value="${h(v)}" />`;
const row = "display:flex;gap:8px;flex-wrap:wrap;margin-top:8px";

export function renderRates(env, admin, { tiers, countryTiers, rules, preview, canEdit, flash }) {
  const tierOpts = tiers.map((t) => `<option value="${h(t.id)}">${h(t.name)}</option>`).join("");
  const byTier = tiers.map((t) => [h(t.name), countryTiers.filter((c) => c.tier_id === t.id).map((c) => `<code>${h(c.country)}</code>${canEdit ? post(`/platform/ads/rates/countries/${h(c.country)}/delete`, "", "×") : ""}`).join(" ") || dim("no countries")]);
  const ruleRows = rules.map((r) => [h(r.scope + (r.scope_id ? ` ${r.scope_id.slice(0, 8)}…` : "")), h(r.target_kind + (r.target_value ? ` ${r.target_value}` : "")), `<strong>${h(formatMoney(r.amount_micro))}</strong> ${dim(`${r.amount_micro} micro`)}`, h(`${r.effective_from} → ${r.effective_to || "open"}`), badge(r.status), canEdit && r.status === "active" ? post(`/platform/ads/rates/rules/${h(r.id)}/retire`, "", "Retire") : ""]);
  return shell(env, admin, "ads-rates", "Rates · Partner Ads", `<h1>Rates</h1>${flashBox(flash)}
    <p style="color:var(--text-dim);max-width:780px">The rate for a click is found when the click happens and stored on the visit, so changes never rewrite history. First match wins: campaign override (country, tier, flat), the partner's accepted agreement (country, then tier), global country rate, global tier rate. A country that is in no tier and has no country rate earns nothing, and so does an unknown country. Rates are never edited: retire the old one and add a new one. Amounts are dollars with up to 6 decimals (0.002 is two thousandths of a dollar).</p>
    <h2>Countries in tiers</h2>${table(["Tier", "Countries"], byTier, "")}
    ${canEdit ? `<form method="post" action="/platform/ads/rates/countries" style="${row}"><input name="country" placeholder="US" maxlength="2" size="4" required /><select name="tier_id">${tierOpts}</select><button class="btn" type="submit">Put country in tier</button></form>` : ""}
    <h2>Rate rules</h2>${table(["Scope", "Applies to", "Amount", "In force", "Status", ""], ruleRows, "No rates yet: nothing can earn until a rate exists.")}
    ${canEdit ? `<form method="post" action="/platform/ads/rates/rules" style="${row}"><select name="scope"><option value="global">global</option><option value="agreement">agreement version</option><option value="campaign">campaign</option></select><input name="scope_id" placeholder="Agreement version or campaign id (not for global)" size="34" />
      <select name="kind"><option value="tier">tier</option><option value="country">country</option><option value="flat">flat (campaign only)</option></select><input name="value" placeholder="tier1 / tier2 / tier3, or US" size="14" /><input name="amount" placeholder="Dollars, e.g. 0.01" required size="12" /><input name="from" placeholder="From (YYYY-MM-DD, default today)" size="22" /><input name="to" placeholder="To (optional)" size="14" /><button class="btn" type="submit">Add rate</button></form>` : ""}
    <h2>Check a rate</h2><form method="get" action="/platform/ads/rates" style="${row}"><input name="campaign" placeholder="Campaign id" size="34" /><input name="country" placeholder="Country" maxlength="2" size="4" /><button class="btn" type="submit">Check</button></form>
    ${preview ? `<p>Rate for <code>${h(preview.country)}</code>: <strong>${h(formatMoney(preview.amountMicro))}</strong> ${preview.ruleId !== "none" ? `(rule <code>${h(preview.ruleId)}</code>)` : ""} ${preview.reason ? dim(preview.reason) : ""}</p>` : ""}`);
}

export function renderAgreements(env, admin, { agreements, canEdit, hasStandard, flash }) {
  return shell(env, admin, "ads-agreements", "Agreements · Partner Ads", `<h1>Agreements</h1>${flashBox(flash)}
    <p style="color:var(--text-dim);max-width:780px">The standard terms are shown to every partner. A custom agreement is for one partner and may carry its own rates. A published version is frozen: to change terms, add a new version. Each partner accepts one fixed version. You, not this software, decide what the terms say; have them reviewed (open decision 5).</p>
    ${table(["Agreement", "For", "Latest version"], agreements.map((a) => [`<a href="/platform/ads/agreements/${h(a.id)}"><strong>${h(a.name)}</strong></a>`, a.partner_id ? `${h(a.partner_name || a.partner_id)}` : "everyone (standard terms)", a.latest_version ? `v${a.latest_version}` : "—"]), "None yet.")}
    ${canEdit ? `<form method="post" action="/platform/ads/agreements" style="${row}"><input name="name" placeholder="Name, e.g. Standard partner terms" required maxlength="100" size="34" /><input name="partner_id" placeholder="Partner id (empty = standard terms)" size="34" /><button class="btn" type="submit">Create</button></form>${hasStandard ? dim("A standard agreement already exists; leave the partner id empty only if you have none.") : ""}` : ""}`);
}

export function renderAgreement(env, admin, { agreement, versions, tiers, acceptances, canEdit, flash }) {
  const draftForm = (v) => `<form method="post" action="/platform/ads/agreements/versions/${h(v.id)}/update" style="display:grid;gap:6px;max-width:760px"><input name="title" value="${h(v.title)}" maxlength="150" required /><textarea name="body" rows="10" maxlength="20000" required>${h(v.body)}</textarea><span><button class="btn" type="submit">Save draft</button></span></form>${post(`/platform/ads/agreements/versions/${h(v.id)}/publish`, "", "Publish (freezes it)")}`;
  return shell(env, admin, "ads-agreements", `${agreement.name} · Partner Ads`, `<p><a href="/platform/ads/agreements">&larr; Agreements</a></p><h1>${h(agreement.name)}</h1>${flashBox(flash)}
    ${versions.map((v) => `<h2>Version ${v.version} ${badge(v.status)} ${dim(`${v.accepted_by} accepted`)}</h2><p>${h(v.title)} ${dim(`id ${v.id}`)}</p>${v.status === "draft" ? (canEdit ? draftForm(v) : "") : `<pre style="white-space:pre-wrap;max-width:760px">${h(v.body)}</pre>`}
      ${agreement.partner_id && canEdit ? `<form method="post" action="/platform/ads/rates/agreement-tiers" style="${row}"><input type="hidden" name="version_id" value="${h(v.id)}" /><input name="country" placeholder="Country" maxlength="2" size="4" /><select name="tier_id">${tiers.map((t) => `<option value="${h(t.id)}">${h(t.name)}</option>`).join("")}</select><button class="btn" type="submit">Own tier for a country</button></form>` : ""}
      ${acceptances[v.id]?.length ? table(["Accepted", "Partner"], acceptances[v.id].map((a) => [h(a.accepted_at), `<a href="/platform/ads/partners/${h(a.partner_id)}">${h(a.display_name)}</a>`]), "") : ""}`).join("")}
    ${canEdit ? `<h2>New version</h2><form method="post" action="/platform/ads/agreements/${h(agreement.id)}/versions" style="display:grid;gap:6px;max-width:760px"><input name="title" placeholder="Title" required maxlength="150" /><textarea name="body" rows="8" placeholder="Terms" required maxlength="20000"></textarea><span><button class="btn" type="submit">Save as draft</button></span></form>` : ""}`);
}

export function renderFinance(env, admin, { balances, total, page, pageSize, budgets, settings, canEdit, canSettings, flash }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const sum = (k) => balances.reduce((a, r) => a + Number(r[k]), 0);
  const set = settingsInGroup("money").map((k) => { const d = ADNET_SETTINGS[k]; return [`<code>${h(k)}</code>`, canSettings ? `<form method="post" action="/platform/ads/settings" style="display:flex;gap:6px"><input type="hidden" name="key" value="${h(k)}" /><input name="value" value="${h(settings[k])}" size="8" aria-label="${h(k)}" /><button class="btn" type="submit">Save</button></form>` : h(settings[k]), dim(d.help)]; });
  return shell(env, admin, "ads-finance", "Finance · Partner Ads", `<h1>Finance</h1>${flashBox(flash)}
    <p style="color:var(--text-dim);max-width:780px">Balances are sums of the add-only ledger. Pending is held; Available has been released after the hold. Nothing is paid out yet: payouts arrive in a later release.</p>
    <p>This page: pending <strong>${h(formatMoney(sum("pending")))}</strong> · available <strong>${h(formatMoney(sum("available")))}</strong> · paid <strong>${h(formatMoney(sum("paid")))}</strong></p>
    ${table(["Partner", "Pending", "Available", "In payout", "Paid", ""], balances.map((r) => [`<a href="/platform/ads/partners/${h(r.partner_id)}">${h(r.display_name || r.partner_id)}</a>`, h(formatMoney(r.pending)), h(formatMoney(r.available)), h(formatMoney(r.in_payout)), h(formatMoney(r.paid)), `<a href="/platform/ads/finance/ledger?partner=${h(r.partner_id)}">Ledger</a>`]), "No earnings yet.")}
    <p>${total} partners · page ${page} of ${pages} ${page > 1 ? `<a href="?page=${page - 1}">Previous</a>` : ""} ${page < pages ? `<a href="?page=${page + 1}">Next</a>` : ""} · <a href="/platform/ads/finance/ledger">Whole ledger</a></p>
    ${canEdit ? post("/platform/ads/finance/release", "", "Decide earnings and release due holds now") : ""}
    <h2>Budgets and limits</h2><p style="color:var(--text-dim);max-width:780px">Checked and reserved in the same step as the earning. Pending earnings reserve too; a reversal gives the room back. A visit that would pass a limit earns $0 with the reason. A used-up campaign budget pauses the campaign. Days, weeks (Monday start) and months are UTC. "*" means each site or partner separately.</p>
    ${table(["Scope", "Period", "Money cap", "Visit cap", ""], budgets.map((b) => [`${h(b.scope)} ${b.scope_id === "*" ? "*" : h(b.scope_id.slice(0, 12))}`, h(b.period), b.cap_micro == null ? "—" : h(formatMoney(b.cap_micro)), b.cap_visits == null ? "—" : String(b.cap_visits), canEdit ? post(`/platform/ads/finance/budgets/${h(b.id)}/retire`, "", "Retire") : ""]), "No budgets. With require_campaign_budget on, campaigns cannot be approved without one.")}
    ${canEdit ? `<form method="post" action="/platform/ads/finance/budgets" style="${row}"><select name="scope"><option value="campaign">campaign</option><option value="partner">partner</option><option value="site">site</option><option value="global">global</option></select><input name="scope_id" placeholder="Id, or * for each (not for campaign); global ignores it" size="34" /><select name="period"><option value="total">total</option><option value="day">day</option><option value="week">week</option><option value="month">month</option></select><input name="cap" placeholder="Money cap, dollars" size="14" /><input name="cap_visits" placeholder="Visit cap" size="10" /><button class="btn" type="submit">Add</button></form>` : ""}
    ${canEdit ? `<h2>Reverse a visit's earning</h2><form method="post" action="/platform/ads/finance/reverse" style="${row}"><input name="visit_id" placeholder="Visit id" required size="34" /><input name="reason" placeholder="Reason (at least 5 characters)" required size="34" maxlength="500" /><button class="btn" type="submit">Reverse</button></form>` : ""}
    <h2>Settings</h2>${table(["Setting", "Value", "What it does"], set, "")}`);
}

export function renderLedger(env, admin, { rows, page, hasMore, partnerId }) {
  return shell(env, admin, "ads-finance", "Ledger · Partner Ads", `<p><a href="/platform/ads/finance">&larr; Finance</a></p><h1>Ledger${partnerId ? ` · ${h(partnerId.slice(0, 8))}…` : ""}</h1><p style="color:var(--text-dim)">Add-only. Newest first.</p>
    ${table(["#", "When (UTC)", "Bucket", "Amount", "Kind", "Visit", "Reason"], rows.map((r) => [String(r.id), h(r.at), h(r.bucket), `<strong>${h(formatMoney(r.amount_micro))}</strong>`, h(r.kind), r.visit_id ? `<code>${h(r.visit_id.slice(0, 8))}…</code>` : "", h(r.reason || "")]), "Nothing yet.")}
    <p>Page ${page} ${page > 1 ? `<a href="?${partnerId ? `partner=${h(partnerId)}&` : ""}page=${page - 1}">Newer</a>` : ""} ${hasMore ? `<a href="?${partnerId ? `partner=${h(partnerId)}&` : ""}page=${page + 1}">Older</a>` : ""}</p>`);
}
