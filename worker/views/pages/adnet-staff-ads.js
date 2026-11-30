// Partner Ads phase 2: staff pages for sites, banners, reserved domains and campaigns. Plain forms. Data goes through h().
import { renderShell, escapeHtml as h } from "../layout.js";
import { linkUrl, LINK_KIND_LABEL } from "../../adnet/links.js";
import { formatMoney } from "../../adnet/money.js";
import { select } from "./adnet-pickers.js";

const dim = (t) => `<span style="color:var(--text-dim);font-size:12px">${h(t)}</span>`;
const flashBox = (f) => (f ? `<div class="flash ${f.type === "error" ? "flash-error" : "flash-success"}">${h(f.message)}</div>` : "");
const badge = (s) => `<span class="role-badge">${h(s)}</span>`;
const table = (heads, rows, empty) => rows.length
  ? `<div style="overflow-x:auto"><table><thead><tr>${heads.map((x) => `<th>${h(x)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
  : `<p style="color:var(--text-dim)">${h(empty)}</p>`;
const shell = (env, admin, key, title, body) => renderShell({ title, activeKey: key, admin, bodyHtml: body, env });
const post = (action, inner, btn, extra = "") => `<form method="post" action="${h(action)}" style="display:inline-flex;gap:6px;flex-wrap:wrap;align-items:center;${extra}">${inner}<button class="btn" type="submit">${h(btn)}</button></form>`;
const platformPicker = (list, selected, empty) => select("tenant_id", (list || []).map((s) => ({ value: s.tenant_id, label: `${s.name} (${s.host || "no domain yet"})` })), { empty, selected, label: "Lummet site" });
const hid = (n, v) => `<input type="hidden" name="${h(n)}" value="${h(v)}" />`;

export function renderSites(env, admin, { sites, canEdit, flash, platform = [] }) {
  const form = canEdit ? `<h2>Add a site</h2><form method="post" action="/platform/ads/sites" style="display:flex;gap:8px;flex-wrap:wrap">
    ${platformPicker(platform, "", "Not hosted by Lummet (type name and address)")}<input name="name" placeholder="Name (filled from the Lummet site)" maxlength="80" /><input name="host" placeholder="site.example.com (filled from the Lummet site)" maxlength="253" />
    <button class="btn" type="submit">Add</button></form>` : "";
  return shell(env, admin, "ads-sites", "Sites · Partner Ads", `<h1>Sites</h1>${flashBox(flash)}
    <p style="color:var(--text-dim);max-width:720px">Sites partners can promote. A site must have its owner's consent recorded before it can be approved. Partners only see approved sites.</p>
    ${table(["Site", "Status", "Consent", "Active keys"], sites.map((s) => [`<a href="/platform/ads/sites/${h(s.id)}"><strong>${h(s.name)}</strong></a><div>${dim(s.host)}</div>`, badge(s.status), s.owner_consent_at ? h(s.owner_consent_at) : "not recorded", String(s.active_keys)]), "No sites yet.")}${form}`);
}

export function renderSite(env, admin, { site, integrations, pages, creatives, canEdit, baseUrl, flash, platform = [] }) {
  const sid = site.id;
  const statusActions = canEdit ? [site.status !== "approved" ? post(`/platform/ads/sites/${sid}/status`, hid("to", "approved"), "Approve") : "", site.status !== "disabled" ? post(`/platform/ads/sites/${sid}/status`, hid("to", "disabled"), "Disable") : ""].join(" ") : "";
  const consent = canEdit ? post(`/platform/ads/sites/${sid}/consent`, `<input name="note" placeholder="Who agreed, and how (at least 5 characters)" size="40" required minlength="5" maxlength="300" />`, "Record owner consent") : "";
  const keys = table(["Key", "Version", "Status", "Template", "Last seen", ""], integrations.map((i) => [`<code>${h(i.id)}</code>`, `v${i.key_version}`, badge(i.status), h(i.template_version || "—"), h(i.last_seen_at || "never") + (i.last_error ? `<div>${dim(i.last_error)}</div>` : ""), canEdit && i.status === "active" ? post(`/platform/ads/sites/${sid}/integrations/${h(i.id)}/revoke`, "", "Revoke") : ""]), "No keys yet.");
  const pageRows = pages.map((p) => [`<code>${h(p.path)}</code>`, h(p.title), h(p.kind), badge(p.status), canEdit ? post(`/platform/ads/sites/${sid}/pages/${h(p.id)}/status`, hid("status", p.status === "active" ? "hidden" : "active"), p.status === "active" ? "Hide" : "Show") : ""]);
  const bannerRows = creatives.map((c) => [h(c.name), `${c.width}×${c.height}`, `<code>${h(c.image_url)}</code>`, badge(c.status), canEdit ? post(`/platform/ads/sites/${sid}/creatives/${h(c.id)}/status`, hid("status", c.status === "active" ? "hidden" : "active"), c.status === "active" ? "Hide" : "Show") : ""]);
  return shell(env, admin, "ads-sites", `${site.name} · Partner Ads`, `<p><a href="/platform/ads/sites">&larr; Sites</a></p><h1>${h(site.name)} ${badge(site.status)}</h1>${flashBox(flash)}
    <p>${h(site.host)}${site.tenant_id ? ` ${dim(`tenant ${site.tenant_id}`)}` : ""}</p>
    <p>Owner consent: ${site.owner_consent_at ? `${h(site.owner_consent_at)} ${dim(site.owner_consent_note || "")}` : "<strong>not recorded</strong>"}</p>
    <p style="display:flex;gap:8px;flex-wrap:wrap">${consent} ${statusActions}</p>
    ${canEdit ? `<h2>Lummet site</h2><p>${dim("Linked sites receive their ads key automatically on their next deployment.")}</p>${post(`/platform/ads/sites/${sid}/link`, platformPicker(platform, site.tenant_id, "Not linked"), "Save link")}` : ""}
    <h2>Integration keys</h2><p style="color:var(--text-dim);max-width:720px">Each key is shown once, when it is made. Make a new key before revoking the old one so the site keeps working while you update it.</p>${keys}
    ${canEdit ? post(`/platform/ads/sites/${sid}/integrations`, "", "Make a new key") : ""}${baseUrl ? "" : `<p>${dim("Set ads_base_url on the Overview page so the setup commands show the lummet-ads address.")}</p>`}
    <h2>Pages partners can promote</h2>${table(["Path", "Title", "Type", "Status", ""], pageRows, "None yet. Partners can only pick pages listed here.")}
    ${canEdit ? `<form method="post" action="/platform/ads/sites/${sid}/pages" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"><input name="path" placeholder="/news/some-story" required maxlength="200" /><input name="title" placeholder="Title" required maxlength="120" /><select name="kind"><option value="page">page</option><option value="post">post</option></select><button class="btn" type="submit">Add page</button></form>` : ""}
    <h2>Banners</h2>${table(["Name", "Size", "Image", "Status", ""], bannerRows, "None yet.")}
    ${canEdit ? `<form method="post" action="/platform/ads/sites/${sid}/creatives" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"><input name="name" placeholder="Name" required maxlength="80" /><input name="width" placeholder="Width" size="5" required inputmode="numeric" /><input name="height" placeholder="Height" size="5" required inputmode="numeric" /><input name="image_url" placeholder="https://… image address" required maxlength="300" /><input name="alt" placeholder="Alt text" maxlength="120" /><button class="btn" type="submit">Add banner</button></form>` : ""}`);
}

export function renderNewKey(env, admin, { site, integrationId, secret, baseUrl, push = "", applied = false }) {
  const cmd = `# in the site's Worker (the casino-line template):\nwrangler secret put ADS_SECRET        # paste the secret below\nwrangler deploy --var ADS_INTEGRATION_ID:${integrationId} --var ADS_BASE_URL:${baseUrl || "https://<your lummet-ads address>"}`;
  return shell(env, admin, "ads-sites", "New key · Partner Ads", `<h1>New key for ${h(site.name)}</h1>
    <div class="flash flash-error">Copy the secret now. It is not stored in a readable form and cannot be shown again.</div>
    <table><tbody><tr><th>Integration ID</th><td><code>${h(integrationId)}</code></td></tr><tr><th>Secret</th><td><code>${h(secret)}</code></td></tr></tbody></table>
    ${site.tenant_id ? `<div class="flash ${applied ? "flash-success" : "flash-error"}"><strong>${applied ? "Applied automatically." : "Not applied automatically."}</strong> ${h(push)}</div>` : "<p>This site is not linked to a Lummet site, so the key cannot be applied for you. Set it on the site by hand:</p>"}
    ${applied ? "" : `<h2>Set it on the site by hand</h2><pre style="white-space:pre-wrap;overflow-x:auto">${h(cmd)}</pre>`}
    <p><a href="/platform/ads/sites/${h(site.id)}">Back to the site</a></p>`);
}

export function renderDomains(env, admin, { domains, canEdit, flash }) {
  return shell(env, admin, "ads-domains", "Domains · Partner Ads", `<h1>Reserved redirect domains</h1>${flashBox(flash)}
    <p style="color:var(--text-dim);max-width:720px">Short domains used only for tracking links (for example <code>go.example.net/k7Qm2</code>). Each must be a zone in your Cloudflare account with a route to the <code>lummet-ads</code> Worker, never to the control plane. Make it active only after you have tested it.</p>
    ${table(["Domain", "Status", ""], domains.map((d) => [`<strong>${h(d.hostname)}</strong>`, badge(d.status), canEdit ? [d.status !== "active" ? post(`/platform/ads/domains/${h(d.id)}/status`, hid("to", "active"), "Activate") : "", d.status !== "disabled" ? post(`/platform/ads/domains/${h(d.id)}/status`, hid("to", "disabled"), "Disable") : ""].join(" ") : ""]), "None yet.")}
    ${canEdit ? `<form method="post" action="/platform/ads/domains" style="display:flex;gap:8px;margin-top:12px"><input name="hostname" placeholder="go.example.net" required maxlength="253" /><button class="btn" type="submit">Add</button></form>` : ""}`);
}

const CAMPAIGN_STATUSES = ["pending_approval", "active", "paused", "completed", "rejected"];
export function renderCampaigns(env, admin, { rows, total, status, page, pageSize, flash }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const qs = (p) => `?${new URLSearchParams({ ...(status ? { status } : {}), page: String(p) })}`;
  return shell(env, admin, "ads-campaigns", "Campaigns · Partner Ads", `<h1>Campaigns</h1>${flashBox(flash)}
    <form method="get" action="/platform/ads/campaigns" style="display:flex;gap:8px;margin-bottom:12px"><select name="status" aria-label="Status"><option value="">All statuses</option>${CAMPAIGN_STATUSES.map((s) => `<option value="${s}"${s === status ? " selected" : ""}>${s}</option>`).join("")}</select><button class="btn" type="submit">Filter</button></form>
    ${table(["Campaign", "Partner", "Site and page", "Status", "Created"], rows.map((c) => [`<a href="/platform/ads/campaigns/${h(c.id)}"><strong>${h(c.name)}</strong></a>`, h(c.partner_name), `${h(c.site_name)} ${dim(c.page_path)}`, badge(c.status), h(c.created_at)]), "No campaigns.")}
    <p>${total} found · page ${page} of ${pages} ${page > 1 ? `<a href="${qs(page - 1)}">Previous</a>` : ""} ${page < pages ? `<a href="${qs(page + 1)}">Next</a>` : ""}</p>`);
}

const NEXT = { pending_approval: ["approve", "reject"], active: ["pause", "complete"], paused: ["resume", "complete"] };
export function renderCampaign(env, admin, { c, links, counts, visits, canEdit, flash, earned = { pending: 0, approved: 0 }, budgets = [] }) {
  const acts = canEdit ? NEXT[c.status] || [] : [];
  const form = acts.length ? `<h2>Decision</h2><form method="post" action="/platform/ads/campaigns/${h(c.id)}/decision" style="display:grid;gap:8px;max-width:520px"><label>Action <select name="decision">${acts.map((a) => `<option value="${a}">${a}</option>`).join("")}</select></label><label>Reason (shown to the partner; required to reject or pause) <textarea name="reason" maxlength="500" rows="3"></textarea></label><button class="btn" type="submit">Apply</button></form>` : "";
  return shell(env, admin, "ads-campaigns", `${c.name} · Partner Ads`, `<p><a href="/platform/ads/campaigns">&larr; Campaigns</a></p><h1>${h(c.name)} ${badge(c.status)}</h1>${flashBox(flash)}
    ${table(["", ""], [["Partner", `<a href="/platform/ads/partners/${h(c.partner_id)}">${h(c.partner_name)}</a> ${badge(c.partner_status)}`], ["Site", `${h(c.site_name)} ${badge(c.site_status)}`], ["Page", `<code>${h(c.page_path)}</code>`], ["Dates", `${h(c.start_at || "any")} to ${h(c.end_at || "open")} (UTC)`], ["Description", h(c.description || "—")], ["Reason on file", h(c.status_reason || "—")]], "")}
    <h2>Traffic</h2><p>Clicks: <strong>${counts.clicks}</strong> · Reached the page: <strong>${counts.landed}</strong> · Qualified: <strong>${counts.qualified}</strong> · In review: <strong>${counts.in_review}</strong> · Rejected: <strong>${counts.rejected}</strong> </p>
    <p>Earned: <strong>${h(formatMoney(earned.pending + earned.approved))}</strong> (${h(formatMoney(earned.pending))} pending, ${h(formatMoney(earned.approved))} available) · Budget: ${budgets.length ? budgets.map((b) => `${h(b.period)} ${b.cap_micro == null ? "" : h(formatMoney(b.cap_micro))}${b.cap_visits == null ? "" : ` / ${b.cap_visits} visits`}`).join(", ") : "<strong>none</strong> (set one under Finance)"}</p>
    ${table(["Clicked (UTC)", "Status", "Reached page", "Country", "Device", "From", "Flags"], visits.map((v) => [h(v.clicked_at), `${badge(v.status || "new")}${v.reason ? ` ${dim(v.reason)}` : ""}`, h(v.landed_at || "—"), h(v.country || "—"), h(v.device || "—"), h(v.referrer_host || "—"), h(v.flags || "")]), "No clicks yet.")}
    <h2>Links</h2>${table(["Type", "Address"], links.map((l) => [h(LINK_KIND_LABEL[l.kind]), `<code>${h(linkUrl(l, { siteHost: c.site_host, pagePath: c.page_path, domainHost: l.domain_host }))}</code>`]), "The partner has not made links yet.")}
    ${form}`);
}
