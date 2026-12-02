// Partner Ads phase 2: staff pages for sites, banners, reserved domains and campaigns. Plain forms. Data goes through h().
import { renderShell, escapeHtml as h } from "../layout.js";
import { linkUrl, LINK_KIND_LABEL } from "../../adnet/links.js";
import { formatMoney } from "../../adnet/money.js";
import { select } from "./adnet-pickers.js";
import { integrationHealth, HEALTH_LABEL } from "../../adnet/integration-health.js";
import { proofCardHtml } from "./adnet-site-proof-ui.js";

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
const card = (inner) => `<div class="card" style="padding:14px;display:grid;gap:10px;max-width:760px;margin:12px 0">${inner}</div>`;
const MARK = { done: "✓", todo: "○", na: "–" };
const stepList = (steps) => `<ul style="list-style:none;padding:0;margin:0;display:grid;gap:6px">${steps.map((x) => `<li style="display:flex;gap:10px;align-items:baseline"><span aria-hidden="true" style="font-weight:700;color:${x.state === "done" ? "var(--success, #15803d)" : "var(--text-dim)"}">${MARK[x.state]}</span><span><strong>${h(x.label)}</strong>${x.state === "todo" && x.hint ? `<br>${dim(x.hint)}` : ""}</span></li>`).join("")}</ul>`;
/** A value that can be selected in one tap and wraps on a phone instead of running off the screen. */
const copyBox = (v) => `<code style="display:block;padding:10px 12px;border:1px solid var(--border-strong, #cbd5e1);border-radius:8px;overflow-wrap:anywhere;word-break:break-all;user-select:all;-webkit-user-select:all">${h(v)}</code>`;
export const KEY_EXPLAINER = "The key is this site's password to lummet-ads. Every click and page-load the site reports is signed with it, which is how fake traffic is kept out. Each site has its own key. The secret half is stored encrypted and shown once; if one leaks, revoke it and make another.";

export function renderSites(env, admin, { sites, canEdit, flash, platform = [], filter = "", totalSites = 0 }) {
  const form = canEdit ? `<h2>Add a site</h2><form method="post" action="/platform/ads/sites" style="display:flex;gap:8px;flex-wrap:wrap">
    ${platformPicker(platform, "", "Not hosted by Lummet (type name and address)")}<input name="name" placeholder="Name (filled from the Lummet site)" maxlength="80" /><input name="host" placeholder="site.example.com (filled from the Lummet site)" maxlength="253" />
    <button class="btn" type="submit">Add</button></form>` : "";
  return shell(env, admin, "ads-sites", "Sites · Partner Ads", `<h1>Sites</h1>${flashBox(flash)}
    <p style="color:var(--text-dim);max-width:720px">Sites partners can promote. A site must have its owner's consent recorded before it can be approved. Partners only see approved sites.</p>
    <p style="margin:0 0 8px"><a href="/platform/ads/sites/owner-costs">Promotion cost of partner-added sites</a></p>
    <p style="display:flex;gap:12px;flex-wrap:wrap;margin:0 0 8px">${filter ? `<a href="/platform/ads/sites">All sites${totalSites ? ` (${totalSites})` : ""}</a><strong>Needs proof (${sites.length})</strong>` : `<strong>All sites${totalSites ? ` (${totalSites})` : ""}</strong><a href="/platform/ads/sites?filter=needs_proof">Needs proof</a>`}</p>
    ${table(["Site", "Status", "Integration", "Consent", "Setup"], sites.map((s) => [`<a href="/platform/ads/sites/${h(s.id)}"><strong>${h(s.name)}</strong></a><div>${dim(s.host)}</div>${s.owner_name ? `<div>${dim(`Added by partner: ${s.owner_name}`)}</div>` : ""}${s.tenant_id ? "" : `<div>${s.proof_lost_at ? badge("proof lost") : s.proof_verified_at ? badge(`proof: ${s.proof_method || "ok"}`) : dim("ownership not proven")}${Number(s.landings_7d) ? ` ${dim(`${s.landings_7d} landings (7 days)`)}` : ""}</div>`}`, badge(s.status), s.health ? badge(HEALTH_LABEL[s.health]) : dim("—"), s.owner_consent_at ? h(s.owner_consent_at) : "not recorded", `${s.tenant_id ? "Linked to a Lummet site" : "Manual setup"}<div>${dim(`${s.active_keys} active key${Number(s.active_keys) === 1 ? "" : "s"}`)}</div>`]), filter ? "No site is waiting for an ownership proof." : "No sites yet.")}${form}`);
}

export function renderSite(env, admin, { site, integrations, pages, creatives, canEdit, baseUrl, flash, platform = [], connection = null, match = [], lummetSite = null, shared = [], proof = null, staleHours = 24, mergedFrom = [] }) {
  const sid = site.id;
  const approve = proof?.gate ? post(`/platform/ads/sites/${sid}/status`, `${hid("to", "approved")}<input name="override_reason" placeholder="No proof yet: why approve anyway? (10+ characters)" size="38" minlength="10" maxlength="300" aria-label="Reason to approve without proof" />`, "Approve without proof") : post(`/platform/ads/sites/${sid}/status`, hid("to", "approved"), "Approve");
  const statusActions = canEdit ? [site.status !== "approved" ? approve : "", site.status !== "disabled" ? post(`/platform/ads/sites/${sid}/status`, hid("to", "disabled"), "Disable") : ""].join(" ") : "";
  const consent = canEdit ? post(`/platform/ads/sites/${sid}/consent`, `<input name="note" placeholder="Who agreed, and how (at least 5 characters)" size="40" required minlength="5" maxlength="300" />`, "Record owner consent") : "";
  const keys = table(["Key", "Version", "Status", "Health", "Template", "Last seen", ""], integrations.map((i) => [`<code>${h(i.id)}</code>`, `v${i.key_version}`, badge(i.status), badge(HEALTH_LABEL[integrationHealth(i, Date.now(), staleHours)]), h(i.template_version || "—"), h(i.last_seen_at || "never") + (i.last_error ? `<div>${dim(i.last_error)}</div>` : ""), canEdit && i.status === "active" ? post(`/platform/ads/sites/${sid}/integrations/${h(i.id)}/revoke`, "", "Revoke") : ""]), "No keys yet.");
  const pageRows = pages.map((p) => [`<code>${h(p.path)}</code>`, h(p.title), h(p.kind), badge(p.status), canEdit ? post(`/platform/ads/sites/${sid}/pages/${h(p.id)}/status`, hid("status", p.status === "active" ? "hidden" : "active"), p.status === "active" ? "Hide" : "Show") : ""]);
  const sizeText = (n) => (n >= 1024 * 1024 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  const copyState = (c) => (c.has_copy ? `<span class="badge">Downloadable (${h(sizeText(c.image_bytes || 0))})</span>` : `<strong>Not downloadable yet</strong>${c.stored_error ? `<div>${dim(String(c.stored_error).replace(/_/g, " "))}</div>` : ""}`);
  const replaceForm = (c) => `<form method="post" action="/platform/ads/sites/${sid}/creatives/${h(c.id)}/image" enctype="multipart/form-data" style="display:flex;gap:6px;flex-wrap:wrap;align-items:center"><input type="file" name="image_file" accept="image/png,image/jpeg,image/gif,image/webp" aria-label="New picture for ${h(c.name)}" /><button class="btn" type="submit">${c.has_copy ? "Replace picture" : "Upload picture"}</button></form>${c.source === "url" ? post(`/platform/ads/sites/${sid}/creatives/${h(c.id)}/image`, "", "Copy again from address") : ""}`;
  const bannerRows = creatives.map((c) => [h(c.name), `${c.width}×${c.height}`, `<code>${h(c.image_url)}</code><div>${dim(c.source === "upload" ? "uploaded" : "copied from an address")}</div>`, copyState(c), badge(c.status), canEdit ? `${post(`/platform/ads/sites/${sid}/creatives/${h(c.id)}/status`, hid("status", c.status === "active" ? "hidden" : "active"), c.status === "active" ? "Hide" : "Show")}${replaceForm(c)}` : ""]);
  return shell(env, admin, "ads-sites", `${site.name} · Partner Ads`, `<p><a href="/platform/ads/sites">&larr; Sites</a></p><h1>${h(site.name)} ${badge(site.status)}</h1>${flashBox(flash)}
    <p>${h(site.host)}${site.tenant_id ? ` ${dim(`tenant ${site.tenant_id}`)}` : ""}</p>
    <p>Owner consent: ${site.owner_consent_at ? `${h(site.owner_consent_at)} ${dim(site.owner_consent_note || "")}` : "<strong>not recorded</strong>"}</p>
    <p style="display:flex;gap:8px;flex-wrap:wrap">${consent} ${statusActions}</p>
    ${canEdit && site.owner_partner_id ? `<p style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">${dim("Added by a partner in My sites.")} ${post(`/platform/ads/sites/${sid}/takeover`, `<input name="reason" placeholder="Why staff take it over (10+ characters)" size="38" required minlength="10" maxlength="300" aria-label="Reason to take over this site" />`, "Take over from partner")}</p>` : ""}
    ${canEdit && site.owner_partner_id ? `<p style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">${dim("Move it to another approved partner.")} ${post(`/platform/ads/sites/${sid}/transfer`, `<input name="to_partner" placeholder="New owner: partner id or e-mail" size="30" required maxlength="254" aria-label="New owner partner id or e-mail" /><input name="reason" placeholder="Why (10+ characters)" size="30" required minlength="10" maxlength="300" aria-label="Reason to move this site" />`, "Move to partner")}</p>` : ""}
    ${site.merged_into ? `<p><strong>Merged:</strong> ${dim("This site was merged into another site of the same partner and is switched off. Its visits, earnings and links stayed here.")} <a href="/platform/ads/sites/${h(site.merged_into)}">open the site it was merged into</a></p>` : ""}
    ${mergedFrom.length ? `<p>${dim("Merged into this site:")} ${mergedFrom.map((m) => `<a href="/platform/ads/sites/${h(m.id)}">${h(m.host)}</a>`).join(", ")}</p>` : ""}
    ${canEdit && site.owner_partner_id && !site.merged_into ? `<p style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">${dim("Merge this duplicate into another site of the same partner (pages, banners and landing counts move; visits, earnings and links stay).")} ${post(`/platform/ads/sites/${sid}/merge`, `<input name="into" placeholder="Merge into: site id or address" size="30" required maxlength="253" aria-label="Site to merge into" /><input name="reason" placeholder="Why (10+ characters)" size="26" required minlength="10" maxlength="300" aria-label="Reason to merge these sites" />`, "Merge into site")}</p>` : ""}
    ${connection ? card(`<h2 style="margin:0">Connection</h2>${stepList(connection.steps)}${canEdit && connection.canAuto ? post(`/platform/ads/sites/${sid}/connect`, "", site.tenant_id ? "Connect automatically" : `Link ${match[0].name} and connect`) : ""}${connection.next ? "" : `<div class="flash flash-success">Everything is set up.</div>`}`) : ""}
    ${card(`<h2 style="margin:0">Lummet site</h2>${site.tenant_id
      ? `<div><strong>${h(lummetSite ? lummetSite.name : "Linked")}</strong> ${dim(lummetSite ? (lummetSite.host || "no domain yet") : `tenant ${site.tenant_id}`)}</div>${dim("Linked: the key is made and put on this site's Worker for you, and taken off again if you remove the link. No redeploy is needed.")}${shared.length ? `<div class="flash flash-error">${h(shared.map((o) => o.name).join(", "))} is also linked to this Lummet site, so a key would be ambiguous between them.</div>` : ""}${canEdit ? `<div style="display:flex;gap:8px;flex-wrap:wrap">${post(`/platform/ads/sites/${sid}/link`, hid("intent", "remove"), "Remove link")}</div><details><summary>Link to a different Lummet site</summary>${post(`/platform/ads/sites/${sid}/link`, hid("intent", "add") + platformPicker(platform.filter((x) => x.tenant_id !== site.tenant_id), "", "Choose a Lummet site"), "Change link", "margin-top:8px")}</details>` : ""}`
      : `${dim("Not linked. A site hosted by Lummet should be linked so its key is applied automatically. A site hosted elsewhere stays manual: make a key and set it on the site yourself.")}${canEdit ? `${match.length === 1 ? `<div>${h(match[0].name)} ${dim(`(${match[0].host || "same address"}) has the same address.`)}</div>${post(`/platform/ads/sites/${sid}/link`, hid("intent", "add") + hid("tenant_id", match[0].tenant_id), `Link ${match[0].name}`)}` : ""}${platform.length ? post(`/platform/ads/sites/${sid}/link`, hid("intent", "add") + platformPicker(platform, "", "Choose a Lummet site"), "Link site") : dim("No Lummet sites were found to link.")}` : ""}`}`)}
    ${proof ? card(proofCardHtml({ site, proofs: proof.proofs, instr: proof.instr, policy: proof.policy, landing: proof.landing, actionBase: `/platform/ads/sites/${sid}`, canEdit, audience: "staff", tracking: proof.tracking })) : ""}
    ${site.owner_partner_id ? `<p>${dim("Added by a partner who needs promotion:")} <a href="/platform/ads/partners/${h(site.owner_partner_id)}">open the partner</a></p>` : ""}
    <h2>Integration keys</h2><p style="color:var(--text-dim);max-width:720px">${h(KEY_EXPLAINER)} Make a new key before revoking the old one so the site keeps working.</p>${keys}
    ${canEdit ? post(`/platform/ads/sites/${sid}/integrations`, "", site.tenant_id ? "Make a new key (applied automatically)" : "Make a new key (set by hand)") : ""}${baseUrl ? "" : `<p>${dim("Set ads_base_url on the Overview page so the setup commands show the lummet-ads address.")}</p>`}
    <h2>Pages partners can promote</h2>${table(["Path", "Title", "Type", "Status", ""], pageRows, "None yet. Partners can only pick pages listed here.")}
    ${canEdit ? `<form method="post" action="/platform/ads/sites/${sid}/pages" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"><input name="path" placeholder="/news/some-story" required maxlength="200" /><input name="title" placeholder="Title" required maxlength="120" /><select name="kind"><option value="page">page</option><option value="post">post</option></select><button class="btn" type="submit">Add page</button></form>` : ""}
    <h2>Banners</h2><p style="color:var(--text-dim);max-width:720px">Upload the picture (PNG, JPEG, GIF or WebP, up to 1 MB), or paste its address and a copy is made now. Partners always download the copy kept here, so it works even if the other website is down. Leave width and height empty to read them from the picture.</p>${table(["Name", "Size", "Image", "Download", "Status", ""], bannerRows, "None yet.")}
    ${canEdit ? `<form method="post" action="/platform/ads/sites/${sid}/creatives" enctype="multipart/form-data" style="display:grid;gap:8px;margin-top:8px;max-width:640px"><div style="display:flex;gap:8px;flex-wrap:wrap"><input name="name" placeholder="Name" required maxlength="80" /><input name="width" placeholder="Width" size="5" inputmode="numeric" /><input name="height" placeholder="Height" size="5" inputmode="numeric" /><input name="alt" placeholder="Alt text" maxlength="120" /></div><label>Picture file <input type="file" name="image_file" accept="image/png,image/jpeg,image/gif,image/webp" /></label><label>or picture address <input name="image_url" placeholder="https://… image address" maxlength="300" style="width:100%" /></label><div><button class="btn" type="submit">Add banner</button></div></form>` : ""}`);
}

export function renderNewKey(env, admin, { site, integrationId, secret, baseUrl, push = "", applied = false }) {
  const cmd = `# in the site's Worker (the casino-line template):\nwrangler secret put ADS_SECRET        # paste the secret above\nwrangler deploy --var ADS_INTEGRATION_ID:${integrationId} --var ADS_BASE_URL:${baseUrl || "https://<your lummet-ads address>"}`;
  const verdict = site.tenant_id
    ? `<div class="flash ${applied ? "flash-success" : "flash-error"}"><strong>${applied ? "Applied automatically." : "Not applied automatically."}</strong> ${h(push)}</div>`
    : `<div class="flash flash-error"><strong>Manual setup needed.</strong> This site is not linked to a Lummet site, so the key cannot be applied for you. <a href="/platform/ads/sites/${h(site.id)}">Link a Lummet site</a> to have it done automatically next time, or follow the manual steps below.</div>`;
  return shell(env, admin, "ads-sites", "New key · Partner Ads", `<h1>New key for ${h(site.name)}</h1>
    <div class="flash flash-error">Copy the secret now. It is not stored in a readable form and cannot be shown again.</div>
    <p style="max-width:720px;color:var(--text-dim)">${h(KEY_EXPLAINER)}</p>
    <h2>Integration ID</h2>${copyBox(integrationId)}
    <h2>Secret</h2>${copyBox(secret)}
    ${verdict}
    ${applied ? `<p style="color:var(--text-dim)">Nothing more to do: the site already has this key.</p>` : `<details open style="margin:12px 0"><summary><strong>Manual setup (alternative)</strong></summary><p style="color:var(--text-dim)">Needed when the key was not applied automatically, or the site is hosted outside Lummet.</p><pre style="white-space:pre-wrap;overflow-wrap:anywhere;overflow-x:auto">${h(cmd)}</pre></details>`}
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
