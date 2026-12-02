// Partner Ads phase 3: staff pages for the review queue, verification rules (with geography and blocked networks) and traffic reports.
import { pickers } from "./adnet-pickers.js";
import { renderShell, escapeHtml as h } from "../layout.js";
import { HOSTING_NETWORKS, NETWORK_KINDS } from "../../adnet/network-intel.js";
import { settingsPanel } from "./adnet-settings-panel.js";
import { integrationHealth, HEALTH_LABEL } from "../../adnet/integration-health.js";

const dim = (t) => `<span style="color:var(--text-dim);font-size:12px">${h(t)}</span>`;
const flashBox = (f) => (f ? `<div class="flash ${f.type === "error" ? "flash-error" : "flash-success"}">${h(f.message)}</div>` : "");
const badge = (s) => `<span class="role-badge">${h(s)}</span>`;
const table = (heads, rows, empty) => rows.length
  ? `<div style="overflow-x:auto"><table><thead><tr>${heads.map((x) => `<th>${h(x)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
  : `<p style="color:var(--text-dim)">${h(empty)}</p>`;
const shell = (env, admin, key, title, body) => renderShell({ title, activeKey: key, admin, bodyHtml: body, env });
const post = (action, inner, btn) => `<form method="post" action="${h(action)}" style="display:inline-flex;gap:6px;flex-wrap:wrap;align-items:center">${inner}<button class="btn" type="submit">${h(btn)}</button></form>`;
const hid = (n, v) => `<input type="hidden" name="${h(n)}" value="${h(v)}" />`;

export const FLAG_HELP = { browser_reported: "reported by the live snippet in the visitor's browser (site we do not host), not by a signed server report", traffic_spike: "partner clicks jumped", network_cluster: "many visits from one network", identical_behaviour: "visits behaved identically", poor_history: "partner's recent visits mostly rejected", ip_changed: "address changed between click and load" };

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

export function renderRules(env, admin, { settings, geo, networks, canEdit, flash, pick }) {
  const P = pickers(pick);
  const geoRows = geo.map((g) => [h(g.scope + (g.scope_id ? ` ${g.scope_id}` : "")), badge(g.mode), h(g.kind), `<code>${h(g.value)}</code>`, canEdit ? post(`/platform/ads/rules/geo/${h(g.id)}/delete`, "", "Remove") : ""]);
  const netRows = networks.map((n) => [`AS${h(n.asn)}`, h(n.label), badge(n.kind || "blocked"), canEdit ? post(`/platform/ads/rules/networks/${h(n.asn)}/delete`, "", "Remove") : ""]);
  return shell(env, admin, "ads-rules", "Rules · Partner Ads", `<h1>Verification rules</h1>${flashBox(flash)}
    <p style="color:var(--text-dim);max-width:760px">A click counts only if the visit passes, in order: it arrived (the page loaded), no hard-reject rule matched, it engaged enough, and no risk flag sent it to review. Every change is written to the permanent history. Detection has limits: browser signals can be faked, and country comes from Cloudflare.</p>
    ${settingsPanel("verification", settings, canEdit)}
    <h2>Geography</h2><p style="color:var(--text-dim);max-width:760px">A visit must pass the global, the site and the campaign filter. In one scope, any <em>allow</em> rule means only those places; a matching <em>block</em> rule rejects. Visits from an unknown country pass only a scope that has no allow rule.</p>
    ${table(["Scope", "Mode", "Kind", "Value", ""], geoRows, "No geography rules: every country passes.")}
    ${canEdit ? `<form method="post" action="/platform/ads/rules/geo" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">${P.geoScope()}<select name="mode"><option value="allow">allow</option><option value="block">block</option></select>${P.place()}<button class="btn" type="submit">Add</button></form>` : ""}
    <h2>Network lists</h2><p style="color:var(--text-dim);max-width:760px">Lummet already treats the ${Object.keys(HOSTING_NETWORKS).length} cloud and hosting networks below as <em>datacenter</em> (rejected while “Reject datacenter visits” is on). Add networks here with a kind: <em>blocked</em> always rejects; <em>datacenter</em>, <em>vpn</em> and <em>proxy</em> follow their switches above; <em>allowed</em> lifts a built-in entry. Dependable VPN and proxy detection needs an outside IP-data source, which is not connected: only networks you list are caught.</p>
    ${table(["Network", "Label", "Kind", ""], netRows, "No networks listed by staff.")}
    <details style="margin:8px 0"><summary>Built-in hosting networks</summary><p style="color:var(--text-dim)">${Object.entries(HOSTING_NETWORKS).map(([a, l]) => `AS${h(a)} ${h(l)}`).join(" · ")}</p></details>
    ${canEdit ? `<form method="post" action="/platform/ads/rules/networks" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"><input name="asn" placeholder="ASN, for example 16509" required inputmode="numeric" size="14" /><input name="label" placeholder="Label" required maxlength="80" /><select name="kind" aria-label="Kind">${NETWORK_KINDS.map((k) => `<option value="${k}">${k}</option>`).join("")}</select><button class="btn" type="submit">Add</button></form>` : ""}`);
}

const num = (n) => String(n);
function reportTable(title, rows, keyLabel, link) {
  return `<h2>${h(title)}</h2>${table([keyLabel, "Clicks", "Reached page", "Qualified", "In review", "Rejected", "Never arrived"], rows.map((r) => [link ? link(r.k) : h(r.k), num(r.clicks), num(r.landed), num(r.qualified), num(r.in_review), num(r.rejected), num(r.abandoned)]), "No visits in this period.")}`;
}
export function renderReports(env, admin, { days, filters, reports, flash, pick }) {
  const P = pickers(pick);
  const f = (k) => h(filters[k] || "");
  return shell(env, admin, "ads-reports", "Reports · Partner Ads", `<h1>Traffic reports</h1>${flashBox(flash)}
    <form method="get" action="/platform/ads/reports" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
      <select name="days" aria-label="Period">${[1, 7, 30, 90].map((d) => `<option value="${d}"${d === days ? " selected" : ""}>Last ${d} day${d === 1 ? "" : "s"}</option>`).join("")}</select>
      ${P.site("site", { empty: "All sites", selected: filters.site })}${P.partner("partner", { empty: "All partners", selected: filters.partner })}${P.campaign("campaign", { empty: "All campaigns", selected: filters.campaign })}<button class="btn" type="submit">Show</button></form>
    <h2>Download</h2>
    <form method="get" action="/platform/ads/reports/export" style="display:flex;gap:8px;flex-wrap:wrap;align-items:end">
      <label>Period <select name="period"><option value="day">Daily</option><option value="week">Weekly</option><option value="month">Monthly</option><option value="year">Yearly</option></select></label>
      <label>Split by <select name="by"><option value="none">Totals only</option><option value="partner">Partner</option><option value="campaign">Campaign</option><option value="site">Website</option><option value="page">Destination page</option><option value="country">Country</option></select></label>
      <label>From <input type="date" name="from" /></label> <label>To <input type="date" name="to" /></label>
      ${P.site("site", { empty: "All sites" })} ${P.partner("partner", { empty: "All partners" })} ${P.campaign("campaign", { empty: "All campaigns" })}
      <button class="btn" type="submit" name="format" value="csv">CSV</button> <button class="btn" type="submit" name="format" value="xlsx">Excel</button>
    </form>
    <p style="color:var(--text-dim)">Counts only; no money is calculated yet. "Qualified" visits passed every rule. Days are UTC.</p>
    ${reportTable("By day", reports.day, "Day")}${reportTable("By country", reports.country, "Country")}${reportTable("By continent", reports.continent, "Continent")}${reportTable("Why visits were rejected or never counted", reports.reason, "Reason")}${reportTable("By device", reports.device, "Device")}${reportTable("By referring site", reports.referrer, "From")}`);
}

const CLAIM_KIND = { automated_flagged: "Flagged as automated", not_counted: "Not counted", other: "Other" };
const evidenceLinks = (r) => (r.evidence?.length ? `<div>Evidence: ${r.evidence.map((e) => `<a href="/platform/ads/claims/${h(r.id)}/evidence/${h(e.id)}">${h(e.name)}</a>`).join(", ")}</div>` : "");
export function renderClaimsQueue(env, admin, { rows, total, status, page, pageSize, canEdit, flash }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const filter = ["", "open", "upheld", "declined"].map((x) => `<a href="/platform/ads/claims${x ? `?status=${x}` : ""}"${x === status ? ' style="font-weight:700"' : ""}>${x || "all"}</a>`).join(" · ");
  const act = (r) => r.status !== "open" ? dim(`${r.decided_at || ""}`) : canEdit ? `<form method="post" action="/platform/ads/claims/${h(r.id)}/decision" style="display:grid;gap:4px;min-width:260px"><textarea name="note" required minlength="5" maxlength="1000" rows="2" placeholder="Answer for the partner (5 to 1000 characters)"></textarea><label style="display:flex;gap:6px;align-items:center;font-weight:400"><input type="hidden" name="reinstate_form" value="1" /><input type="checkbox" name="reinstate" value="on" checked /> If upheld, count the flagged visits again</label><span><button class="btn" name="decision" value="upheld" type="submit">Uphold</button> <button class="btn" name="decision" value="declined" type="submit">${r.appeal_of ? "Final answer, no change" : "Answer, no change"}</button></span></form>` : "";
  return shell(env, admin, "ads-claims", "Claims · Partner Ads", `<h1>Traffic claims</h1>${flashBox(flash)}
    <p style="color:var(--text-dim);max-width:760px">Partners who think genuine visits were flagged as automated or not counted. Look at the traffic (Reports, Review) and the evidence, and answer once; the partner gets your answer as a notice. <em>Uphold</em> counts again the visits that the automatic checks rejected (low engagement, bot score, automation, prefetch, datacenter, VPN or proxy) inside the claim's dates and campaign, and starts their earnings under the partner's current terms. Policy rejections (repeat visits, Tor, verified crawlers, blocked countries, sources or networks, your own rejections) are never changed by a claim. A declined claim can be appealed once; an appeal's answer is final.</p>
    <p>${filter}</p>
    ${table(["Sent (UTC)", "Partner", "About", "Dates", "Not counted in scope", "Message", "Status / answer"], rows.map((r) => [h(r.created_at), `<a href="/platform/ads/partners/${h(r.partner_id)}">${h(r.partner_name)}</a>`, `${r.appeal_of ? `${badge("appeal")} ` : ""}${h(CLAIM_KIND[r.kind])}${r.campaign_name ? `<div>${dim(r.campaign_name)}</div>` : ""}`, `${h(r.from_day)} to ${h(r.to_day)}<div><a href="/platform/ads/reports?partner=${h(r.partner_id)}">Traffic report</a></div>`, h(r.visits_in_scope), `<div style="max-width:320px;white-space:pre-wrap;overflow-wrap:anywhere">${h(r.message)}</div>${evidenceLinks(r)}`, r.status === "open" ? act(r) : `${badge(r.status)}<div>${h(r.staff_note || "")}</div>${r.status === "upheld" ? `<div>${dim(`${Number(r.reinstated || 0)} visit(s) counted again`)}</div>` : ""}`]), "No claims.")}
    <p>${total} claim(s) · page ${page} of ${pages} ${page > 1 ? `<a href="?page=${page - 1}">Previous</a>` : ""} ${page < pages ? `<a href="?page=${page + 1}">Next</a>` : ""}</p>`);
}

const HEALTH_HINT = { active: "Reported recently, no failed calls.", erroring: "The site says calls to lummet-ads failed.", disconnected: "Has not reported within the window. Visits cannot qualify.", inactive: "No active key has reported yet." };
export function renderHealth(env, admin, { sites, alerts, channels, stale, now, canTest, flash }) {
  const counts = { erroring: 0, disconnected: 0, active: 0, inactive: 0 };
  for (const s of sites) counts[s.health]++;
  const cards = ["erroring", "disconnected", "active", "inactive"].map((k) => `<div class="card" style="padding:12px 16px;min-width:130px"><div style="font-size:26px;font-weight:700">${counts[k]}</div><div>${h(HEALTH_LABEL[k])}</div></div>`).join("");
  const siteRows = sites.map((s) => [`<a id="${h(s.id)}" href="/platform/ads/sites/${h(s.id)}"><strong>${h(s.name)}</strong></a><div>${dim(s.host)}</div>`, `${badge(HEALTH_LABEL[s.health])}<div>${dim(HEALTH_HINT[s.health])}</div>`,
    s.keys.length ? s.keys.map((k) => `v${h(k.key_version)} · ${badge(HEALTH_LABEL[integrationHealth(k, now, stale)])} · template ${h(k.template_version || "—")} · seen ${h(k.last_seen_at || "never")}${k.last_error ? `<div>${dim(`Last error: ${k.last_error}`)}</div>` : ""}`).join("<br>") : dim("No active key")]);
  const chan = (on, label) => `${badge(on ? "on" : "off")} ${h(label)}`;
  const alertRows = alerts.map((a) => [h(a.created_at), badge(a.channel), h(a.kind), a.site_id ? `<a href="/platform/ads/sites/${h(a.site_id)}">${h(a.site_name || a.site_id)}</a>` : "—", dim(a.detail || "")]);
  return shell(env, admin, "ads-health", "Integration health · Partner Ads", `<h1>Integration health</h1>${flashBox(flash)}
    <p style="color:var(--text-dim);max-width:720px">One row per approved site. A site is disconnected when no key has reported for ${h(stale)} hours (change this under Overview). Staff alerts go out once per site, state, channel and day.</p>
    <div style="display:flex;gap:10px;flex-wrap:wrap;margin:12px 0">${cards}</div>
    <h2>Sites</h2>${table(["Site", "State", "Keys"], siteRows, "No approved sites yet.")}
    <h2>Alert channels</h2>
    <p>${chan(channels.slack, "Slack")} · ${chan(channels.webhook, "Webhook")} · ${chan(channels.email > 0, `Email${channels.email ? ` (${channels.email} address${channels.email === 1 ? "" : "es"})` : ""}`)}</p>
    <p style="color:var(--text-dim);max-width:720px">Staff alerts do not depend on the partner email switch. Set the Slack and webhook addresses and the staff email list under Partner Ads > Overview.</p>
    ${canTest ? `<form method="post" action="/platform/ads/health/test"><button class="btn" type="submit">Send a test alert</button></form>` : ""}
    <h2>Recent alerts</h2>${table(["When (UTC)", "Channel", "Kind", "Site", "Detail"], alertRows, "No alerts sent yet.")}`);
}
