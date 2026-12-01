// Partner-facing links and banners routes (called by partner-routes.js once a partner is signed in). A partner only ever reaches their own.
//   GET /partner-ads/links[?range=&campaign=&kind=&sort=&dir=]         every link: clickable, copy, QR, results for the period
//   GET /partner-ads/links/:id/qr.svg                                  the QR code as a downloadable SVG
//   GET /partner-ads/campaigns/:id/banners/:creative/image             the banner image, downloaded through us (staff-set address, checked)
//   GET /partner-ads/campaigns/:id/banners/:creative/embed.html        the banner's embed code as a small HTML file
import { hasChromeMarkers, CHROME_HEADER } from "../site-chrome.js";
import * as repo from "../repositories/adnet-ads.js";
import { resolveRange } from "./date-range.js";
import { perLinkResults, linkAddress } from "./partner-breakdowns.js";
import { qrSvg } from "./qr.js";
import { safeImageUrl, bannerBytes, BANNER_ERRORS, MAX_BANNER_BYTES } from "./banners.js";
import { fromBase64, IMAGE_EXT, fileHeaders } from "./files.js";
import { LINK_KIND_LABEL } from "./links.js";
import { renderPartnerLinks, bannerEmbed } from "../views/pages/adnet-partner-links.js";
import { sortRows, readSort } from "../views/pages/adnet-partner-link-ui.js";
import { nextAction, campaignStats } from "./partner-guidance.js";

const NO_STORE = { "cache-control": "no-store" };
const page = (html, status = 200) => new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", ...(hasChromeMarkers(html) ? { [CHROME_HEADER]: "1" } : {}), ...NO_STORE } });
const notFound = () => new Response("Not found", { status: 404, headers: NO_STORE });
const ID = /^[A-Za-z0-9-]{8,64}$/;
export { safeImageUrl, MAX_BANNER_BYTES };
const SORTS = ["campaign", "kind", "clicks", "qualified", "in_review", "not_counted", "created"];
const slug = (s) => String(s || "banner").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "banner";

export async function handlePartnerAssetsRoute({ db, url, method, path, partner }) {
  if (method !== "GET") return null;
  if (path === "/partner-ads/links") {
    const range = resolveRange(url.searchParams);
    const p = url.searchParams;
    const [links, results, campaigns] = await Promise.all([repo.listPartnerLinks(db, partner.id), perLinkResults(db, partner.id, range), repo.listPartnerCampaigns(db, partner.id)]);
    const filters = { campaign: ID.test(p.get("campaign") || "") ? p.get("campaign") : "", kind: LINK_KIND_LABEL[p.get("kind")] ? p.get("kind") : "" };
    const zero = { clicks: 0, landed: 0, qualified: 0, in_review: 0, not_counted: 0 };
    const all = links.map((l) => ({ ...l, url: linkAddress(l), res: results.get(l.id) || zero }));
    const shown = all.filter((l) => (!filters.campaign || l.campaign_id === filters.campaign) && (!filters.kind || l.kind === filters.kind));
    const state = readSort(p, SORTS, { sort: "created", dir: "desc" });
    const rows = sortRows(shown, state, { campaign: (l) => l.campaign_name.toLowerCase(), kind: (l) => l.kind, clicks: (l) => l.res.clicks, qualified: (l) => l.res.qualified, in_review: (l) => l.res.in_review, not_counted: (l) => l.res.not_counted, created: (l) => String(l.created_at) }, "created");
    // Banners: for each active campaign that has a link, its site's active banners, embedded with the campaign's short link when there is one.
    const byCampaign = new Map();
    for (const l of all) { if (l.campaign_status !== "active") continue; const cur = byCampaign.get(l.campaign_id); if (!cur || (l.kind === "site_short" && cur.kind !== "site_short")) byCampaign.set(l.campaign_id, l); }
    const banners = [];
    for (const [campaignId, l] of byCampaign) {
      if (filters.campaign && campaignId !== filters.campaign) continue;
      const c = campaigns.find((x) => x.id === campaignId); if (!c) continue;
      const creatives = await repo.listCreatives(db, c.site_id, true);
      if (creatives.length) banners.push({ campaign_id: campaignId, campaign_name: l.campaign_name, site_name: l.site_name, link_url: l.url, creatives });
    }
    const nextStep = nextAction("links", { status: partner.status, ...campaignStats(campaigns), links: all.length, clicks: all.reduce((n, l) => n + (Number(l.res.clicks) || 0), 0) });
    return page(renderPartnerLinks({ range, rows, state, filters, campaigns: campaigns.filter((c) => links.some((l) => l.campaign_id === c.id)), banners, total: all.length, nextStep }));
  }
  let m = /^\/partner-ads\/links\/([A-Za-z0-9-]{8,64})\/qr\.svg$/.exec(path);
  if (m) {
    const l = (await repo.listPartnerLinks(db, partner.id)).find((x) => x.id === m[1]);
    if (!l) return notFound();
    const svg = qrSvg(linkAddress(l), { size: 512, label: `QR code for ${linkAddress(l)}` });
    if (!svg) return new Response("This link is too long for a QR code.", { status: 422, headers: NO_STORE });
    return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n${svg}`, { headers: { "content-type": "image/svg+xml; charset=utf-8", "content-disposition": `attachment; filename="link-qr-${l.code}.svg"`, "x-content-type-options": "nosniff", ...NO_STORE } });
  }
  m = /^\/partner-ads\/campaigns\/([A-Za-z0-9-]{8,64})\/banners\/([A-Za-z0-9-]{8,64})\/(image|embed\.html)$/.exec(path);
  if (m) {
    const c = await repo.getCampaign(db, m[1]);
    if (!c || c.partner_id !== partner.id || !["active", "paused"].includes(c.status)) return notFound();
    const creative = await repo.getCreative(db, m[2]);
    if (!creative || creative.site_id !== c.site_id || creative.status !== "active") return notFound();
    if (m[3] === "image") {
      const got = await bannerBytes(db, creative);
      if (got.error) return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Banner</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:2rem auto;padding:0 1rem"><p>${BANNER_ERRORS[got.error] || BANNER_ERRORS.fetch_failed}</p><p><a href="/partner-ads/links">&larr; Back to Links &amp; banners</a></p></body>`, { status: 502, headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'", "x-content-type-options": "nosniff", ...NO_STORE } });
      // Always a download, in a sandbox, and never sniffed as anything else.
      return new Response(got.bytes, { headers: { ...fileHeaders(got.type, `${slug(creative.name)}-${creative.width}x${creative.height}.${IMAGE_EXT[got.type]}`), "content-length": String(got.bytes.length), ...NO_STORE } });
    }
    const link = (await repo.listPartnerLinks(db, partner.id)).filter((l) => l.campaign_id === c.id).sort((a, b) => (a.kind === "site_short" ? -1 : 0) - (b.kind === "site_short" ? -1 : 0))[0];
    if (!link) return new Response("Make a link for this campaign first; the embed code uses it.", { status: 409, headers: { "content-type": "text/plain; charset=utf-8", ...NO_STORE } });
    const html = `<!doctype html>\n<meta charset="utf-8">\n<title>${String(creative.name).replace(/[<>&"]/g, "")}</title>\n<!-- Banner: ${String(creative.name).replace(/[<>&"-]/g, "")} (${creative.width}x${creative.height}). Paste the line below into your page. -->\n${bannerEmbed(creative, linkAddress(link))}\n`;
    return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "content-disposition": `attachment; filename="${slug(creative.name)}-embed.html"`, "content-security-policy": "sandbox; default-src 'none'; img-src https:", "x-content-type-options": "nosniff", ...NO_STORE } });
  }
  return null;
}

/**
 * GET /partner-ads/banner-files/:id : the picture of an active banner whose copy is kept here. Public on purpose: it is the address in
 * the embed code on a partner's own website. Only images, only active banners, never run as a page.
 */
export async function handlePublicBannerFile({ db, path, method }) {
  const m = /^\/partner-ads\/banner-files\/([A-Za-z0-9-]{8,64})$/.exec(path);
  if (!m || (method !== "GET" && method !== "HEAD")) return null;
  const row = await repo.getCreativeImage(db, m[1]);
  if (!row || row.status !== "active" || !row.image_data || !IMAGE_EXT[row.image_type]) return notFound();
  const bytes = fromBase64(row.image_data);
  return new Response(method === "HEAD" ? null : bytes, { headers: { ...fileHeaders(row.image_type, `${slug(row.name)}.${IMAGE_EXT[row.image_type]}`, { inline: true }), "content-length": String(bytes.length), "cache-control": "public, max-age=86400", "cross-origin-resource-policy": "cross-origin" } });
}
