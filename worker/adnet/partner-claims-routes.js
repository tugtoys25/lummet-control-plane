// Partner-facing claim routes (called by partner-routes.js once a partner is signed in). A partner sees and files only their own claims.
//   GET  /partner-ads/claims[?from=&to=]   the form and the partner's claims
//   POST /partner-ads/claims               { kind, campaign_id, from, to, message }
import { hasChromeMarkers, CHROME_HEADER } from "../site-chrome.js";
import * as claims from "../repositories/adnet-claims.js";
import * as repo from "../repositories/adnet-ads.js";
import { resolveRange } from "./date-range.js";
import { renderClaims, CLAIM_KINDS } from "../views/pages/adnet-partner-claims.js";

const NO_STORE = { "cache-control": "no-store" };
const page = (html, status = 200) => new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", ...(hasChromeMarkers(html) ? { [CHROME_HEADER]: "1" } : {}), ...NO_STORE } });
const go = (to, message, type = "success") => new Response(null, { status: 302, headers: { Location: `${to}?flash=${encodeURIComponent(message)}&flash_type=${type}`, ...NO_STORE } });
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (s) => { if (!DATE.test(s)) return false; const t = Date.parse(`${s}T00:00:00Z`); return Number.isFinite(t) && new Date(t).toISOString().startsWith(s); }; // month 13 is NaN, and Date#toISOString would throw on it
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max);
const ID = /^[A-Za-z0-9-]{8,64}$/;

export async function handlePartnerClaimsRoute({ db, request, url, method, path, partner }) {
  if (path !== "/partner-ads/claims") return null;
  const today = new Date().toISOString().slice(0, 10);
  const view = async (values, error = null, status = 200) => {
    const f = url.searchParams.get("flash");
    const [list, campaigns, notCounted] = await Promise.all([claims.listPartnerClaims(db, partner.id), repo.listPartnerCampaigns(db, partner.id), claims.notCountedIn(db, partner.id, values.from, values.to)]);
    return page(renderClaims({ claims: list, campaigns, values, notCounted, error, flashMessage: f ? { message: f.slice(0, 200), type: url.searchParams.get("flash_type") === "error" ? "error" : "success" } : null }), status);
  };
  if (method === "GET") {
    const r = resolveRange(url.searchParams);
    const from = validDay(url.searchParams.get("from") || "") ? url.searchParams.get("from") : r.from, to = validDay(url.searchParams.get("to") || "") ? url.searchParams.get("to") : r.to;
    return view({ kind: "automated_flagged", campaign_id: "", from, to, message: "" });
  }
  if (method !== "POST") return null;
  let form; try { form = await request.formData(); } catch (_) { form = new FormData(); }
  const v = { kind: clean(form.get("kind"), 30), campaign_id: clean(form.get("campaign_id"), 64), from: clean(form.get("from"), 10), to: clean(form.get("to"), 10), message: clean(form.get("message"), 1600) };
  const fail = (e) => view(v, e, 400);
  if (!CLAIM_KINDS[v.kind]) return fail("kind_required");
  if (!validDay(v.from) || !validDay(v.to) || v.from > v.to || v.to > today) return fail("bad_dates");
  if (v.message.length < 10 || v.message.length > 1500) return fail("message_10_to_1500");
  if (v.campaign_id) {
    const c = ID.test(v.campaign_id) ? await repo.getCampaign(db, v.campaign_id) : null;
    if (!c || c.partner_id !== partner.id) return fail("campaign_not_found");
  }
  const ok = await claims.createClaim(db, { id: crypto.randomUUID(), partnerId: partner.id, campaignId: v.campaign_id, from: v.from, to: v.to, kind: v.kind, message: v.message });
  if (!ok) return fail("too_many_open");
  return go("/partner-ads/claims", "Claim sent. Staff will answer here.");
}
