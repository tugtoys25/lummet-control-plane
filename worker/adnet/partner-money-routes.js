// Partner-facing money routes (called by partner-routes.js once a partner is signed in). A partner sees only their own money.
//   GET  /partner-ads/earnings[?range=&from=&to=&campaign=&sort=&dir=]   balances, the period's totals and chart, by campaign, rates
//   GET  /partner-ads/earnings.csv?kind=earnings|ledger&range=...[&format=xlsx]   the same period as a download
//   GET  /partner-ads/terms                   the terms on offer (current standard version, and any custom deal made for them)
//   POST /partner-ads/terms/:versionId/accept accept one fixed version
import { hasChromeMarkers, CHROME_HEADER } from "../site-chrome.js";
import * as repo from "../repositories/adnet-money.js";
import * as adsRepo from "../repositories/adnet-ads.js";
import * as settingsRepo from "../repositories/adnet.js";
import { SETTING_DEFAULTS } from "./config.js";
import { nextAction, campaignStats } from "./partner-guidance.js";
import { ratePreviewList } from "./rates.js";
import { ratesTextFrom } from "../views/pages/adnet-partner-rates.js";
import { resolveRange } from "./date-range.js";
import { spreadsheet } from "./xlsx.js";
import { earningsCsv, EARNINGS_EXPORTS } from "./partner-earnings.js";
import { sortRows, readSort } from "../views/pages/adnet-partner-link-ui.js";
import { renderEarnings, renderTerms, EARN_SORT_LIST } from "../views/pages/adnet-partner-money.js";

const NO_STORE = { "cache-control": "no-store" };
const page = (html, status = 200) => new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", ...(hasChromeMarkers(html) ? { [CHROME_HEADER]: "1" } : {}), ...NO_STORE } });
const go = (to, message, type = "success") => new Response(null, { status: 302, headers: { Location: message ? `${to}?flash=${encodeURIComponent(message)}&flash_type=${type}` : to, ...NO_STORE } });
const ID = /^[A-Za-z0-9-]{8,64}$/;
const flashOf = (url) => { const m = url.searchParams.get("flash"); return m ? { message: m.slice(0, 200), type: url.searchParams.get("flash_type") === "error" ? "error" : "success" } : null; };

export async function handlePartnerMoneyRoute({ db, request, url, method, path, partner, ipHash, requestId }) {
  if ((path === "/partner-ads/earnings" || path === "/partner-ads/earnings.csv") && method === "GET") {
    const range = resolveRange(url.searchParams);
    // The campaign picker: only one of this partner's own campaigns counts; anything else means "all campaigns".
    const mine = await adsRepo.listPartnerCampaigns(db, partner.id);
    const askedCampaign = url.searchParams.get("campaign") || "";
    const campaignId = ID.test(askedCampaign) && mine.some((c) => c.id === askedCampaign) ? askedCampaign : "";
    if (path === "/partner-ads/earnings.csv") {
      const kind = EARNINGS_EXPORTS.includes(url.searchParams.get("kind")) ? url.searchParams.get("kind") : "earnings";
      const csv = new Response(await earningsCsv(db, partner.id, range, kind, campaignId), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="partner-${kind}-${range.from}_${range.to}.csv"`, ...NO_STORE } });
      return spreadsheet(url, csv);
    }
    const q = { partnerId: partner.id, since: range.since, until: range.until, campaignId };
    const settings = await settingsRepo.getSettings(db, SETTING_DEFAULTS);
    const [balances, camps, reasons, rates, totals, perDay] = await Promise.all([repo.balances(db, partner.id), repo.earnedByCampaignInRange(db, q), repo.earningReasonsInRange(db, q), settings.partner_rates_show === "off" ? [] : ratePreviewList(db, { partnerId: partner.id, campaignId }), repo.periodTotals(db, q), repo.earnedByDay(db, q)]);
    const have = new Map(perDay.map((d) => [d.k, d]));
    const days = [];
    for (let ms = Date.parse(`${range.from}T00:00:00Z`); ms <= Date.parse(`${range.to}T00:00:00Z`); ms += 86400000) { const k = new Date(ms).toISOString().slice(0, 10), d = have.get(k); days.push({ k, micro: Number(d?.micro || 0), visits: Number(d?.visits || 0) }); }
    const state = readSort(url.searchParams, EARN_SORT_LIST, { sort: "approved", dir: "desc" });
    const byCampaign = sortRows(campaignId ? camps.filter((r) => r.campaign_id === campaignId) : camps, state, { name: (r) => String(r.name).toLowerCase(), visits: (r) => Number(r.visits), pending: (r) => Number(r.pending), approved: (r) => Number(r.approved) }, "approved");
    const minMicro = Math.max(Number(settings.payout_min_micro) || 0, 0), holdHours = Number(settings.hold_hours) || 0;
    const nextStep = nextAction("earnings", { status: partner.status, ...campaignStats(mine), available: balances.available, pending: balances.pending, minMicro, holdHours, scoped: !!campaignId, id: campaignId, earned: totals.earned });
    return page(renderEarnings({ balances, byCampaign, reasons, rates, range, totals, days, state, flashMessage: flashOf(url), campaigns: mine, campaignId, nextStep, minMicro, holdHours, ratesText: ratesTextFrom(settings) }));
  }
  if (path === "/partner-ads/terms" && method === "GET") return page(renderTerms({ versions: (await repo.offeredVersions(db, partner.id)).map((v) => ({ ...v, accepted: !!v.accepted })), flashMessage: flashOf(url) }));
  const m = /^\/partner-ads\/terms\/([A-Za-z0-9-]{8,64})\/accept$/.exec(path);
  if (m && method === "POST") {
    let agree = false; try { agree = !!(await request.formData()).get("agree"); } catch (_) { /* no form */ }
    if (!agree) return go("/partner-ads/terms", "Tick the box to accept.", "error");
    const offered = (await repo.offeredVersions(db, partner.id)).find((v) => v.id === m[1]);
    if (!offered) return go("/partner-ads/terms", "Those terms are not available.", "error");
    await repo.acceptVersion(db, { partnerId: partner.id, versionId: offered.id, ipHash, requestId });
    return go("/partner-ads/terms", "Terms accepted");
  }
  return null;
}
