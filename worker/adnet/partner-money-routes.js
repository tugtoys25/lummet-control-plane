// Partner-facing money routes (called by partner-routes.js once a partner is signed in). A partner sees only their own money.
//   GET  /partner-ads/earnings                balances, by campaign, rates
//   GET  /partner-ads/terms                   the terms on offer (current standard version, and any custom deal made for them)
//   POST /partner-ads/terms/:versionId/accept accept one fixed version
import { hasChromeMarkers, CHROME_HEADER } from "../site-chrome.js";
import * as repo from "../repositories/adnet-money.js";
import { ratePreviewList } from "./rates.js";
import { renderEarnings, renderTerms } from "../views/pages/adnet-partner-money.js";

const NO_STORE = { "cache-control": "no-store" };
const page = (html, status = 200) => new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", ...(hasChromeMarkers(html) ? { [CHROME_HEADER]: "1" } : {}), ...NO_STORE } });
const go = (to, message, type = "success") => new Response(null, { status: 302, headers: { Location: message ? `${to}?flash=${encodeURIComponent(message)}&flash_type=${type}` : to, ...NO_STORE } });
const flashOf = (url) => { const m = url.searchParams.get("flash"); return m ? { message: m.slice(0, 200), type: url.searchParams.get("flash_type") === "error" ? "error" : "success" } : null; };

export async function handlePartnerMoneyRoute({ db, request, url, method, path, partner, ipHash, requestId }) {
  if (path === "/partner-ads/earnings" && method === "GET") {
    const [balances, byCampaign, reasons, rates] = await Promise.all([repo.balances(db, partner.id), repo.partnerEarnedByCampaign(db, partner.id), repo.earningReasons(db, partner.id), ratePreviewList(db, { partnerId: partner.id })]);
    return page(renderEarnings({ balances, byCampaign, reasons, rates, flashMessage: flashOf(url) }));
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
