// Partner Ads: the Overview page (the new home of /partner-ads) and the Notifications page. Server-rendered, no scripts.
// Overview shows only notices the partner has not seen yet; once seen they are found on the Notifications page.
// Everything that comes from data goes through h().
import { wrap, tag } from "./adnet-partner-campaigns.js";
import { renderOverview } from "./adnet-partner-home.js";
import { KIT_CSS, card, chip, emptyState } from "./adnet-ui-kit.js";
import { formatMoney } from "../../adnet/money.js";
import { nbaStrip } from "./adnet-partner-nba.js";
import { sectionAction } from "../../adnet/partner-guidance.js";

const h = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const when = (t) => (t ? `${h(String(t).slice(0, 16))} UTC` : "");

export const OVERVIEW_CSS = `<style>
.pa{max-width:1100px}
.pa .hero{display:flex;gap:16px;align-items:center;justify-content:space-between;flex-wrap:wrap;padding:20px 22px;border:1px solid var(--border);border-radius:var(--radius-md,12px);background:var(--accent-soft,rgba(59,110,246,.07));margin:4px 0 16px}
.pa .hero h1{margin:0 0 4px;font-size:24px}.pa .hero p{margin:4px 0 0}
.pa .hero .cta{display:flex;gap:8px;flex-wrap:wrap}
.pa .btn.alt{background:transparent;color:inherit;border:1px solid var(--border-strong,var(--border))}
.pa .progress{height:8px;border-radius:999px;background:var(--bg-tint,rgba(128,128,128,.18));overflow:hidden;margin:8px 0 12px}.pa .progress span{display:block;height:100%;background:var(--ok,#1f9d55)}
.pa .todo{list-style:none;margin:0;padding:0;display:grid;gap:2px}
.pa .todo li{display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap;padding:10px 0;border-top:1px solid var(--border)}.pa .todo li:first-child{border-top:0}
.pa .todo .t{display:flex;gap:10px;align-items:flex-start;min-width:0;flex:1 1 260px}.pa .todo .dot{flex:0 0 20px;height:20px;border-radius:50%;border:2px solid var(--border-strong,var(--border));margin-top:1px;text-align:center;font-size:12px;line-height:16px;font-weight:800}
.pa .todo .done .dot{background:var(--ok,#1f9d55);border-color:var(--ok,#1f9d55);color:#fff}.pa .todo .done strong{text-decoration:line-through;opacity:.65}
.pa .todo small{display:block;color:var(--text-dim)}
.pa .tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px;margin:10px 0 18px}
.pa .tile{display:flex;flex-direction:column;gap:4px;padding:14px 16px;border:1px solid var(--border);border-radius:var(--radius-md,12px);text-decoration:none;color:inherit;background:var(--surface,transparent)}
.pa .tile:hover,.pa .tile:focus-visible{border-color:var(--accent,#3b6ef6)}.pa .tile strong{font-size:15px}.pa .tile small{color:var(--text-dim)}.pa .tile .go{margin-top:auto;padding-top:6px;font-size:13px;font-weight:700;color:var(--accent,#3b6ef6)}
.pa .how{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin:8px 0}.pa .how div{padding:2px 0}.pa .how b{display:inline-block;width:24px;height:24px;line-height:24px;text-align:center;border-radius:50%;background:var(--accent,#3b6ef6);color:#fff;margin-right:6px;font-size:13px}
.pa .notice{display:flex;gap:12px;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;padding:12px 0;border-top:1px solid var(--border)}.pa .notice:first-child{border-top:0}
.pa .notice.new{border-left:3px solid var(--accent,#3b6ef6);padding-left:12px}.pa .notice .nb{flex:1 1 260px;min-width:0}.pa .notice .nb p{margin:4px 0 0;color:var(--text-dim);overflow-wrap:anywhere}.pa .notice small{color:var(--text-dim)}
.pa .notice form{margin:0}.pa .notice .btn{margin:0;padding:4px 10px;font-size:13px}
.pa .tabs{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0 6px}.pa .tabs a{padding:5px 14px;border:1px solid var(--border);border-radius:999px;font-size:13px;text-decoration:none;color:inherit}.pa .tabs a[aria-current=page]{background:var(--accent,#3b6ef6);border-color:var(--accent,#3b6ef6);color:#fff;font-weight:700}
.pa .pager{display:flex;gap:14px;margin:12px 0}
</style>`;

const STATUS_TEXT = {
  pending: "Your application is waiting for review. You will see the decision here and get a notice when it is made.",
  approved: "Your account is approved. You can start campaigns and make tracking links.",
  rejected: "Your application was not approved.",
  suspended: "Your account is suspended. You cannot start campaigns until staff reactivate it."
};
const STATUS_TONE = { pending: "warn", approved: "ok", rejected: "bad", suspended: "bad" };

/** The getting-started list. Each step is done or not; the first open step becomes the "next best action". */
export function onboardingSteps({ partner, campaigns = [], mfaEnabled, profileCount = 0, termsAccepted = true, clicks = 0 }) {
  const approved = partner.status === "approved";
  return [
    { id: "apply", title: "Send your application", note: "Done. Staff review every application.", done: true },
    { id: "approval", title: "Get approved", note: approved ? "Your account is approved." : "Staff are reviewing your application. You do not need to do anything.", done: approved },
    { id: "terms", title: "Accept the partner terms", note: "Read the terms on offer and accept them. You need this before your first payout.", done: termsAccepted, href: "/partner-ads/terms", cta: "Read the terms", needs: "approved" },
    { id: "campaign", title: "Start your first campaign", note: "Choose a website and a page to promote. Staff approve it, then it goes live.", done: campaigns.length > 0, href: "/partner-ads/campaigns/new", cta: "Start a campaign", needs: "approved" },
    { id: "link", title: "Share your first tracking link", note: "Make a link or banner on an active campaign and put it where your audience will see it.", done: clicks > 0, href: "/partner-ads/links", cta: "Open links & banners", needs: "approved" },
    { id: "security", title: "Protect payouts with two-factor", note: "A code from an authenticator app is asked for before payment details change.", done: !!mfaEnabled, href: "/partner-ads/security", cta: "Turn on two-factor", needs: "approved" },
    { id: "payment", title: "Add payment details", note: "Tell us where to pay you. Details are stored encrypted.", done: profileCount > 0, href: "/partner-ads/payments?tab=methods#add-details", cta: "Add payment details", needs: "approved" }
  ];
}

function checklist(steps, approved) {
  const doneCount = steps.filter((s) => s.done).length;
  const next = steps.find((s) => !s.done && (approved || !s.needs));
  const rows = steps.map((s) => `<li class="${s.done ? "done" : ""}"><div class="t"><span class="dot" aria-hidden="true">${s.done ? "&#10003;" : ""}</span><div><strong>${h(s.title)}</strong><small>${h(s.note)}</small></div></div>${!s.done && s.href && (approved || !s.needs) ? `<a class="btn${next && next.id === s.id ? "" : " alt"}" href="${h(s.href)}">${h(s.cta)}</a>` : s.done ? chip("Done", "ok") : chip(approved ? "To do" : "After approval")}</li>`).join("");
  return { next, html: card(`<div class="pcard-head"><h2>Getting started</h2><span class="muted">${doneCount} of ${steps.length} done</span></div><div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="${steps.length}" aria-valuenow="${doneCount}"><span style="width:${Math.round((doneCount / steps.length) * 100)}%"></span></div><ul class="todo">${rows}</ul>`) };
}

const NOTE_BODY = (n) => (n.body ? `<p>${h(n.body)}</p>` : "");
const KIND = (n) => (n.kind ? `<small>${h(String(n.kind).replace(/[._]/g, " "))}</small>` : "");

function unseenCard(items, total) {
  if (!items.length) return card(`<div class="pcard-head"><h2>Notifications</h2><a href="/partner-ads/notifications">All notifications</a></div><p class="muted" style="margin:8px 0 0">You are up to date. Notices you have seen are kept on the Notifications page.</p>`);
  return card(`<div class="pcard-head"><h2>Notifications <span class="chip info">${total} new</span></h2><form method="post" action="/partner-ads/notifications/read"><input type="hidden" name="back" value="overview" /><button class="btn alt" type="submit">Mark all as seen</button></form></div>
    ${items.map((n) => `<div class="notice new"><div class="nb"><strong>${h(n.title)}</strong>${NOTE_BODY(n)}<small>${when(n.created_at)}</small></div><form method="post" action="/partner-ads/notifications/${h(n.id)}/read"><input type="hidden" name="back" value="overview" /><button class="btn alt" type="submit">Mark as seen</button></form></div>`).join("")}
    ${total > items.length ? `<p class="muted" style="margin:8px 0 0">Showing ${items.length} of ${total}. <a href="/partner-ads/notifications?filter=unread">See all new notifications</a></p>` : ""}
    <p class="muted" style="margin:8px 0 0">Once marked as seen, a notice moves to <a href="/partner-ads/notifications">Notifications</a>.</p>`);
}

function tiles(partner, balances, sitesEnabled = false) {
  const approved = partner.status === "approved";
  const t = [];
  if (approved) {
    if (sitesEnabled) t.push({ href: "/partner-ads/sites", title: "My sites", note: "Add your own website, prove it is yours and get it promoted.", go: "Manage sites" });
    t.push({ href: "/partner-ads/campaigns/new", title: "Start a campaign", note: "Pick a site and a page to promote.", go: "New campaign" });
    t.push({ href: "/partner-ads/links", title: "Links & banners", note: "Copy tracking links, QR codes and banner embed code.", go: "Open" });
    t.push({ href: "/partner-ads/reports", title: "Reports", note: "Clicks, verified visits and countries with date presets and exports.", go: "View reports" });
    t.push({ href: "/partner-ads/payments", title: balances && balances.available > 0 ? `Request ${formatMoney(balances.available)}` : "Payments", note: balances && balances.available > 0 ? "You have money available to pay out." : "Payment details, payouts and statements.", go: "Open payments" });
    t.push({ href: "/partner-ads/claims", title: "Claims", note: "Tell us if real visits were not counted.", go: "Open claims" });
  }
  t.push({ href: "/partner-ads/help", title: "Help center", note: "Short guides, a glossary and answers.", go: "Read guides" });
  t.push({ href: "/partner-ads/account", title: "Your account", note: "Details, channels and password.", go: "Open account" });
  return `<div class="tiles">${t.map((x) => `<a class="tile" href="${h(x.href)}"><strong>${h(x.title)}</strong><small>${h(x.note)}</small><span class="go">${h(x.go)} &rarr;</span></a>`).join("")}</div>`;
}

const HOW = card(`<h3>How Partner Ads works</h3><div class="how"><div><b>1</b><strong>Start a campaign</strong><br><small class="muted">Choose a website and a page. Staff approve it.</small></div><div><b>2</b><strong>Share your link</strong><br><small class="muted">Every visit through your tracking link is counted for you.</small></div><div><b>3</b><strong>Get paid</strong><br><small class="muted">Verified visits are held for a short time, then become available to pay out.</small></div></div>`);

const CAMPAIGN_CHIPS = [["active", "Active", "ok"], ["pending_approval", "Waiting for approval", "info"], ["paused", "Paused", "warn"], ["completed", "Completed", ""], ["rejected", "Not approved", "bad"]];
/** One line of campaign counts, each a filtered link to the campaign list. Nothing for a partner with no campaigns. */
function campaignGlance(campaigns) {
  if (!campaigns.length) return "";
  const chips = CAMPAIGN_CHIPS.map(([st, label, tone]) => [st, label, tone, campaigns.filter((c) => c.status === st).length]).filter((x) => x[3] > 0);
  return card(`<div class="pcard-head"><h2>Your campaigns</h2><a href="/partner-ads/campaigns">All campaigns</a></div><p style="display:flex;gap:8px;flex-wrap:wrap;margin:10px 0 0">${chips.map(([st, label, tone, n]) => `<a href="/partner-ads/campaigns?status=${h(st)}" style="text-decoration:none">${chip(`${label}: ${n}`, tone)}</a>`).join("")}</p>`);
}

export function renderPartnerOverview({ sitesEnabled = false, partner, channels = [], unreadItems = [], unreadTotal = 0, data = null, nextStep = null, hold = "" }) {
  const approved = partner.status === "approved";
  const steps = onboardingSteps({ partner, campaigns: data?.campaigns || [], mfaEnabled: data?.mfaEnabled, profileCount: data?.profileCount || 0, termsAccepted: data ? data.termsAccepted : true, clicks: data?.report?.totals?.clicks || 0 });
  const list = checklist(steps, approved);
  const allDone = steps.every((s) => s.done);
  const reason = partner.status_reason && ["rejected", "suspended"].includes(partner.status) ? `<p><strong>Message from staff:</strong> ${h(partner.status_reason)}</p>` : "";
  const cta = list.next && list.next.href && (approved || !list.next.needs) ? `<a class="btn" href="${h(list.next.href)}">${h(list.next.cta)}</a>` : "";
  const hero = `<section class="hero"><div><h1>Welcome, ${h(partner.display_name)}</h1><p>Status: ${tag(partner.status)} <span class="muted">${h(STATUS_TEXT[partner.status] || "")}</span></p>${reason}${list.next && !allDone ? `<p class="muted">Next step: <strong>${h(list.next.title)}</strong></p>` : ""}</div><div class="cta">${cta}${approved ? `<a class="btn alt" href="/partner-ads/links">Links &amp; banners</a>` : ""}</div></section>`;
  const money = data && data.balances ? renderOverview({ balances: data.balances, report: data.report, byCampaign: data.byCampaign, campaigns: data.campaigns, unread: 0, mfaEnabled: data.mfaEnabled, hold }) : "";
  const application = `<details class="pcard"${approved ? "" : " open"}><summary><strong>Your application</strong> <span class="muted">(details and channels)</span></summary>
    <table><tbody><tr><th>Email</th><td>${h(partner.email)}</td></tr><tr><th>Country</th><td>${h(partner.country)}</td></tr>${partner.business_name ? `<tr><th>Business</th><td>${h(partner.business_name)}</td></tr>` : ""}<tr><th>Submitted</th><td>${h(partner.created_at)}</td></tr></tbody></table>
    <h3>Channels</h3>${channels.length ? `<table><tbody>${channels.map((c) => `<tr><td>${h(c.kind)}</td><td>${h(c.url)}</td><td>${c.audience_size == null ? "" : h(c.audience_size)}</td></tr>`).join("")}</tbody></table>` : `<p class="muted">No channels added.</p>`}
    <p><a href="/partner-ads/account">Edit your details</a> · <a href="/partner-ads/account?tab=channels">Channels</a> · <a href="/partner-ads/account?tab=security">Password &amp; security</a></p></details>`;
  const body = `${KIT_CSS}${OVERVIEW_CSS}${hero}${approved && !list.next ? nbaStrip(nextStep) : ""}${unseenCard(unreadItems, unreadTotal)}${allDone ? "" : list.html}${tiles(partner, data?.balances, sitesEnabled)}${approved ? campaignGlance(data?.campaigns || []) : ""}${money}${approved ? "" : HOW}${application}`;
  return wrap("Overview", body);
}

export function renderNotifications({ partner, items, hasMore, filter, page, unreadTotal, flashMessage }) {
  const flash = flashMessage ? `<div class="flash ${flashMessage.type === "success" ? "flash-success" : "flash-error"}">${h(flashMessage.message)}</div>` : "";
  const tab = (id, label) => `<a href="/partner-ads/notifications${id === "all" ? "" : `?filter=${id}`}"${filter === id ? ' aria-current="page"' : ""}>${label}${id === "unread" && unreadTotal ? ` (${unreadTotal})` : ""}</a>`;
  const back = `<input type="hidden" name="back" value="notifications" />`;
  const list = items.length
    ? items.map((n) => `<div class="notice${n.read_at ? "" : " new"}"><div class="nb"><strong>${h(n.title)}</strong> ${n.read_at ? "" : chip("New", "info")}${NOTE_BODY(n)}<small>${when(n.created_at)}${n.kind ? " · " : ""}${n.kind ? h(String(n.kind).replace(/[._]/g, " ")) : ""}</small></div>${n.read_at ? `<small>Seen ${when(n.read_at)}</small>` : `<form method="post" action="/partner-ads/notifications/${h(n.id)}/read">${back}<button class="btn alt" type="submit">Mark as seen</button></form>`}</div>`).join("")
    : emptyState({ title: filter === "unread" ? "Nothing new" : filter === "read" ? "No seen notices yet" : "No notifications yet", body: filter === "unread" ? "You have seen everything." : "We write here when your application is decided, a campaign changes, a payout moves or staff answer a claim." });
  const pager = page > 0 || hasMore ? `<div class="pager">${page > 0 ? `<a href="/partner-ads/notifications?filter=${h(filter)}&amp;page=${page - 1}">&larr; Newer</a>` : ""}${hasMore ? `<a href="/partner-ads/notifications?filter=${h(filter)}&amp;page=${page + 1}">Older &rarr;</a>` : ""}</div>` : "";
  const pref = card(`<h3>Email notices</h3><p class="muted" style="margin-top:0">We can also email you these notices so you do not need to sign in to see them.</p><form method="post" action="/partner-ads/preferences"><input type="hidden" name="back" value="notifications" /><label for="email_notices">Email me these notices</label><select id="email_notices" name="email_notices"><option value="on">Yes</option><option value="off"${partner.email_notices === "off" ? " selected" : ""}>No</option></select> <button class="btn" type="submit">Save</button></form>`);
  return wrap("Notifications", `${KIT_CSS}${OVERVIEW_CSS}<h1>Notifications</h1>${flash}<p class="muted">Everything we tell you about your account, campaigns, claims and payouts. New notices also show on your <a href="/partner-ads">Overview</a> until you mark them as seen.</p>${nbaStrip(sectionAction("notifications", { unread: unreadTotal, filter }))}
  <div class="pcard-head"><div class="tabs">${tab("all", "All")}${tab("unread", "Unread")}${tab("read", "Seen")}</div>${unreadTotal ? `<form method="post" action="/partner-ads/notifications/read">${back}<button class="btn alt" type="submit">Mark all as seen</button></form>` : ""}</div>
  ${card(list)}${pager}${pref}`);
}
