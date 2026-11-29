// Partner Ads phase 3: staff pages for the review queue, verification rules (with geography and blocked networks) and traffic reports.
import { renderShell, escapeHtml as h } from "../layout.js";
import { ADNET_SETTINGS, settingsInGroup } from "../../adnet/config.js";

const dim = (t) => `<span style="color:var(--text-dim);font-size:12px">${h(t)}</span>`;
const flashBox = (f) => (f ? `<div class="flash ${f.type === "error" ? "flash-error" : "flash-success"}">${h(f.message)}</div>` : "");
const badge = (s) => `<span class="role-badge">${h(s)}</span>`;
const table = (heads, rows, empty) => rows.length
  ? `<div style="overflow-x:auto"><table><thead><tr>${heads.map((x) => `<th>${h(x)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
  : `<p style="color:var(--text-dim)">${h(empty)}</p>`;
const shell = (env, admin, key, title, body) => renderShell({ title, activeKey: key, admin, bodyHtml: body, env });
const post = (action, inner, btn) => `<form method="post" action="${h(action)}" style="display:inline-flex;gap:6px;flex-wrap:wrap;align-items:center">${inner}<button class="btn" type="submit">${h(btn)}</button></form>`;
const hid = (n, v) => `<input type="hidden" name="${h(n)}" value="${h(v)}" />`;

export const FLAG_HELP = { traffic_spike: "partner clicks jumped", network_cluster: "many visits from one network", identical_behaviour: "visits behaved identically", poor_history: "partner's recent visits mostly rejected", ip_changed: "address changed between click and load" };

export function renderReview(env, admin, { rows, total, page, pageSize, canEdit, flash }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const act = (r) => canEdit ? `<form method="post" action="/platform/ads/review/${h(r.id)}/decision" style="display:grid;gap:4px;min-width:200px"><input name="reason" placeholder="Reason (needed to reject)" maxlength="500" /><span><button class="btn" name="decision" value="approve" type="submit">Qualify</button> <button class="btn" name="decision" value="reject" type="submit">Reject</button></span></form>` : "";
  return shell(env, admin, "ads-review", "Review · Partner Ads", `<h1>Review queue</h1>${flashBox(flash)}
    <p style="color:var(--text-dim);max-width:720px">Visits that passed every automatic rule but tripped a risk flag. Qualify them or reject them; the decision and your reason are kept in the permanent history. Nothing is paid in this phase.</p>
    ${canEdit ? `<form method="post" action="/platform/ads/review/sweep"><button class="btn" type="submit">Finish visits whose time is up now</button></form>` : ""}
    ${table(["When (UTC)", "Partner", "Campaign", "Visit", "Flags", ""], rows.map((r) => [h(r.clicked_at), `<a href="/platform/ads/partners/${h(r.partner_id)}">${h(r.partner_name)}</a>`, `<a href="/platform/ads/campaigns/${h(r.campaign_id)}">${h(r.campaign_name)}</a>`,
      `${h(r.country || "—")} · ${h(r.device || "—")} · AS${h(r.asn ?? "—")}<div>${dim(`${Math.round(r.visible_ms / 1000)}s visible, scroll ${r.scroll_pct}%, ${r.interactions} actions, ${r.pages} page(s)`)}</div>`,
      String(r.flags || "").split(",").filter(Boolean).map((f) => `${badge(f)}<div>${dim(FLAG_HELP[f] || "")}</div>`).join(""), act(r)]), "Nothing waiting.")}
    <p>${total} waiting · page ${page} of ${pages} ${page > 1 ? `<a href="?page=${page - 1}">Previous</a>` : ""} ${page < pages ? `<a href="?page=${page + 1}">Next</a>` : ""}</p>`);
}

export function renderRules(env, admin, { settings, geo, networks, canEdit, flash }) {
  const rows = settingsInGroup("verification").map((k) => { const d = ADNET_SETTINGS[k]; return [`<code>${h(k)}</code>`, canEdit
    ? `<form method="post" action="/platform/ads/settings" style="display:flex;gap:6px"><input type="hidden" name="key" value="${h(k)}" /><input name="value" value="${h(settings[k])}" size="${d.type === "list" ? 28 : 7}" aria-label="${h(k)}" /><button class="btn" type="submit">Save</button></form>` : h(settings[k]), dim(d.help)]; });
  const geoRows = geo.map((g) => [h(g.scope + (g.scope_id ? ` ${g.scope_id}` : "")), badge(g.mode), h(g.kind), `<code>${h(g.value)}</code>`, canEdit ? post(`/platform/ads/rules/geo/${h(g.id)}/delete`, "", "Remove") : ""]);
  const netRows = networks.map((n) => [`AS${h(n.asn)}`, h(n.label), canEdit ? post(`/platform/ads/rules/networks/${h(n.asn)}/delete`, "", "Remove") : ""]);
  return shell(env, admin, "ads-rules", "Rules · Partner Ads", `<h1>Verification rules</h1>${flashBox(flash)}
    <p style="color:var(--text-dim);max-width:760px">A click counts only if the visit passes, in order: it arrived (the page loaded), no hard-reject rule matched, it engaged enough, and no risk flag sent it to review. Every change is written to the permanent history. Detection has limits: browser signals can be faked, and country comes from Cloudflare.</p>
    ${table(["Rule", "Value", "What it does"], rows, "")}
    <h2>Geography</h2><p style="color:var(--text-dim);max-width:760px">A visit must pass the global, the site and the campaign filter. In one scope, any <em>allow</em> rule means only those places; a matching <em>block</em> rule rejects. Visits from an unknown country pass only a scope that has no allow rule.</p>
    ${table(["Scope", "Mode", "Kind", "Value", ""], geoRows, "No geography rules: every country passes.")}
    ${canEdit ? `<form method="post" action="/platform/ads/rules/geo" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"><select name="scope"><option value="global">global</option><option value="site">site</option><option value="campaign">campaign</option></select><input name="scope_id" placeholder="Site or campaign id (not for global)" size="30" /><select name="mode"><option value="allow">allow</option><option value="block">block</option></select><select name="kind"><option value="country">country</option><option value="continent">continent</option></select><input name="value" placeholder="US, or EU / NA / AS / AF / OC / SA / AN" required maxlength="2" size="8" /><button class="btn" type="submit">Add</button></form>` : ""}
    <h2>Blocked networks</h2><p style="color:var(--text-dim);max-width:760px">Visits from these network numbers (ASNs) are rejected: datacenters and proxy or VPN providers. Dependable VPN detection needs an outside data list; maintain this list by hand or from one.</p>
    ${table(["Network", "Label", ""], netRows, "None blocked.")}
    ${canEdit ? `<form method="post" action="/platform/ads/rules/networks" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"><input name="asn" placeholder="ASN, for example 16509" required inputmode="numeric" size="14" /><input name="label" placeholder="Label" required maxlength="80" /><button class="btn" type="submit">Block</button></form>` : ""}`);
}

const num = (n) => String(n);
function reportTable(title, rows, keyLabel, link) {
  return `<h2>${h(title)}</h2>${table([keyLabel, "Clicks", "Reached page", "Qualified", "In review", "Rejected", "Never arrived"], rows.map((r) => [link ? link(r.k) : h(r.k), num(r.clicks), num(r.landed), num(r.qualified), num(r.in_review), num(r.rejected), num(r.abandoned)]), "No visits in this period.")}`;
}
export function renderReports(env, admin, { days, filters, reports, flash }) {
  const f = (k) => h(filters[k] || "");
  return shell(env, admin, "ads-reports", "Reports · Partner Ads", `<h1>Traffic reports</h1>${flashBox(flash)}
    <form method="get" action="/platform/ads/reports" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
      <select name="days" aria-label="Period">${[1, 7, 30, 90].map((d) => `<option value="${d}"${d === days ? " selected" : ""}>Last ${d} day${d === 1 ? "" : "s"}</option>`).join("")}</select>
      <input name="site" placeholder="Site id" value="${f("site")}" size="16" /><input name="partner" placeholder="Partner id" value="${f("partner")}" size="16" /><input name="campaign" placeholder="Campaign id" value="${f("campaign")}" size="16" /><button class="btn" type="submit">Show</button></form>
    <p style="color:var(--text-dim)">Counts only; no money is calculated yet. "Qualified" visits passed every rule. Days are UTC.</p>
    ${reportTable("By day", reports.day, "Day")}${reportTable("By country", reports.country, "Country")}${reportTable("By continent", reports.continent, "Continent")}${reportTable("Why visits were rejected or never counted", reports.reason, "Reason")}${reportTable("By device", reports.device, "Device")}${reportTable("By referring site", reports.referrer, "From")}`);
}
