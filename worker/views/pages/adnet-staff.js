// Partner Ads: staff console pages. Server-rendered, plain forms, no scripts. Everything from data goes through h().
import { CONTACT_LABEL } from "../../adnet/contact.js";
import { renderShell, escapeHtml as h } from "../layout.js";
import { DECISIONS, PARTNER_STATUSES } from "../../adnet/config.js";
import { settingsPanel } from "./adnet-settings-panel.js";

const dim = (t) => `<span style="color:var(--text-dim);font-size:12px">${h(t)}</span>`;
const flashBox = (f) => (f ? `<div class="flash ${f.type === "error" ? "flash-error" : "flash-success"}">${h(f.message)}</div>` : "");
const badge = (s) => `<span class="role-badge">${h(s)}</span>`;
const table = (heads, rows, empty) => rows.length
  ? `<div style="overflow-x:auto"><table><thead><tr>${heads.map((x) => `<th>${h(x)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
  : `<p style="color:var(--text-dim)">${h(empty)}</p>`;
const shell = (env, admin, activeKey, title, body) => renderShell({ title, activeKey, admin, bodyHtml: body, env });

/** The chosen channel as a link staff can tap. Values were normalised when stored; everything is still escaped. */
function contactLink(p) {
  const v = p.contact_value;
  if (!p.contact_channel || !v) return "—";
  const url = p.contact_channel === "email" ? `mailto:${v}` : p.contact_channel === "whatsapp" ? `https://wa.me/${v.replace(/\D/g, "")}`
    : p.contact_channel === "telegram" ? `https://t.me/${v.startsWith("@") ? v.slice(1) : v}` : `tel:${v}`;
  return `${h(CONTACT_LABEL[p.contact_channel] || p.contact_channel)}: <a href="${h(url)}" rel="noopener noreferrer">${h(v)}</a>`;
}

export function renderNotBound(env, admin) {
  return shell(env, admin, "ads-overview", "Partner Ads", `<h1>Partner Ads</h1><div class="flash flash-error">The ADS_DB database is not bound to this Worker, so Partner Ads is switched off. See docs/ADNET_PHASE1.md for the three setup steps.</div>`);
}

export function renderOverview(env, admin, { counts, settings, canEditSettings, flash, unreadAlerts = null }) {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return shell(env, admin, "ads-overview", "Partner Ads", `<h1>Partner Ads</h1>${flashBox(flash)}
    <p style="color:var(--text-dim);max-width:720px">Partner sign-up and approval. Campaigns, tracking links, payments and payouts arrive in later releases. The module ships off: partners reach nothing until <code>module_enabled</code> is on.</p>
    ${unreadAlerts === null ? "" : `<p><a href="/platform/ads/alerts">Alerts</a>${unreadAlerts ? ` <span class="role-badge">${h(unreadAlerts)} unread</span>` : ""}</p>`}
    <h2>Partners (${total})</h2>
    ${table(["Status", "Count"], PARTNER_STATUSES.map((s) => [`<a href="/platform/ads/partners?status=${s}">${h(s)}</a>`, String(counts[s] || 0)]), "")}
    <h2>Settings</h2>${settingsPanel("module", settings, canEditSettings)}
    <p style="color:var(--text-dim)">Every change is written to the permanent history.</p>`);
}

export function renderPartners(env, admin, { rows, total, status, q, page, pageSize, flash }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const qs = (p) => `?${new URLSearchParams({ ...(status ? { status } : {}), ...(q ? { q } : {}), page: String(p) })}`;
  const filters = `<form method="get" action="/platform/ads/partners" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
    <input name="q" value="${h(q)}" placeholder="Search name or email" aria-label="Search" />
    <select name="status" aria-label="Status"><option value="">All statuses</option>${PARTNER_STATUSES.map((s) => `<option value="${s}"${s === status ? " selected" : ""}>${s}</option>`).join("")}</select>
    <button class="btn" type="submit">Filter</button></form>`;
  return shell(env, admin, "ads-partners", "Partners · Partner Ads", `<h1>Partners</h1>${flashBox(flash)}${filters}
    ${table(["Partner", "Country", "Status", "Applied"], rows.map((r) => [`<a href="/platform/ads/partners/${h(r.id)}"><strong>${h(r.display_name)}</strong></a><div>${dim(r.email)}</div>`, h(r.country), badge(r.status), h(r.created_at)]), "No partners match.")}
    <p>${total} found · page ${page} of ${pages} ${page > 1 ? `<a href="${qs(page - 1)}">Previous</a>` : ""} ${page < pages ? `<a href="${qs(page + 1)}">Next</a>` : ""}</p>`);
}

export function renderPartner(env, admin, { partner, channels, history, canDecide, flash }) {
  const actions = Object.entries(DECISIONS).filter(([, d]) => d.from.includes(partner.status));
  const form = canDecide && actions.length ? `<h2>Decision</h2><form method="post" action="/platform/ads/partners/${h(partner.id)}/decision" style="display:grid;gap:8px;max-width:520px">
    <label>Action <select name="decision">${actions.map(([k]) => `<option value="${k}">${k}</option>`).join("")}</select></label>
    <label>Reason (shown to the partner; required to reject, suspend or disable) <textarea name="reason" maxlength="500" rows="3"></textarea></label>
    <button class="btn" type="submit">Apply</button></form>` : canDecide ? `<p style="color:var(--text-dim)">No further action is possible from "${h(partner.status)}".</p>` : "";
  const fact = (k, v) => [h(k), v];
  return shell(env, admin, "ads-partners", `${partner.display_name} · Partner Ads`, `<p><a href="/platform/ads/partners">&larr; Partners</a></p><h1>${h(partner.display_name)} ${badge(partner.status)}</h1>${flashBox(flash)}
    ${table(["", ""], [fact("Email", h(partner.email)), fact("Business", h(partner.business_name || "—")), fact("Country", h(partner.country)), fact("Phone", partner.phone ? `<a href="tel:${h(partner.phone)}">${h(partner.phone)}</a>` : "—"), fact("Preferred contact", contactLink(partner)), fact("Terms accepted", partner.terms_accepted_at ? `${h(partner.terms_accepted_at)} <span style="color:var(--text-dim)">(${h(partner.terms_version)})</span>` : "—"), fact("Applied", h(partner.created_at)), fact("Last sign-in", h(partner.last_login_at || "never")),
      fact("Last decision", partner.decided_at ? `${h(partner.decided_at)} by staff ${h(partner.decided_by)}` : "—"), fact("Reason on file", h(partner.status_reason || "—")), fact("Traffic sources", h(partner.traffic_sources || "—"))], "")}
    <h2>How they will promote</h2><p style="white-space:pre-wrap;max-width:720px">${h(partner.strategy)}</p>
    <h2>Channels</h2>${table(["Type", "Address", "Audience"], channels.map((c) => [h(c.kind), `<code>${h(c.url)}</code>`, c.audience_size == null ? "—" : h(c.audience_size)]), "None.")}
    ${form}
    <h2>History</h2>${table(["When (UTC)", "Who", "Action", "Change", "Reason"], history.map((a) => [h(a.at), h(a.actor_type + (a.actor_id && a.actor_type !== "partner" ? ` ${a.actor_id}` : "")), h(a.action), h(`${a.old_value ?? "—"} → ${a.new_value ?? "—"}`), h(a.reason || "")]), "Nothing yet.")}`);
}

export function renderAudit(env, admin, { rows, page, pageSize, hasMore }) {
  return shell(env, admin, "ads-audit", "History · Partner Ads", `<h1>History</h1><p style="color:var(--text-dim)">Permanent: rows here are never edited or deleted.</p>
    ${table(["#", "When (UTC)", "Who", "Action", "Item", "Change", "Reason"], rows.map((a) => [String(a.id), h(a.at), h(a.actor_type + (a.actor_id && a.actor_type !== "partner" ? ` ${a.actor_id}` : "")), h(a.action), h(`${a.entity_type} ${a.entity_id}`), h(`${a.old_value ?? "—"} → ${a.new_value ?? "—"}`), h(a.reason || "")]), "Nothing yet.")}
    <p>Page ${page} ${page > 1 ? `<a href="?page=${page - 1}">Newer</a>` : ""} ${hasMore ? `<a href="?page=${page + 1}">Older</a>` : ""}</p>`);
}
