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
import { LINK_KIND_LABEL } from "./links.js";
import { renderPartnerLinks, bannerEmbed } from "../views/pages/adnet-partner-links.js";
import { sortRows, readSort } from "../views/pages/adnet-partner-link-ui.js";

const NO_STORE = { "cache-control": "no-store" };
const page = (html, status = 200) => new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", ...(hasChromeMarkers(html) ? { [CHROME_HEADER]: "1" } : {}), ...NO_STORE } });
const notFound = () => new Response("Not found", { status: 404, headers: NO_STORE });
const ID = /^[A-Za-z0-9-]{8,64}$/;
export const MAX_BANNER_BYTES = 5 * 1024 * 1024;
const SORTS = ["campaign", "kind", "clicks", "qualified", "in_review", "not_counted", "created"];
const slug = (s) => String(s || "banner").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "banner";
const EXT = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg", "image/avif": "avif" };

/** Only a plain https address on a real hostname: no credentials, no ports, no IP numbers, nothing local. */
export function safeImageUrl(raw) {
  let u; try { u = new URL(String(raw)); } catch (_) { return null; }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase();
  if (!host.includes(".") || /^\d+(\.\d+){3}$/.test(host) || host.startsWith("[") || host === "localhost" || /\.(local|internal|localhost|lan|home|corp)$/.test(host)) return null;
  return u;
}

async function fetchBanner(creative) {
  const u = safeImageUrl(creative.image_url);
  if (!u) return { error: "That banner cannot be downloaded from here." };
  let res;
  try { res = await fetch(u.toString(), { redirect: "manual", headers: { accept: "image/*" }, signal: AbortSignal.timeout?.(8000) }); } catch (_) { return { error: "The banner could not be fetched right now. Try again later." }; }
  if (!res.ok) return { error: "The banner could not be fetched right now. Try again later." };
  const type = String(res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (!EXT[type]) return { error: "That banner is not an image file we can download." };
  if (Number(res.headers.get("content-length") || 0) > MAX_BANNER_BYTES) return { error: "That banner is too large to download here." };
  const body = await res.arrayBuffer();
  if (body.byteLength > MAX_BANNER_BYTES) return { error: "That banner is too large to download here." };
  return { body, type };
}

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
    return page(renderPartnerLinks({ range, rows, state, filters, campaigns: campaigns.filter((c) => links.some((l) => l.campaign_id === c.id)), banners, total: all.length }));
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
      const got = await fetchBanner(creative);
      if (got.error) return new Response(got.error, { status: 502, headers: { "content-type": "text/plain; charset=utf-8", ...NO_STORE } });
      // An SVG could carry script, so it is only ever a download, in a sandbox, and never sniffed as anything else.
      return new Response(got.body, { headers: { "content-type": got.type, "content-disposition": `attachment; filename="${slug(creative.name)}-${creative.width}x${creative.height}.${EXT[got.type]}"`, "content-security-policy": "sandbox; default-src 'none'", "x-content-type-options": "nosniff", ...NO_STORE } });
    }
    const link = (await repo.listPartnerLinks(db, partner.id)).filter((l) => l.campaign_id === c.id).sort((a, b) => (a.kind === "site_short" ? -1 : 0) - (b.kind === "site_short" ? -1 : 0))[0];
    if (!link) return new Response("Make a link for this campaign first; the embed code uses it.", { status: 409, headers: { "content-type": "text/plain; charset=utf-8", ...NO_STORE } });
    const html = `<!doctype html>\n<meta charset="utf-8">\n<title>${String(creative.name).replace(/[<>&"]/g, "")}</title>\n<!-- Banner: ${String(creative.name).replace(/[<>&"-]/g, "")} (${creative.width}x${creative.height}). Paste the line below into your page. -->\n${bannerEmbed(creative, linkAddress(link))}\n`;
    return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "content-disposition": `attachment; filename="${slug(creative.name)}-embed.html"`, "content-security-policy": "sandbox; default-src 'none'; img-src https:", "x-content-type-options": "nosniff", ...NO_STORE } });
  }
  return null;
}
