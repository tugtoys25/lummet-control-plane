// Partner Ads: the Links & Banners page. Every tracking link the partner has (clickable, copyable, with a QR code and its own
// results for the chosen period), and the banners they can use, with downloads. Detection rules are never named.
import { wrap, guide } from "./adnet-partner-campaigns.js";
import { PRESETS } from "../../adnet/date-range.js";
import { LINK_KIND_LABEL } from "../../adnet/links.js";
import { fmt, CHART_CSS } from "./adnet-partner-charts.js";
import { LINK_UI_CSS, copyScript, linkCell, qrBlock, sortHead } from "./adnet-partner-link-ui.js";
import { KIT_CSS, emptyState } from "./adnet-ui-kit.js";
import { nbaStrip } from "./adnet-partner-nba.js";

const h = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export const bannerEmbed = (cr, url) => `<a href="${h(url)}" rel="sponsored noopener" target="_blank"><img src="${h(cr.image_url)}" width="${cr.width}" height="${cr.height}" alt="${h(cr.alt)}"></a>`;
const CAMPAIGN_NOTE = { pending_approval: "Waiting for approval", paused: "Paused: visits are not counted", completed: "Completed", rejected: "Not approved" };

function toolbar(range, filters, campaigns) {
  const keep = { ...(filters.campaign ? { campaign: filters.campaign } : {}), ...(filters.kind ? { kind: filters.kind } : {}) };
  const chips = PRESETS.map((p) => `<a href="?${h(new URLSearchParams({ range: p.id, ...keep }).toString())}"${p.id === range.id ? ' aria-current="true"' : ""}>${h(p.label)}</a>`).join("");
  return `<nav class="range-bar" aria-label="Period for the results">${chips}</nav>
  <form class="filters" method="get" action="/partner-ads/links"><input type="hidden" name="range" value="${h(range.id === "custom" ? "30d" : range.id)}" />
    <div><label for="f-campaign">Campaign</label><select id="f-campaign" name="campaign"><option value="">All campaigns</option>${campaigns.map((c) => `<option value="${h(c.id)}"${filters.campaign === c.id ? " selected" : ""}>${h(c.name)}</option>`).join("")}</select></div>
    <div><label for="f-kind">Link type</label><select id="f-kind" name="kind"><option value="">All types</option>${Object.entries(LINK_KIND_LABEL).map(([k, v]) => `<option value="${k}"${filters.kind === k ? " selected" : ""}>${h(v)}</option>`).join("")}</select></div>
    <button class="btn" type="submit">Filter</button></form>`;
}

const SHORT_KIND = { site_long: "Long", site_short: "Short", reserved: "Reserved domain" };
export function renderPartnerLinks({ range, rows, state, filters, campaigns, banners, total, nextStep = null }) {
  const keep = { range: range.id === "custom" ? "30d" : range.id, ...(filters.campaign ? { campaign: filters.campaign } : {}), ...(filters.kind ? { kind: filters.kind } : {}) };
  const head = `<tr>${sortHead("Campaign", "campaign", state, keep)}${sortHead("Type", "kind", state, keep)}<th>Link</th>${sortHead("Clicks", "clicks", state, keep)}${sortHead("Verified", "qualified", state, keep)}${sortHead("Under review", "in_review", state, keep)}${sortHead("Not counted", "not_counted", state, keep)}${sortHead("Made", "created", state, keep)}</tr>`;
  const body = rows.map((l) => `<tr><td><a href="/partner-ads/campaigns/${h(l.campaign_id)}">${h(l.campaign_name)}</a><div class="muted">${h(l.site_name)}</div>${CAMPAIGN_NOTE[l.campaign_status] ? `<div class="muted">${h(CAMPAIGN_NOTE[l.campaign_status])}</div>` : ""}</td>
    <td>${h(SHORT_KIND[l.kind] || l.kind)}</td><td style="min-width:240px">${linkCell(l.url)}${qrBlock(l.url, l.id)}</td>
    <td>${fmt(l.res.clicks)}</td><td>${fmt(l.res.qualified)}</td><td>${fmt(l.res.in_review)}</td><td>${fmt(l.res.not_counted)}</td><td>${h(String(l.created_at || "").slice(0, 10))}</td></tr>`).join("");
  const links = rows.length
    ? `<table><thead>${head}</thead><tbody>${body}</tbody></table>`
    : total ? emptyState({ title: "No links match these filters.", body: "Clear a filter to see more.", action: `<a class="btn" href="/partner-ads/links">Show all links</a>` }) : emptyState({ title: "No links yet.", body: "Open an active campaign and make a link. It appears here with its QR code and its own results.", action: `<a class="btn" href="/partner-ads/campaigns">Open campaigns</a>` });
  const bannerHtml = banners.length ? banners.map((g) => `<h3>${h(g.campaign_name)} <span class="muted">${h(g.site_name)}</span></h3>${g.creatives.map((cr) => `<div class="banner"><img src="${h(cr.image_url)}" alt="${h(cr.alt)}" width="${Math.min(cr.width, 320)}" loading="lazy" />
      <div class="b-info"><strong>${h(cr.name)}</strong> <span class="muted">${cr.width}×${cr.height}</span>
        <div class="b-actions"><a class="btn-small" href="/partner-ads/campaigns/${h(g.campaign_id)}/banners/${h(cr.id)}/image">Download image</a><a class="btn-small" href="/partner-ads/campaigns/${h(g.campaign_id)}/banners/${h(cr.id)}/embed.html">Download embed code (.html)</a><button type="button" class="btn-copy" data-copy="${h(bannerEmbed(cr, g.link_url))}">Copy embed code</button></div>
        <textarea class="code" readonly rows="3" aria-label="Embed code for ${h(cr.name)}">${h(bannerEmbed(cr, g.link_url))}</textarea></div></div>`).join("")}`).join("")
    : emptyState({ title: "No banners are available yet.", body: "They appear once a campaign is active, has a link, and its site has banners." });
  return wrap("Links", `${CHART_CSS}${LINK_UI_CSS}${KIT_CSS}<h1>Links &amp; banners</h1>${nbaStrip(nextStep)}
  ${guide("Share these to earn", "Put a tracking link or banner where your audience will see it. Every visit that comes through it is counted for the campaign it belongs to. Copy a link, download its QR code, or paste a banner embed into your page.", [["/partner-ads/campaigns", "Campaigns", 1], ["/partner-ads/reports", "See results", 1]])}
  <p class="muted">Every tracking link you have made. Results cover ${h(range.label.toLowerCase())} (${h(range.from)}${range.from === range.to ? "" : ` to ${h(range.to)}`}, UTC). Banner embeds use that campaign's short link.</p>
  ${range.error ? `<div class="flash flash-error">${h(range.error)}</div>` : ""}${toolbar(range, filters, campaigns)}
  <h2>Tracking links</h2>${links}
  <h2>Banners</h2>${bannerHtml}${copyScript()}`);
}
