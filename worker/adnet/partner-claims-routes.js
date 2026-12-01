// Partner-facing claim routes (called by partner-routes.js once a partner is signed in). A partner sees and files only their own claims.
//   GET  /partner-ads/claims[?from=&to=]                 the form and the partner's claims
//   POST /partner-ads/claims                             { kind, campaign_id, from, to, message, evidence (up to 3 files of 1 MB) }
//   POST /partner-ads/claims/:id/appeal                  { message, evidence }  one appeal of a declined claim, within 30 days
//   GET  /partner-ads/claims/:id/evidence/:file          the partner's own evidence file, as a download
import { hasChromeMarkers, CHROME_HEADER } from "../site-chrome.js";
import * as claims from "../repositories/adnet-claims.js";
import * as repo from "../repositories/adnet-ads.js";
import { resolveRange } from "./date-range.js";
import { nextAction, claimStats } from "./partner-guidance.js";
import { fromBase64, readUploads, EVIDENCE_EXT, MAX_EVIDENCE_BYTES, MAX_EVIDENCE_FILES, toBase64, fileHeaders } from "./files.js";
import { renderClaims, CLAIM_KINDS, CLAIM_ERRORS as CLAIM_ERRORS_TEXT } from "../views/pages/adnet-partner-claims.js";

const NO_STORE = { "cache-control": "no-store" };
const page = (html, status = 200) => new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", ...(hasChromeMarkers(html) ? { [CHROME_HEADER]: "1" } : {}), ...NO_STORE } });
const go = (to, message, type = "success") => new Response(null, { status: 302, headers: { Location: `${to}?flash=${encodeURIComponent(message)}&flash_type=${type}`, ...NO_STORE } });
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (s) => { if (!DATE.test(s)) return false; const t = Date.parse(`${s}T00:00:00Z`); return Number.isFinite(t) && new Date(t).toISOString().startsWith(s); }; // month 13 is NaN, and Date#toISOString would throw on it
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max);
const ID = /^[A-Za-z0-9-]{8,64}$/;

const FILE_ERRORS = { too_many_files: "too_many_files", file_too_large: "file_too_large", file_type_not_allowed: "file_type_not_allowed" };

export async function handlePartnerClaimsRoute({ db, request, url, method, path, partner }) {
  const am = /^\/partner-ads\/claims\/([A-Za-z0-9-]{8,64})\/(appeal|evidence\/([A-Za-z0-9-]{8,64}))$/.exec(path);
  if (path !== "/partner-ads/claims" && !am) return null;
  const today = new Date().toISOString().slice(0, 10);
  const view = async (values, error = null, status = 200) => {
    const f = url.searchParams.get("flash");
    const [list, campaigns, notCounted] = await Promise.all([claims.listPartnerClaims(db, partner.id), repo.listPartnerCampaigns(db, partner.id), claims.notCountedIn(db, partner.id, values.from, values.to)]);
    const nextStep = nextAction("claims", { status: partner.status, ...claimStats(list, claims.APPEAL_DAYS), notCounted, from: values.from, to: values.to });
    return page(renderClaims({ claims: list, campaigns, values, notCounted, error, nextStep, appealDays: claims.APPEAL_DAYS, flashMessage: f ? { message: f.slice(0, 200), type: url.searchParams.get("flash_type") === "error" ? "error" : "success" } : null }), status);
  };
  const readForm = async () => { try { return await request.formData(); } catch (_) { return new FormData(); } };

  // ---- an evidence file, to the partner who sent it
  if (am && am[3]) {
    if (method !== "GET") return null;
    const claim = await claims.getClaim(db, am[1]);
    if (!claim || claim.partner_id !== partner.id) return new Response("Not found", { status: 404, headers: NO_STORE });
    const file = await claims.getEvidence(db, claim.id, am[3]);
    if (!file) return new Response("Not found", { status: 404, headers: NO_STORE });
    return new Response(fromBase64(file.data_b64), { headers: { ...fileHeaders(file.content_type, file.name), ...NO_STORE } });
  }

  // ---- one appeal of a declined claim
  if (am) {
    if (method !== "POST") return null;
    const form = await readForm();
    const original = await claims.getClaim(db, am[1]);
    if (!original || original.partner_id !== partner.id) return new Response("Not found", { status: 404, headers: NO_STORE });
    const message = clean(form.get("message"), 1600);
    const up = await readUploads(form, "evidence", { allowed: EVIDENCE_EXT, max: MAX_EVIDENCE_BYTES, count: MAX_EVIDENCE_FILES });
    const decidedMs = Date.parse(`${String(original.decided_at || "").replace(" ", "T")}Z`);
    if (original.status !== "declined" || original.appeal_of) return go("/partner-ads/claims", "Only an answered claim can be appealed, and an appeal cannot be appealed again.", "error");
    if (!Number.isFinite(decidedMs) || Date.now() - decidedMs > claims.APPEAL_DAYS * 86400000) return go("/partner-ads/claims", `An appeal must be sent within ${claims.APPEAL_DAYS} days of the answer.`, "error");
    if (message.length < 10 || message.length > 1500) return go("/partner-ads/claims", CLAIM_ERRORS_TEXT.message_10_to_1500, "error");
    if (up.error) return go("/partner-ads/claims", CLAIM_ERRORS_TEXT[up.error], "error");
    const ok = await claims.createClaim(db, { id: crypto.randomUUID(), partnerId: partner.id, campaignId: original.campaign_id, from: original.from_day, to: original.to_day, kind: original.kind, message, appealOf: original.id, evidence: up.files.map((f) => ({ name: f.name, type: f.type, size: f.bytes.length, b64: toBase64(f.bytes) })) });
    return ok ? go("/partner-ads/claims", "Appeal sent. It gets one final answer.") : go("/partner-ads/claims", "This claim was already appealed, or you have too many open claims.", "error");
  }

  if (method === "GET") {
    const r = resolveRange(url.searchParams);
    const from = validDay(url.searchParams.get("from") || "") ? url.searchParams.get("from") : r.from, to = validDay(url.searchParams.get("to") || "") ? url.searchParams.get("to") : r.to;
    return view({ kind: "automated_flagged", campaign_id: "", from, to, message: "" });
  }
  if (method !== "POST") return null;
  const form = await readForm();
  const s = (k, max) => clean(form.get(k) instanceof File ? "" : form.get(k), max);
  const v = { kind: s("kind", 30), campaign_id: s("campaign_id", 64), from: s("from", 10), to: s("to", 10), message: s("message", 1600) };
  const fail = (e) => view(v, e, 400);
  if (!CLAIM_KINDS[v.kind]) return fail("kind_required");
  if (!validDay(v.from) || !validDay(v.to) || v.from > v.to || v.to > today) return fail("bad_dates");
  if (v.message.length < 10 || v.message.length > 1500) return fail("message_10_to_1500");
  if (v.campaign_id) {
    const c = ID.test(v.campaign_id) ? await repo.getCampaign(db, v.campaign_id) : null;
    if (!c || c.partner_id !== partner.id) return fail("campaign_not_found");
  }
  const up = await readUploads(form, "evidence", { allowed: EVIDENCE_EXT, max: MAX_EVIDENCE_BYTES, count: MAX_EVIDENCE_FILES });
  if (up.error) return fail(FILE_ERRORS[up.error]);
  const ok = await claims.createClaim(db, { id: crypto.randomUUID(), partnerId: partner.id, campaignId: v.campaign_id, from: v.from, to: v.to, kind: v.kind, message: v.message, evidence: up.files.map((f) => ({ name: f.name, type: f.type, size: f.bytes.length, b64: toBase64(f.bytes) })) });
  if (!ok) return fail("too_many_open");
  return go("/partner-ads/claims", "Claim sent. Staff will answer here.");
}
