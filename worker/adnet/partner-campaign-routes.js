// Partner-facing campaign routes (called by partner-routes.js once a partner is signed in). Only approved partners create campaigns;
// a partner only ever sees and changes their own. Links exist only for active campaigns.
//   GET  /partner-ads/campaigns                       list
//   GET  /partner-ads/campaigns/new[?site=ID]         choose a site, then a page
//   POST /partner-ads/campaigns                       create (goes to staff for approval)
//   GET  /partner-ads/campaigns/:id                   detail: results, links, banners
//   POST /partner-ads/campaigns/:id/links             make a link { kind, domain_id }
//   POST /partner-ads/campaigns/:id/status            { to: paused | active } (resume only a pause the partner made)
import { hasChromeMarkers, CHROME_HEADER } from "../site-chrome.js";
import * as repo from "../repositories/adnet-ads.js";
import * as moneyRepo from "../repositories/adnet-money.js";
import { ratePreviewList } from "./rates.js";
import { newLinkCode } from "./protocol.js";
import { renderCampaignList, renderNewCampaign, renderCampaignDetail, renderPartnerReports, partnerReason, CAMPAIGN_ERRORS } from "../views/pages/adnet-partner-campaigns.js";

const NO_STORE = { "cache-control": "no-store" };
const page = (html, status = 200) => new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", ...(hasChromeMarkers(html) ? { [CHROME_HEADER]: "1" } : {}), ...NO_STORE } });
const go = (to, message, type = "success") => new Response(null, { status: 302, headers: { Location: message ? `${to}?flash=${encodeURIComponent(message)}&flash_type=${type}` : to, ...NO_STORE } });
const ID = /^[A-Za-z0-9-]{8,64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (s) => DATE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max);
const flashOf = (url) => { const m = url.searchParams.get("flash"); return m ? { message: m.slice(0, 200), type: url.searchParams.get("flash_type") === "error" ? "error" : "success" } : null; };

export async function handlePartnerCampaignRoute({ db, request, url, method, path, partner, requestId }) {
  if (path === "/partner-ads/reports" && method === "GET") {
    const days = [1, 7, 30, 90].includes(Number(url.searchParams.get("days"))) ? Number(url.searchParams.get("days")) : 30;
    const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 19).replace("T", " ");
    const q = { since, partnerId: partner.id };
    const [byDay, byCountry, byReason] = await Promise.all([repo.report(db, { ...q, by: "day" }), repo.report(db, { ...q, by: "country" }), repo.report(db, { ...q, by: "reason" })]);
    const reasons = new Map();
    for (const r of byReason) { const n = r.rejected + r.abandoned; if (n > 0 && r.k !== "—") reasons.set(partnerReason(r.k), (reasons.get(partnerReason(r.k)) || 0) + n); }
    const t = byDay.reduce((a, r) => ({ clicks: a.clicks + r.clicks, qualified: a.qualified + r.qualified, in_review: a.in_review + r.in_review, rejected: a.rejected + r.rejected, abandoned: a.abandoned + r.abandoned }), { clicks: 0, qualified: 0, in_review: 0, rejected: 0, abandoned: 0 });
    return page(renderPartnerReports({ days, byDay, byCountry, reasons: [...reasons].map(([k, n]) => ({ k, n })).sort((x, y) => y.n - x.n), totals: t }));
  }
  const m = /^\/partner-ads\/campaigns(?:\/([^/]+))?(?:\/([^/]+))?$/.exec(path);
  if (!m) return null;
  const [, a, b] = m;
  const approved = partner.status === "approved";
  const form = async () => { try { return Object.fromEntries([...(await request.formData()).entries()].map(([k, v]) => [k, typeof v === "string" ? v : ""])); } catch (_) { return {}; } };

  if (!a && method === "GET") return page(renderCampaignList({ campaigns: await repo.listPartnerCampaigns(db, partner.id), canCreate: approved, flashMessage: flashOf(url) }));

  if (a === "new" && !b && method === "GET") {
    if (!approved) return go("/partner-ads/campaigns", CAMPAIGN_ERRORS.partner_not_approved, "error");
    const siteId = url.searchParams.get("site");
    const sites = await repo.listApprovedSites(db);
    const site = ID.test(siteId || "") ? sites.find((s) => s.id === siteId) : null;
    return page(renderNewCampaign({ sites, site, pages: site ? await repo.listPages(db, site.id, true) : [] }));
  }

  if (!a && method === "POST") {
    if (!approved) return go("/partner-ads/campaigns", CAMPAIGN_ERRORS.partner_not_approved, "error");
    const f = await form();
    const sites = await repo.listApprovedSites(db);
    const site = sites.find((s) => s.id === f.site_id);
    const pages = site ? await repo.listPages(db, site.id, true) : [];
    const fail = async (error) => page(renderNewCampaign({ sites, site, pages, values: f, error }), 422);
    if (!site) return fail("site_not_available");
    const pg = pages.find((p) => p.id === f.page_id);
    if (!pg) return fail("page_not_available");
    const name = clean(f.name, 80), description = clean(f.description, 501);
    if (name.length < 3) return fail("name_3_to_80");
    if (description.length > 500) return fail("description_too_long");
    const startAt = f.start_at || null, endAt = f.end_at || null;
    const today = new Date().toISOString().slice(0, 10);
    if ((startAt && !validDate(startAt)) || (endAt && !validDate(endAt)) || (startAt && endAt && endAt < startAt) || (endAt && endAt < today)) return fail("bad_dates");
    const open = (await repo.listPartnerCampaigns(db, partner.id)).filter((c) => ["pending_approval", "active", "paused"].includes(c.status)).length;
    if (open >= 20) return fail("too_many_open_campaigns");
    const id = crypto.randomUUID();
    await repo.createCampaign(db, { id, partnerId: partner.id, siteId: site.id, pageId: pg.id, name, description, startAt, endAt }, { requestId });
    return go(`/partner-ads/campaigns/${id}`, "Sent for approval");
  }

  if (!ID.test(a || "")) return null;
  const c = await repo.getCampaign(db, a);
  if (!c || c.partner_id !== partner.id) return new Response("Not found", { status: 404, headers: NO_STORE });
  const home = `/partner-ads/campaigns/${a}`;

  if (!b && method === "GET") {
    const [links, counts, creatives, domains] = await Promise.all([repo.listLinks(db, a), repo.visitCounts(db, { campaignId: a }), c.status === "active" || c.status === "paused" ? repo.listCreatives(db, c.site_id, true) : [], c.status === "active" ? repo.listDomains(db, true) : []]);
    const [rates, earned] = await Promise.all([c.status === "active" || c.status === "paused" ? ratePreviewList(db, { partnerId: partner.id, campaignId: c.id }) : [], moneyRepo.campaignEarned(db, c.id)]);
    return page(renderCampaignDetail({ c, links, domains, creatives, counts, rates, earned, canResume: String(c.decided_by || "").startsWith("partner:"), flashMessage: flashOf(url) }));
  }

  if (b === "links" && method === "POST") {
    const f = await form();
    if (c.status !== "active" || !approved || c.site_status !== "approved") return go(home, CAMPAIGN_ERRORS.campaign_not_active, "error");
    if (!["site_long", "site_short", "reserved"].includes(f.kind)) return go(home, CAMPAIGN_ERRORS.bad_link_type, "error");
    let domainId = "";
    if (f.kind === "reserved") {
      const dom = (await repo.listDomains(db, true)).find((d) => d.id === f.domain_id);
      if (!dom) return go(home, CAMPAIGN_ERRORS.domain_not_available, "error");
      domainId = dom.id;
    }
    await repo.getOrCreateLink(db, { partnerId: partner.id, campaignId: c.id, siteId: c.site_id, pageId: c.page_id, kind: f.kind, domainId, newCode: () => newLinkCode(8) }, { requestId });
    return go(home, "Link ready");
  }

  if (b === "status" && method === "POST") {
    const to = (await form()).to;
    const move = to === "paused" && c.status === "active" ? { from: "active", to: "paused", action: "campaign.pause" } : to === "active" && c.status === "paused" && String(c.decided_by || "").startsWith("partner:") ? { from: "paused", to: "active", action: "campaign.resume" } : null;
    if (!move) return go(home, "That change is not available.", "error");
    await repo.changeCampaignStatus(db, { id: c.id, partnerId: partner.id, ...move, reason: null, actor: { type: "partner", id: partner.id }, requestId, notice: null });
    return go(home, `Campaign ${move.to === "paused" ? "paused" : "resumed"}`);
  }
  return null;
}
