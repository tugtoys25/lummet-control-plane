// Partner Ads phase 2: partner-facing campaign pages. Plain forms. Everything from data goes through h().
import { renderCustomerShell } from "../customer-layout.js";
import { LINK_UI_CSS, sortHead } from "./adnet-partner-link-ui.js";
import { nbaStrip } from "./adnet-partner-nba.js";

const h = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const CSS = `<style>.tag{display:inline-block;padding:2px 10px;border-radius:999px;border:1px solid currentColor;font-size:12px;font-weight:700}.muted{color:var(--text-dim)}.pa{max-width:900px}.pa table{display:block;overflow-x:auto}.pa label{display:block;margin:12px 0 4px}.pa input:not([type=checkbox]):not([type=hidden]),.pa select,.pa textarea{max-width:100%;width:420px}.pa .btn{margin-top:12px}.pa code,.pa textarea.code{word-break:break-all}.pa textarea.code{width:100%}.pa :is(a,button,input,select,textarea,summary):focus-visible{outline:2px solid var(--accent,#3b6ef6);outline-offset:2px}.pa summary{cursor:pointer}@media (pointer:coarse){.pa .btn{padding:10px 16px}.pa .tabs a{padding:8px 14px}}@media (max-width:640px){.pa h1{font-size:22px}.pa input:not([type=checkbox]):not([type=hidden]),.pa select,.pa textarea{width:100%}.pa .hero{padding:16px}}@media (prefers-reduced-motion:reduce){.pa *{transition:none!important;animation:none!important}}</style>`;
const flash = (f) => (f ? `<div class="flash ${f.type === "success" ? "flash-success" : "flash-error"}">${h(f.message)}</div>` : "");
const NAV = [
  { id: "partner-overview", section: "Overview", icon: "layout", items: [{ label: "Overview", href: "/partner-ads", key: "p-home" }, { label: "Notifications", href: "/partner-ads/notifications", key: "p-notifications" }] },
  { id: "partner-promote", section: "Promote", icon: "bolt", items: [{ label: "Campaigns", href: "/partner-ads/campaigns", key: "p-campaigns" }, { label: "Links & banners", href: "/partner-ads/links", key: "p-links" }, { label: "Referrals", href: "/partner-ads/referrals", key: "p-referrals" }] },
  { id: "partner-performance", section: "Performance", icon: "insights", items: [{ label: "Reports", href: "/partner-ads/reports", key: "p-reports" }, { label: "Claims", href: "/partner-ads/claims", key: "p-claims" }] },
  { id: "partner-money", section: "Money", icon: "money", items: [{ label: "Earnings", href: "/partner-ads/earnings", key: "p-earnings" }, { label: "Payments", href: "/partner-ads/payments", key: "p-payments" }] },
  { id: "partner-settings", section: "Settings", icon: "system", items: [{ label: "Account", href: "/partner-ads/account", key: "p-account" }, { label: "Terms", href: "/partner-ads/terms", key: "p-terms" }, { label: "Help center", href: "/partner-ads/help", key: "p-help" }] }
];
const userMenu = `<details class="user-menu" id="user-menu"><summary aria-label="Account menu"><span class="avatar">P</span><span class="who-name">Partner</span></summary><div class="menu-pop"><a href="/partner-ads/account">Account</a><form method="post" action="/partner-ads/logout"><button type="submit">Log out</button></form></div></details>`;
const KEYS = { Referrals: "p-referrals", Help: "p-help", Dashboard: "p-home", Overview: "p-home", Notifications: "p-notifications", Links: "p-links", Reports: "p-reports", Claims: "p-claims", Earnings: "p-earnings", Payments: "p-payments", Payout: "p-payments", Security: "p-payments", Statement: "p-payments", Terms: "p-terms", Account: "p-account" };
/** The same dashboard shell as the customer portal, with the partner's menu. */
const GUIDE_CSS = `<style>.pa .guide{display:flex;gap:14px;align-items:center;justify-content:space-between;flex-wrap:wrap;padding:12px 16px;margin:8px 0 14px;border:1px solid var(--border);border-left:3px solid var(--accent,#3b6ef6);border-radius:var(--radius-md,10px)}.pa .guide p{margin:2px 0 0;color:var(--text-dim);max-width:720px}.pa .guide .acts{display:flex;gap:8px;flex-wrap:wrap}.pa .help-foot{margin:28px 0 8px;padding-top:12px;border-top:1px solid var(--border);color:var(--text-dim);font-size:13px}</style>`;
/** A short "what this page is for" box with next-step buttons. text is trusted markup written in code, never partner data. */
export const guide = (title, text, actions = []) => `${GUIDE_CSS}<section class="guide" aria-label="About this page"><div><strong>${title}</strong><p>${text}</p></div>${actions.length ? `<div class="acts">${actions.map(([href, label, alt]) => `<a class="btn${alt ? " alt" : ""}" href="${href}">${label}</a>`).join("")}</div>` : ""}</section>`;
const HELP_FOOT = `<p class="help-foot">Need help? <a href="/partner-ads/help">Help center</a> · <a href="/partner-ads/claims">Traffic claims</a> · <a href="/partner-ads/terms">Terms</a> · <a href="/partner-ads/notifications">Notifications</a></p>`;
export const wrap = (title, body) => renderCustomerShell({ title, activeKey: KEYS[title] || "p-campaigns", bodyHtml: `${CSS}<div class="pa">${body}${HELP_FOOT}</div>`, portal: { home: "/partner-ads", nav: NAV, userMenu } });
export const tag = (s) => `<span class="tag">${h(s)}</span>`;
export const CAMPAIGN_ERRORS = {
  partner_not_approved: "Your account must be approved first.", site_not_available: "That site is not available.", page_not_available: "Choose one of the listed pages.", name_3_to_80: "Name the campaign (3 to 80 characters).",
  description_too_long: "The description is too long (500 characters at most).", bad_dates: "Use valid dates; the end date cannot be before the start date or in the past.", too_many_open_campaigns: "You have too many open campaigns (20 at most).",
  campaign_not_active: "Links can be made only while the campaign is active.", bad_link_type: "Choose a link type.", domain_not_available: "That domain is not available."
};

export const CAMPAIGN_STATUSES = ["pending_approval", "active", "paused", "completed", "rejected"];
export function renderCampaignList({ campaigns, canCreate, flashMessage, state = { sort: "created", dir: "desc" }, status = "", results = new Map(), total = campaigns.length, nextStep = null }) {
  const keep = status ? { status } : {};
  const filter = `<form class="filters" method="get" action="/partner-ads/campaigns"><div><label for="f-status">Status</label><select id="f-status" name="status"><option value="">All</option>${CAMPAIGN_STATUSES.map((x) => `<option value="${x}"${status === x ? " selected" : ""}>${h(x.replace("_", " "))}</option>`).join("")}</select></div><button class="btn" type="submit">Filter</button></form>`;
  const head = `<tr>${sortHead("Campaign", "name", state, keep)}<th>Site</th>${sortHead("Status", "status", state, keep)}${sortHead("Clicks (30 days)", "clicks", state, keep)}${sortHead("Verified (30 days)", "qualified", state, keep)}</tr>`;
  const rows = campaigns.map((c) => { const r = results.get(c.id) || { clicks: 0, qualified: 0 }; return `<tr><td><a href="/partner-ads/campaigns/${h(c.id)}">${h(c.name)}</a></td><td>${h(c.site_name)}<div style="color:var(--text-dim)">${h(c.page_path)}</div></td><td>${tag(c.status)}</td><td>${r.clicks}</td><td>${r.qualified}</td></tr>`; }).join("");
  return wrap("Campaigns", `${LINK_UI_CSS}<h1>Campaigns</h1>${flash(flashMessage)}${nbaStrip(nextStep)}${guide("What a campaign is", "A campaign tells us which website and page you promote. Staff approve it, then you can make tracking links and banners for it. Results below cover the last 30 days.", canCreate ? [["/partner-ads/campaigns/new", "Start a campaign"], ["/partner-ads/links", "Links &amp; banners", 1]] : [["/partner-ads/help", "How it works", 1]])}
  ${canCreate ? `<p><a href="/partner-ads/campaigns/new">Start a new campaign</a> · <a href="/partner-ads/links">Links &amp; banners</a></p>` : `<p class="muted">You can start campaigns once your account is approved.</p>`}
  ${total ? filter : ""}${campaigns.length ? `<table><thead>${head}</thead><tbody>${rows}</tbody></table>` : total ? `<p class="muted">No campaigns match this filter.</p>` : `<div class="empty"><strong>No campaigns yet.</strong><p class="muted">${canCreate ? "Start your first campaign: choose a website and a page, describe how you will promote it, and staff will review it." : "Once your account is approved you can start your first campaign here."}</p>${canCreate ? `<a class="btn" href="/partner-ads/campaigns/new">Start a campaign</a>` : ""}</div>`}`);
}

export function renderNewCampaign({ sites, site, pages, values = {}, error = null }) {
  const err = error ? `<div class="flash flash-error">${h(CAMPAIGN_ERRORS[error] || error)}</div>` : "";
  if (!site) return wrap("New campaign", `<h1>Start a campaign</h1><p class="muted">Choose the website you will promote.</p>${err}${sites.length ? `<ul>${sites.map((s) => `<li><a href="/partner-ads/campaigns/new?site=${h(s.id)}">${h(s.name)}</a> <span style="color:var(--text-dim)">${h(s.host)}</span></li>`).join("")}</ul>` : `<p class="muted">No websites are open for promotion yet.</p>`}`);
  return wrap("New campaign", `<h1>${h(site.name)}</h1><p class="muted">Choose the page to promote and describe your campaign. Staff review it before it can start.</p>${err}
  <form method="post" action="/partner-ads/campaigns"><input type="hidden" name="site_id" value="${h(site.id)}" />
    <label for="page_id">Page</label><select id="page_id" name="page_id" required>${pages.map((p) => `<option value="${h(p.id)}"${values.page_id === p.id ? " selected" : ""}>${h(p.title)} (${h(p.path)})</option>`).join("")}</select>
    <label for="name">Campaign name</label><input type="text" id="name" name="name" required maxlength="80" value="${h(values.name)}" />
    <label for="description">Description (optional)</label><textarea id="description" name="description" maxlength="500">${h(values.description)}</textarea>
    <label for="start_at">Start date (optional, UTC)</label><input type="date" id="start_at" name="start_at" value="${h(values.start_at)}" />
    <label for="end_at">End date (optional, UTC)</label><input type="date" id="end_at" name="end_at" value="${h(values.end_at)}" />
    <button class="btn" type="submit">Send for approval</button></form>`);
}

// Partner-safe wording: detection rules are not spelled out, so they cannot be tuned against.
const PARTNER_REASON = { repeat_visit: "Repeat visit", country_blocked: "Country not accepted", country_not_allowed: "Country not accepted", unknown_country: "Country not accepted", low_engagement: "Visitor left too soon", staff_rejected: "Rejected after review", no_arrival: "Never reached the page" };
export const partnerReason = (r) => (r === "—" ? "—" : PARTNER_REASON[r] || "Not a genuine visit");
