// Partner-facing campaign routes (called by partner-routes.js once a partner is signed in). Only approved partners create campaigns;
// a partner only ever sees and changes their own. Links exist only for active campaigns.
//   GET  /partner-ads/reports[?range=today|yesterday|7d|30d|90d|this_month|last_month|this_year|custom&from=&to=]  GET /partner-ads/reports.csv?by=day|country|reason[&format=xlsx]
//   GET  /partner-ads/campaigns                       list
//   GET  /partner-ads/campaigns/new[?site=ID]         choose a site, then a page
//   POST /partner-ads/campaigns                       create (goes to staff for approval)
//   GET  /partner-ads/campaigns/:id[?tab=results|links|banners|settings]   detail, one tab at a time
//   POST /partner-ads/campaigns/:id/links             make a link { kind, domain_id }
//   POST /partner-ads/campaigns/:id/status            { to: paused | active } (resume only a pause the partner made)
import { hasChromeMarkers, CHROME_HEADER } from "../site-chrome.js";
import * as repo from "../repositories/adnet-ads.js";
import * as moneyRepo from "../repositories/adnet-money.js";
import { ratePreviewList } from "./rates.js";
import * as settingsRepo from "../repositories/adnet.js";
import { SETTING_DEFAULTS } from "./config.js";
import { ratesTextFrom } from "../views/pages/adnet-partner-rates.js";
import { newLinkCode } from "./protocol.js";
import { renderCampaignList, renderNewCampaign, CAMPAIGN_ERRORS, CAMPAIGN_STATUSES } from "../views/pages/adnet-partner-campaigns.js";
import { renderCampaignDetail, CAMPAIGN_TABS } from "../views/pages/adnet-partner-campaign-detail.js";
import { perLinkResults } from "./partner-breakdowns.js";
import { renderPartnerReports } from "../views/pages/adnet-partner-reports.js";
import { resolveRange } from "./date-range.js";
import { loadPartnerReport, reportCsv, breakdownCsv, EXPORT_GROUPS } from "./partner-reports.js";
import { loadBreakdown, BREAKDOWN_IDS } from "./partner-breakdowns.js";
import { spreadsheet } from "./xlsx.js";
import { sortRows, readSort } from "../views/pages/adnet-partner-link-ui.js";
import { nextAction, campaignStats } from "./partner-guidance.js";

const NO_STORE = { "cache-control": "no-store" };
const page = (html, status = 200) => new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", ...(hasChromeMarkers(html) ? { [CHROME_HEADER]: "1" } : {}), ...NO_STORE } });
const go = (to, message, type = "success") => new Response(null, { status: 302, headers: { Location: message ? `${to}${to.includes("?") ? "&" : "?"}flash=${encodeURIComponent(message)}&flash_type=${type}` : to, ...NO_STORE } });
const ID = /^[A-Za-z0-9-]{8,64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (s) => DATE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max);
const flashOf = (url) => { const m = url.searchParams.get("flash"); return m ? { message: m.slice(0, 200), type: url.searchParams.get("flash_type") === "error" ? "error" : "success" } : null; };

export async function handlePartnerCampaignRoute({ db, request, url, method, path, partner, requestId }) {
  if ((path === "/partner-ads/reports" || path === "/partner-ads/reports.csv") && method === "GET") {
    const range = resolveRange(url.searchParams);
    // The campaign picker: only one of this partner's own campaigns counts; anything else means "all campaigns".
    const mine = await repo.listPartnerCampaigns(db, partner.id);
    const askedCampaign = url.searchParams.get("campaign") || "";
    const campaignId = ID.test(askedCampaign) && mine.some((c) => c.id === askedCampaign) ? askedCampaign : "";
    const scope = { campaignId };
    const data = await loadPartnerReport(db, partner.id, range, scope);
    if (path === "/partner-ads/reports.csv") {
      const asked = url.searchParams.get("by");
      const by = EXPORT_GROUPS.includes(asked) || BREAKDOWN_IDS.includes(asked) ? asked : "day";
      const body = BREAKDOWN_IDS.includes(by) && by !== "country" ? breakdownCsv(by, await loadBreakdown(db, partner.id, range, by, scope)) : reportCsv(by, data);
      const csv = new Response(body, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="partner-report-${by}-${range.from}_${range.to}.csv"`, ...NO_STORE } });
      return spreadsheet(url, csv);
    }
    const asked = url.searchParams.get("cut");
    const cut = BREAKDOWN_IDS.includes(asked) ? asked : "country";
    const nextStep = nextAction("reports", { status: partner.status, ...campaignStats(mine), clicks: data.totals.clicks, qualified: data.totals.qualified, notCounted: data.totals.rejected + data.totals.abandoned, from: range.from, to: range.to });
    return page(renderPartnerReports({ range, ...data, cut, cutRows: cut === "country" ? data.byCountry : await loadBreakdown(db, partner.id, range, cut, scope), params: url.searchParams, filter: String(url.searchParams.get("q") || "").slice(0, 60), pick: String(url.searchParams.get("pick") || "").slice(0, 120), campaigns: mine, campaignId, nextStep }));
  }
  const m = /^\/partner-ads\/campaigns(?:\/([^/]+))?(?:\/([^/]+))?$/.exec(path);
  if (!m) return null;
  const [, a, b] = m;
  const approved = partner.status === "approved";
  const form = async () => { try { return Object.fromEntries([...(await request.formData()).entries()].map(([k, v]) => [k, typeof v === "string" ? v : ""])); } catch (_) { return {}; } };

  if (!a && method === "GET") {
    const all = await repo.listPartnerCampaigns(db, partner.id);
    const status = CAMPAIGN_STATUSES.includes(url.searchParams.get("status")) ? url.searchParams.get("status") : "";
    const month = resolveRange({ range: "30d" });
    const results = new Map((await repo.report(db, { partnerId: partner.id, since: month.since, until: month.until, by: "campaign", limit: 200 })).map((r) => [r.k, { clicks: r.clicks, qualified: r.qualified }]));
    const state = readSort(url.searchParams, ["name", "status", "clicks", "qualified", "created"], { sort: "created", dir: "desc" });
    const rows = sortRows(all.filter((c) => !status || c.status === status), state, { name: (c) => c.name.toLowerCase(), status: (c) => c.status, clicks: (c) => results.get(c.id)?.clicks || 0, qualified: (c) => results.get(c.id)?.qualified || 0, created: (c) => String(c.created_at) }, "created");
    const sum = (k) => [...results.values()].reduce((n, r) => n + (Number(r[k]) || 0), 0);
    const nextStep = nextAction("campaigns", { status: partner.status, ...campaignStats(all), clicks: sum("clicks"), qualified: sum("qualified") });
    return page(renderCampaignList({ campaigns: rows, canCreate: approved, flashMessage: flashOf(url), state, status, results, total: all.length, nextStep }));
  }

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
    const asked = url.searchParams.get("tab");
    const tab = CAMPAIGN_TABS.includes(asked) ? asked : "results";
    const live = c.status === "active" || c.status === "paused";
    const month = resolveRange({ range: "30d" });
    // Every tab needs the links (the tab bar counts them) and the counts; the rest is loaded only by the tab that shows it.
    const [links, counts, settings] = await Promise.all([repo.listLinks(db, a), repo.visitCounts(db, { campaignId: a }), tab === "results" && live ? settingsRepo.getSettings(db, SETTING_DEFAULTS) : null]);
    const [creatives, domains, rates, earned, linkResults, report] = await Promise.all([
      live ? repo.listCreatives(db, c.site_id, true) : [],
      tab === "links" && c.status === "active" ? repo.listDomains(db, true) : [],
      tab === "results" && live && settings.partner_rates_show !== "off" ? ratePreviewList(db, { partnerId: partner.id, campaignId: c.id }) : [],
      moneyRepo.campaignEarned(db, c.id),
      tab === "links" ? perLinkResults(db, partner.id, month) : new Map(),
      tab === "results" ? loadPartnerReport(db, partner.id, month, { campaignId: c.id }) : null
    ]);
    const canResume = String(c.decided_by || "").startsWith("partner:");
    const nextStep = tab === "results" ? nextAction("campaign", { status: partner.status, id: c.id, cstatus: c.status, canResume, links: links.length, clicks: counts.clicks, qualified: counts.qualified }) : null;
    return page(renderCampaignDetail({ c, tab, links, domains, creatives, counts, rates, earned, canResume, flashMessage: flashOf(url), days: report ? report.daysFilled : null, linkResults, nextStep, ratesText: settings ? ratesTextFrom(settings) : null }));
  }

  if (b === "links" && method === "POST") {
    const f = await form();
    if (c.status !== "active" || !approved || c.site_status !== "approved") return go(`${home}?tab=links`, CAMPAIGN_ERRORS.campaign_not_active, "error");
    if (!["site_long", "site_short", "reserved"].includes(f.kind)) return go(`${home}?tab=links`, CAMPAIGN_ERRORS.bad_link_type, "error");
    let domainId = "";
    if (f.kind === "reserved") {
      const dom = (await repo.listDomains(db, true)).find((d) => d.id === f.domain_id);
      if (!dom) return go(`${home}?tab=links`, CAMPAIGN_ERRORS.domain_not_available, "error");
      domainId = dom.id;
    }
    await repo.getOrCreateLink(db, { partnerId: partner.id, campaignId: c.id, siteId: c.site_id, pageId: c.page_id, kind: f.kind, domainId, newCode: () => newLinkCode(8) }, { requestId });
    return go(`${home}?tab=links`, "Link ready");
  }

  if (b === "status" && method === "POST") {
    const to = (await form()).to;
    const move = to === "paused" && c.status === "active" ? { from: "active", to: "paused", action: "campaign.pause" } : to === "active" && c.status === "paused" && String(c.decided_by || "").startsWith("partner:") ? { from: "paused", to: "active", action: "campaign.resume" } : null;
    if (!move) return go(`${home}?tab=settings`, "That change is not available.", "error");
    await repo.changeCampaignStatus(db, { id: c.id, partnerId: partner.id, ...move, reason: null, actor: { type: "partner", id: partner.id }, requestId, notice: null });
    return go(`${home}?tab=settings`, `Campaign ${move.to === "paused" ? "paused" : "resumed"}`);
  }
  return null;
}
