// Partner Ads: one campaign, split into tabs (Results, Links, Banners, Settings) instead of one long page. Each tab is a plain link
// (?tab=...), so it works without a script. Every form and POST address is the one the old page used. Detection rules are never named.
// Everything that comes from data goes through h().
import { wrap, tag } from "./adnet-partner-campaigns.js";
import { linkUrl, LINK_KIND_LABEL } from "../../adnet/links.js";
import { formatMoney } from "../../adnet/money.js";
import { LINK_UI_CSS, copyScript, linkCell, qrBlock } from "./adnet-partner-link-ui.js";
import { CHART_CSS, kpiCards, trendChart, fmt } from "./adnet-partner-charts.js";
import { KIT_CSS, card, emptyState } from "./adnet-ui-kit.js";
import { OVERVIEW_CSS } from "./adnet-partner-overview.js";
import { ratesByTier, ratesHiddenByStaff } from "./adnet-partner-rates.js";
import { nbaStrip } from "./adnet-partner-nba.js";

const h = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const flash = (f) => (f ? `<div class="flash ${f.type === "success" ? "flash-success" : "flash-error"}">${h(f.message)}</div>` : "");
export const CAMPAIGN_TABS = ["results", "links", "banners", "settings"];
const LABEL = { results: "Results", links: "Links", banners: "Banners", settings: "Settings" };
const STATUS_TEXT = { pending_approval: "Waiting for staff approval.", active: "Active. Your links count visits.", paused: "Paused. Visits are not counted.", completed: "Completed.", rejected: "Not approved." };
const ZERO = { clicks: 0, landed: 0, qualified: 0, in_review: 0, not_counted: 0 };
const money = (n) => h(formatMoney(n));

/** The tab bar. `count` puts a small number on a tab (links made, banners available). */
export function campaignTabs(id, active, count = {}) {
  const href = (t) => (t === "results" ? `/partner-ads/campaigns/${h(id)}` : `/partner-ads/campaigns/${h(id)}?tab=${t}`);
  return `${OVERVIEW_CSS}<nav class="tabs" aria-label="Campaign sections">${CAMPAIGN_TABS.map((t) => `<a href="${href(t)}"${t === active ? ' aria-current="page"' : ""}>${LABEL[t]}${count[t] ? ` <span class="muted">(${fmt(count[t])})</span>` : ""}</a>`).join("")}</nav>`;
}

const TAB_CSS = `<style>.pa .two-col{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:0 16px}.pa .two-col .pcard{margin:14px 0}</style>`;
const intro = (text) => `<p class="muted">${text}</p>`;

function resultsTab({ c, counts, earned, rates, days, preferred, nextStep, ratesText }) {
  const total = (Number(earned.pending) || 0) + (Number(earned.approved) || 0);
  const kpis = kpiCards([
    { label: "Clicks", value: counts.clicks, delta: false }, { label: "Reached the page", value: counts.landed, delta: false },
    { label: "Verified visits", value: counts.qualified, delta: false }, { label: "Under review", value: counts.in_review, delta: false },
    { label: "Not counted", value: counts.rejected, delta: false }, { label: "Earned", text: formatMoney(total), delta: false }
  ]);
  const earn = card(`<div class="pcard-head"><h2>Earnings on this campaign</h2><a class="btn-small" href="/partner-ads/earnings">Earnings</a></div>
    <p><strong>${money(total)}</strong> <span class="muted">(${money(earned.pending)} pending, ${money(earned.approved)} available)</span></p>
    <p class="muted">Pending money becomes available after the hold time. <a href="/partner-ads/help?topic=earnings">How payouts work</a></p>`);
  const rate = ratesHiddenByStaff(rates, ratesText) ? ""
    : rates.length
    ? card(`<h2>What a verified visit earns</h2><p class="muted">By the visitor's country. Visits from other countries are not counted.</p>${ratesByTier(rates, money, ratesText)}`)
    : card(`<h2>What a verified visit earns</h2><p class="muted">No rates are set for this campaign yet.</p>`);
  const share = preferred ? card(`<div class="pcard-head"><h2>Your link</h2><a class="btn-small" href="/partner-ads/campaigns/${h(c.id)}?tab=links">All links</a></div><p class="muted">Share this where your audience will see it.</p>${linkCell(preferred.url)}`) : "";
  const chart = days ? `<div class="pcard">${trendChart(days, { title: "Last 30 days" })}</div>` : "";
  return `${nbaStrip(nextStep)}${kpis}${chart}<div class="two-col">${share}${earn}</div>${rate}<p class="muted"><a href="/partner-ads/reports?campaign=${h(c.id)}">Full report for this campaign</a> · <a href="/partner-ads/claims">Traffic claims</a></p>`;
}

function linksTab({ c, rows, makers, results }) {
  const body = rows.length
    ? `<div class="tscroll"><table class="dt"><thead><tr><th>Type</th><th>Link</th><th class="num">Clicks (30 days)</th><th class="num">Verified (30 days)</th></tr></thead><tbody>${rows.map((r) => { const x = results.get(r.l.id) || ZERO; return `<tr><td>${h(LINK_KIND_LABEL[r.l.kind] || r.l.kind)}</td><td style="min-width:240px">${linkCell(r.url)}${qrBlock(r.url, r.l.id)}</td><td class="num">${fmt(x.clicks)}</td><td class="num">${fmt(x.qualified)}</td></tr>`; }).join("")}</tbody></table></div>`
    : emptyState({ title: c.status === "active" ? "No links yet." : "Links are not available yet.", body: c.status === "active" ? "Choose a link type below. Each one has its own address, QR code and results." : "Links become available once the campaign is active." });
  const forms = makers.length
    ? card(`<h2>${rows.length ? "Add another link" : "Make a link"}</h2><p class="muted">Different links for different places you post show you what works. A short link is easiest to share; a long link keeps the full page address.</p>${makers.map((o) => `<form method="post" action="/partner-ads/campaigns/${h(c.id)}/links" style="display:inline"><input type="hidden" name="kind" value="${h(o.kind)}" /><input type="hidden" name="domain_id" value="${h(o.domain_id)}" /><button class="btn" type="submit">Make ${h(o.kind === "reserved" ? `link on ${o.host}` : LINK_KIND_LABEL[o.kind].toLowerCase())}</button></form>`).join(" ")}`)
    : "";
  return `${intro("Tracking links for this campaign. Every visit through one is counted here. <a href=\"/partner-ads/links\">See links from all campaigns</a>.")}<h2>Tracking links</h2>${body}${forms}`;
}

function bannersTab({ c, creatives, preferred }) {
  const embed = (cr) => `<a href="${h(preferred.url)}" rel="sponsored noopener" target="_blank"><img src="${h(cr.image_url)}" width="${cr.width}" height="${cr.height}" alt="${h(cr.alt)}"></a>`;
  if (!creatives.length) return `${intro("Ready-made banners for your website or newsletter.")}${emptyState({ title: "No banners for this site yet.", body: "When staff add banners for this website they appear here with an embed code." })}`;
  if (!preferred) return `${intro("Ready-made banners for your website or newsletter.")}${emptyState({ title: "Make a link first.", body: "The embed code of a banner uses your tracking link, so visits are counted.", action: `<a class="btn" href="/partner-ads/campaigns/${h(c.id)}?tab=links">Go to Links</a>` })}`;
  return `${intro("Paste the embed code into your page. The banner links to your short tracking link, so every click is counted.")}${creatives.map((cr) => `<div class="banner"><img src="${h(cr.image_url)}" alt="${h(cr.alt)}" width="${Math.min(cr.width, 320)}" loading="lazy" /><div class="b-info"><strong>${h(cr.name)}</strong> <span class="muted">${cr.width}×${cr.height}</span><div class="b-actions"><a class="btn-small" href="/partner-ads/campaigns/${h(c.id)}/banners/${h(cr.id)}/image">Download image</a><a class="btn-small" href="/partner-ads/campaigns/${h(c.id)}/banners/${h(cr.id)}/embed.html">Download embed code (.html)</a><button type="button" class="btn-copy" data-copy="${h(embed(cr))}">Copy embed code</button></div><label for="emb-${h(cr.id)}">Embed code</label><textarea id="emb-${h(cr.id)}" class="code" readonly rows="3">${h(embed(cr))}</textarea></div></div>`).join("")}`;
}

function settingsTab({ c, canResume }) {
  const act = c.status === "active"
    ? `<form method="post" action="/partner-ads/campaigns/${h(c.id)}/status"><input type="hidden" name="to" value="paused" /><button class="btn" type="submit">Pause campaign</button></form><p class="muted">While paused your links do not count visits. You can resume whenever you like.</p>`
    : c.status === "paused" && canResume
      ? `<form method="post" action="/partner-ads/campaigns/${h(c.id)}/status"><input type="hidden" name="to" value="active" /><button class="btn" type="submit">Resume campaign</button></form>`
      : c.status === "paused" ? `<p class="muted">This pause was set by staff or by a budget limit, so only they can lift it.</p>` : `<p class="muted">Nothing to change while the campaign is ${h(String(c.status).replace("_", " "))}.</p>`;
  const reason = c.status_reason && ["rejected", "paused"].includes(c.status) ? `<div class="flash flash-error"><strong>Message from staff:</strong> ${h(c.status_reason)}</div>` : "";
  return `${intro("What this campaign promotes, and how to pause or resume it.")}${reason}
  ${card(`<h2>Details</h2><table><tbody><tr><th>Status</th><td>${tag(c.status)} <span class="muted">${h(STATUS_TEXT[c.status] || "")}</span></td></tr><tr><th>Site</th><td>${h(c.site_name)} (${h(c.site_host)})</td></tr><tr><th>Page</th><td>${h(c.page_title)} <code>${h(c.page_path)}</code></td></tr><tr><th>Dates</th><td>${h(c.start_at || "any")} to ${h(c.end_at || "open")} (UTC)</td></tr>${c.description ? `<tr><th>Description</th><td>${h(c.description)}</td></tr>` : ""}</tbody></table>`)}
  ${card(`<h2>Pause or resume</h2>${act}`)}
  <p class="muted"><a href="/partner-ads/campaigns/new">Start another campaign</a> · <a href="/partner-ads/campaigns">All campaigns</a> · <a href="/partner-ads/help?topic=campaigns">Help with campaigns</a></p>`;
}

/**
 * tab: one of CAMPAIGN_TABS. links: rows of the campaign's links. domains: reserved domains that can still get a link. creatives: the
 * site's active banners. days: the 30-day daily rows for the chart (Results only). linkResults: Map of link id to 30-day results.
 */
export function renderCampaignDetail({ c, tab = "results", links = [], domains = [], creatives = [], counts, canResume, flashMessage, rates = [], earned = { pending: 0, approved: 0 }, days = null, linkResults = new Map(), nextStep = null, ratesText = null }) {
  const active = CAMPAIGN_TABS.includes(tab) ? tab : "results";
  const rows = links.map((l) => ({ l, url: linkUrl(l, { siteHost: c.site_host, pagePath: c.page_path, domainHost: l.domain_host }) }));
  const have = new Set(links.map((l) => `${l.kind}:${l.domain_id}`));
  const makers = c.status === "active" && c.site_status === "approved" ? [{ kind: "site_long", domain_id: "" }, { kind: "site_short", domain_id: "" }, ...domains.map((d) => ({ kind: "reserved", domain_id: d.id, host: d.hostname }))].filter((o) => !have.has(`${o.kind}:${o.domain_id}`)) : [];
  const preferred = rows.find((r) => r.l.kind === "site_short") || rows[0];
  const part = { results: () => resultsTab({ c, counts, earned, rates, days, preferred, nextStep, ratesText }), links: () => linksTab({ c, rows, makers, results: linkResults }), banners: () => bannersTab({ c, creatives, preferred }), settings: () => settingsTab({ c, canResume }) }[active]();
  return wrap(c.name, `${KIT_CSS}${CHART_CSS}${LINK_UI_CSS}${TAB_CSS}${copyScript()}<p class="muted"><a href="/partner-ads/campaigns">&larr; All campaigns</a></p><h1>${h(c.name)} ${tag(c.status)}</h1>${flash(flashMessage)}<p>${h(STATUS_TEXT[c.status] || "")}</p>${campaignTabs(c.id, active, { links: rows.length, banners: preferred ? creatives.length : 0 })}${part}`);
}
