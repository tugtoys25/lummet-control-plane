// Partner Ads phase 2: partner-facing campaign pages. Plain forms. Everything from data goes through h().
import { renderAuthShell } from "../layout.js";
import { linkUrl, LINK_KIND_LABEL } from "../../adnet/links.js";
import { formatMoney } from "../../adnet/money.js";

const h = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const CSS = `<style>.auth-card{max-width:720px}.auth-card textarea,.auth-card select,.auth-card input[type=date]{width:100%;padding:11px 14px;font:inherit;color:var(--ink);background:var(--bg);border:1px solid var(--border-strong);border-radius:var(--radius-sm)}.auth-card table{width:100%;border-collapse:collapse;font-size:var(--fs-sm)}.auth-card td,.auth-card th{padding:6px 4px;text-align:left;border-bottom:1px solid var(--border);vertical-align:top}.auth-card .tag{display:inline-block;padding:2px 10px;border-radius:999px;border:1px solid var(--border-strong);font-size:var(--fs-xs);font-weight:700}.auth-card code,.auth-card textarea.code{font-size:12px;word-break:break-all}.auth-card .sm{width:auto;min-height:0;margin:0;padding:6px 14px}</style>`;
const flash = (f) => (f ? `<div class="auth-flash"><div class="flash-${f.type === "success" ? "success" : "error"}">${h(f.message)}</div></div>` : "");
const nav = `<p class="auth-alt" style="text-align:left"><a href="/partner-ads">Account</a><span class="sep">·</span><a href="/partner-ads/campaigns">Campaigns</a><span class="sep">·</span><a href="/partner-ads/reports">Reports</a><span class="sep">·</span><a href="/partner-ads/earnings">Earnings</a><span class="sep">·</span><a href="/partner-ads/terms">Terms</a></p>`;
export const wrap = (title, body) => renderAuthShell({ title, bodyHtml: `${CSS}${nav}${body}` });
export const tag = (s) => `<span class="tag">${h(s)}</span>`;
export const CAMPAIGN_ERRORS = {
  partner_not_approved: "Your account must be approved first.", site_not_available: "That site is not available.", page_not_available: "Choose one of the listed pages.", name_3_to_80: "Name the campaign (3 to 80 characters).",
  description_too_long: "The description is too long (500 characters at most).", bad_dates: "Use valid dates; the end date cannot be before the start date or in the past.", too_many_open_campaigns: "You have too many open campaigns (20 at most).",
  campaign_not_active: "Links can be made only while the campaign is active.", bad_link_type: "Choose a link type.", domain_not_available: "That domain is not available."
};

export function renderCampaignList({ campaigns, canCreate, flashMessage }) {
  return wrap("Campaigns", `<h1>Campaigns</h1>${flash(flashMessage)}
  ${canCreate ? `<p><a href="/partner-ads/campaigns/new">Start a new campaign</a></p>` : `<p class="auth-sub">You can start campaigns once your account is approved.</p>`}
  ${campaigns.length ? `<table><thead><tr><th>Campaign</th><th>Site</th><th>Status</th></tr></thead><tbody>${campaigns.map((c) => `<tr><td><a href="/partner-ads/campaigns/${h(c.id)}">${h(c.name)}</a></td><td>${h(c.site_name)}<div style="color:var(--ink-dim)">${h(c.page_path)}</div></td><td>${tag(c.status)}</td></tr>`).join("")}</tbody></table>` : `<p class="auth-sub">No campaigns yet.</p>`}`);
}

export function renderNewCampaign({ sites, site, pages, values = {}, error = null }) {
  const err = error ? `<div class="auth-flash"><div class="flash-error">${h(CAMPAIGN_ERRORS[error] || error)}</div></div>` : "";
  if (!site) return wrap("New campaign", `<h1>Start a campaign</h1><p class="auth-sub">Choose the website you will promote.</p>${err}${sites.length ? `<ul>${sites.map((s) => `<li><a href="/partner-ads/campaigns/new?site=${h(s.id)}">${h(s.name)}</a> <span style="color:var(--ink-dim)">${h(s.host)}</span></li>`).join("")}</ul>` : `<p class="auth-sub">No websites are open for promotion yet.</p>`}`);
  return wrap("New campaign", `<h1>${h(site.name)}</h1><p class="auth-sub">Choose the page to promote and describe your campaign. Staff review it before it can start.</p>${err}
  <form method="post" action="/partner-ads/campaigns"><input type="hidden" name="site_id" value="${h(site.id)}" />
    <label for="page_id">Page</label><select id="page_id" name="page_id" required>${pages.map((p) => `<option value="${h(p.id)}"${values.page_id === p.id ? " selected" : ""}>${h(p.title)} (${h(p.path)})</option>`).join("")}</select>
    <label for="name">Campaign name</label><input type="text" id="name" name="name" required maxlength="80" value="${h(values.name)}" />
    <label for="description">Description (optional)</label><textarea id="description" name="description" maxlength="500">${h(values.description)}</textarea>
    <label for="start_at">Start date (optional, UTC)</label><input type="date" id="start_at" name="start_at" value="${h(values.start_at)}" />
    <label for="end_at">End date (optional, UTC)</label><input type="date" id="end_at" name="end_at" value="${h(values.end_at)}" />
    <button class="auth-btn" type="submit">Send for approval</button></form>`);
}

export function renderCampaignDetail({ c, links, domains, creatives, counts, canResume, flashMessage, rates = [], earned = { pending: 0, approved: 0 } }) {
  const rows = links.map((l) => ({ l, url: linkUrl(l, { siteHost: c.site_host, pagePath: c.page_path, domainHost: l.domain_host }) }));
  const have = new Set(links.map((l) => `${l.kind}:${l.domain_id}`));
  const makers = c.status === "active" ? [{ kind: "site_long", domain_id: "" }, { kind: "site_short", domain_id: "" }, ...domains.map((d) => ({ kind: "reserved", domain_id: d.id, host: d.hostname }))].filter((o) => !have.has(`${o.kind}:${o.domain_id}`)) : [];
  const preferred = rows.find((r) => r.l.kind === "site_short") || rows[0];
  const embed = (cr) => `<a href="${h(preferred.url)}" rel="sponsored noopener" target="_blank"><img src="${h(cr.image_url)}" width="${cr.width}" height="${cr.height}" alt="${h(cr.alt)}"></a>`;
  const msg = { pending_approval: "Waiting for staff approval.", active: "Active. Your links count visits.", paused: "Paused.", completed: "Completed.", rejected: "Not approved." }[c.status] || "";
  const status = c.status === "active" ? `<form method="post" action="/partner-ads/campaigns/${h(c.id)}/status"><input type="hidden" name="to" value="paused" /><button class="auth-btn sm" type="submit">Pause</button></form>` : c.status === "paused" && canResume ? `<form method="post" action="/partner-ads/campaigns/${h(c.id)}/status"><input type="hidden" name="to" value="active" /><button class="auth-btn sm" type="submit">Resume</button></form>` : "";
  return wrap(c.name, `<h1>${h(c.name)} ${tag(c.status)}</h1>${flash(flashMessage)}<p>${h(msg)}</p>
  ${c.status_reason && ["rejected", "paused"].includes(c.status) ? `<p><strong>Message from staff:</strong> ${h(c.status_reason)}</p>` : ""}${status}
  <table><tbody><tr><th>Site</th><td>${h(c.site_name)} (${h(c.site_host)})</td></tr><tr><th>Page</th><td>${h(c.page_title)} <code>${h(c.page_path)}</code></td></tr><tr><th>Dates</th><td>${h(c.start_at || "any")} to ${h(c.end_at || "open")} (UTC)</td></tr></tbody></table>
  <h2>Results</h2><p>Clicks: <strong>${counts.clicks}</strong> · Reached the page: <strong>${counts.landed}</strong> · Verified visits: <strong>${counts.qualified}</strong> · Under review: <strong>${counts.in_review}</strong> · Not counted: <strong>${counts.rejected}</strong></p><p>Earned on this campaign: <strong>${h(formatMoney(earned.pending + earned.approved))}</strong> <span style="color:var(--ink-dim)">(${h(formatMoney(earned.pending))} pending, ${h(formatMoney(earned.approved))} available) · <a href="/partner-ads/earnings">Earnings</a> · <a href="/partner-ads/reports">Full report</a></span></p>
  ${rates.length ? `<details><summary>What a verified visit earns, by country</summary><table><tbody>${rates.map((r) => `<tr><th>${h(r.country)}</th><td>${h(formatMoney(r.amountMicro))}</td></tr>`).join("")}</tbody></table></details>` : `<p class="auth-sub">No rates are set for this campaign yet.</p>`}
  <h2>Tracking links</h2>
  ${rows.length ? `<table><tbody>${rows.map((r) => `<tr><th>${h(LINK_KIND_LABEL[r.l.kind])}</th><td><code>${h(r.url)}</code></td></tr>`).join("")}</tbody></table>` : `<p class="auth-sub">${c.status === "active" ? "No links yet." : "Links become available when the campaign is active."}</p>`}
  ${makers.map((o) => `<form method="post" action="/partner-ads/campaigns/${h(c.id)}/links" style="display:inline"><input type="hidden" name="kind" value="${h(o.kind)}" /><input type="hidden" name="domain_id" value="${h(o.domain_id)}" /><button class="auth-btn sm" type="submit">Make ${h(o.kind === "reserved" ? `link on ${o.host}` : LINK_KIND_LABEL[o.kind].toLowerCase())}</button></form>`).join(" ")}
  <h2>Banners</h2>${creatives.length && preferred ? creatives.map((cr) => `<div style="margin:12px 0"><strong>${h(cr.name)}</strong> <span style="color:var(--ink-dim)">${cr.width}×${cr.height}</span><div><img src="${h(cr.image_url)}" alt="${h(cr.alt)}" style="max-width:100%;height:auto" /></div><label>Embed code</label><textarea class="code" readonly rows="3">${h(embed(cr))}</textarea></div>`).join("") : `<p class="auth-sub">${creatives.length ? "Make a link first; the embed code uses it." : "No banners for this site yet."}</p>`}`);
}

// Partner-safe wording: detection rules are not spelled out, so they cannot be tuned against.
const PARTNER_REASON = { repeat_visit: "Repeat visit", country_blocked: "Country not accepted", country_not_allowed: "Country not accepted", unknown_country: "Country not accepted", low_engagement: "Visitor left too soon", staff_rejected: "Rejected after review", no_arrival: "Never reached the page" };
export const partnerReason = (r) => (r === "—" ? "—" : PARTNER_REASON[r] || "Not a genuine visit");

export function renderPartnerReports({ days, byDay, byCountry, reasons, totals }) {
  const tbl = (heads, rows) => rows.length ? `<table><thead><tr>${heads.map((x) => `<th>${h(x)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${h(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>` : `<p class="auth-sub">No visits in this period.</p>`;
  const row = (r) => [r.k, r.clicks, r.landed, r.qualified, r.in_review, r.rejected + r.abandoned];
  const heads = ["", "Clicks", "Reached page", "Verified", "Under review", "Not counted"];
  return wrap("Reports", `<h1>Reports</h1><form method="get" action="/partner-ads/reports"><label for="days">Period</label><select id="days" name="days">${[1, 7, 30, 90].map((d) => `<option value="${d}"${d === days ? " selected" : ""}>Last ${d} day${d === 1 ? "" : "s"}</option>`).join("")}</select><button class="auth-btn sm" type="submit">Show</button></form>
  <p>Clicks: <strong>${totals.clicks}</strong> · Verified visits: <strong>${totals.qualified}</strong> · Under review: <strong>${totals.in_review}</strong> · Not counted: <strong>${totals.rejected + totals.abandoned}</strong></p>
  <p class="auth-sub">Counts only; earnings are not calculated yet. Days are UTC.</p>
  <h2>By day</h2>${tbl(["Day", ...heads.slice(1)], byDay.map(row))}<h2>By country</h2>${tbl(["Country", ...heads.slice(1)], byCountry.map(row))}
  <h2>Visits that were not counted</h2>${tbl(["Why", "Visits"], reasons.map((r) => [r.k, r.n]))}`);
}
