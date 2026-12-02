// Partner Ads, phase 2: what the public lummet-ads Worker does. Records clicks that pass the eligibility check and the first proof that
// the destination page loaded. It decides nothing about money or quality yet: no visit is qualified and nothing is earned in this phase.
import * as repo from "../repositories/adnet-ads.js";
import * as base from "../repositories/adnet.js";
import { SETTING_DEFAULTS } from "./config.js";
import { resolveRate } from "./rates.js";
import * as money from "../repositories/adnet-money.js";
import { sweepMoney } from "./earnings.js";
import { verifyVisit, sweepVerification, clickSignals, geoReason, ENGAGEMENT_WINDOW_MS } from "./verification.js";
import { ipSignals, pruneIpintelCache } from "./ipintel.js";
import { parseSql, sqlTime } from "./time.js";
import { verifyRequest, readToken, makeToken, integrationSecret, hmacHex, sha256Hex, dayHashInput, prevDayHashInput, DEVICES, referrerHost, CODE_RE } from "./protocol.js";

const CONTINENTS = new Set(["AF", "AN", "AS", "EU", "NA", "OC", "SA"]);
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const cc = (v) => (/^[A-Za-z][A-Za-z0-9]$/.test(String(v ?? "")) ? String(v).toUpperCase() : null); // T1 = Tor, XX = unknown (Cloudflare)
const int = (v, lo, hi) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Math.trunc(Number(v)))) : lo);
const continent = (v) => (CONTINENTS.has(String(v ?? "").toUpperCase()) ? String(v).toUpperCase() : null);
/** What the browser may claim is bounded by the server's clock: visible time cannot exceed the time since the click (plus a little slack for clock and network delay), and a further page view needs at least PAGE_GAP_MS since the last one. */
export const TIME_SLACK_MS = 3000;
export const PAGE_GAP_MS = 2000;
export const plausibleVisibleMs = (claimedMs, clickedAtMs, nowMs) => Math.max(0, Math.min(claimedMs, nowMs - clickedAtMs + TIME_SLACK_MS));
export const pagesAllowed = (landedAtMs, nowMs) => 1 + Math.floor(Math.max(0, nowMs - landedAtMs) / PAGE_GAP_MS);
const today = (now = new Date()) => now.toISOString().slice(0, 10);

/** Step 1 of the blueprint's verification order: eligible at click. Returns null when eligible, otherwise a reason code. */
export function ineligibleReason(ctx, { via, now = new Date() }) {
  if (!ctx) return "unknown_link";
  if (via === "site" && ctx.kind === "reserved") return "wrong_link_kind";
  if (via === "reserved" && ctx.kind !== "reserved") return "wrong_link_kind";
  if (ctx.partner_status !== "approved") return "partner_not_approved";
  if (ctx.campaign_status !== "active") return "campaign_not_active";
  const d = today(now);
  if (ctx.start_at && d < ctx.start_at) return "campaign_not_started";
  if (ctx.end_at && d > ctx.end_at) return "campaign_ended";
  if (ctx.site_status !== "approved") return "site_not_approved";
  if (ctx.page_status !== "active") return "page_not_active";
  if (via === "reserved" && ctx.domain_status !== "active") return "domain_not_active";
  return null;
}

const moduleOn = async (db) => (await base.getSettings(db, SETTING_DEFAULTS)).module_enabled === "on";
/** With require_agreement on, a click counts only if the partner has accepted the current standard agreement. */
async function agreementReason(db, partnerId) {
  if ((await base.getSettings(db, SETTING_DEFAULTS)).require_agreement !== "on") return null;
  const cur = await money.currentStandardVersion(db);
  if (!cur) return "no_agreement_published";
  return (await money.hasAccepted(db, partnerId, cur.id)) ? null : "agreement_not_accepted";
}

async function registerVisit(db, ctx, x) {
  const id = crypto.randomUUID();
  const country = cc(x.country), cont = continent(x.continent);
  const geo = geoReason(country, cont, await repo.geoRulesFor(db, ctx.site_id, ctx.campaign_id));
  // The paid lookup runs only for a click that is not already refused by geography.
  const intel = !geo && x.intel ? (await x.intel()).signals : [];
  const signals = [...clickSignals({ ua: x.ua, country, prefetch: !!x.prefetch, verifiedBot: !!x.verifiedBot }), ...intel];
  // The rate is locked now, at click time, and stored on the visit: later rate edits never change history. A rejected visit earns nothing.
  const rate = geo ? { amountMicro: 0, ruleId: "none", reason: geo } : await resolveRate(db, { partnerId: ctx.partner_id, campaignId: ctx.campaign_id, country });
  await repo.insertVisit(db, { id, rateMicro: rate.amountMicro, rateRule: rate.ruleId, rateReason: rate.reason, linkId: ctx.link_id, partnerId: ctx.partner_id, campaignId: ctx.campaign_id, siteId: ctx.site_id, destinationPath: ctx.page_path, country, continent: cont,
    referrerHost: x.referrer ? referrerHost(x.referrer) : null, device: DEVICES(x.ua), ipHash: x.ipHash && /^[0-9a-f]{64}$/.test(x.ipHash) ? x.ipHash : null, ipHashPrev: x.ipHashPrev && /^[0-9a-f]{64}$/.test(x.ipHashPrev) ? x.ipHashPrev : null,
    uaHash: String(x.ua || "").trim() ? (await sha256Hex(String(x.ua).slice(0, 300))).slice(0, 16) : null,
    asn: Number.isInteger(Number(x.asn)) && Number(x.asn) > 0 ? Number(x.asn) : null, botScore: x.botScore == null || x.botScore === "" || !Number.isFinite(Number(x.botScore)) ? null : int(x.botScore, 1, 99),
    signals: signals.join(",") || null, status: geo ? "rejected" : "new", reason: geo });
  return { id, geo };
}

/** POST /v1/clicks, called by a site Worker after it saw a ~CODE link. Always answers with a page to send the visitor to. */
export async function handleClick(env, db, ver, body) {
  const code = String(body?.code ?? "");
  const ctx = CODE_RE.test(code) ? await repo.getClickContext(db, code) : null;
  const reason = !(await moduleOn(db)) ? "module_off" : !ctx || ctx.site_id !== ver.integration.site_id ? "unknown_link" : ineligibleReason(ctx, { via: "site" }) || (await agreementReason(db, ctx.partner_id));
  if (reason) return json({ success: true, eligible: false, reason, destination: "/" });
  const v = await registerVisit(db, ctx, { country: body.country, continent: body.continent, ipHash: body.ip_hash, ipHashPrev: body.ip_hash_prev, ua: body.ua, referrer: body.referrer, asn: body.asn, botScore: body.bot_score, verifiedBot: body.verified_bot === true, prefetch: body.prefetch === true, intel: () => ipSignals(env, db, { ip: body.ip, ipHash: body.ip_hash }) });
  if (v.geo) return json({ success: true, eligible: false, reason: v.geo, destination: "/" });
  return json({ success: true, eligible: true, destination: ctx.page_path, token: await makeToken({ visitId: v.id, integrationId: ver.integration.id, secret: ver.secret }) });
}

/**
 * POST /v1/events: { token, events: [...], ip_hash? } (or the older { token, event: "load" }), at most 8 events, 4 KB.
 *   { t: "load" }                                         the page finished loading (the first one marks the visit as landed)
 *   { t: "engage", visible_ms, scroll_pct, interactions } totals so far; only ever raises what is stored
 *   { t: "pv" }                                           another page of the site viewed in the same tab
 * A token may report its first load for 15 minutes; after that, engagement is accepted for 2 hours after the page loaded.
 */
export async function handleEvent(env, db, ver, body) { return processEvents(env, db, ver.integration.site_id, body); }

/**
 * The event rules, shared by the signed call from a site (source "server") and the live snippet of a site we do not host (source "browser", worker/adnet/site-beacon.js).
 * The caller has already proven who is calling and for which site; the token still has to belong to that site. `ipHash` replaces body.ip_hash for the browser path (we compute it).
 */
export async function processEvents(env, db, siteId, body, { source = "server", ipHash = null } = {}) {
  const raw = Array.isArray(body?.events) ? body.events : body?.event !== undefined ? [{ t: body.event }] : [];
  if (!raw.length || raw.length > 8 || raw.some((e) => !e || !["load", "engage", "pv"].includes(e.t))) return json({ success: false, error: "unsupported_event" }, 422);
  const t = await readToken(env, db, body?.token, { ignoreExpiry: true });
  if (!t.ok) return json({ success: false, error: t.error }, 422);
  if (t.siteId !== siteId) return json({ success: false, error: "token_for_another_site" }, 403);
  const visit = await repo.getVisit(db, t.visitId);
  if (!visit || visit.site_id !== siteId) return json({ success: false, error: "unknown_visit" }, 404);
  if (source === "browser" && visit.source !== "browser") await repo.setVisitSource(db, visit.id, "browser");
  const loads = raw.filter((e) => e.t === "load").length;
  if (!visit.landed_at) {
    if (t.expired) return json({ success: false, error: "token_expired" }, 422);
    if (!loads) return json({ success: false, error: "load_first" }, 422);
  } else if (Date.now() > Date.parse(`${visit.landed_at.replace(" ", "T")}Z`) + ENGAGEMENT_WINDOW_MS) return json({ success: false, error: "engagement_window_closed" }, 422);
  let landed = false;
  if (loads) {
    if (!visit.landed_at) landed = await repo.markLanded(db, visit.id, visit.site_id);
    const seen = ipHash || body.ip_hash;
    await repo.addLoads(db, visit.id, loads, seen && /^[0-9a-f]{64}$/.test(seen) ? seen : null);
  }
  const nowMs = Date.now(), clickedMs = parseSql(visit.clicked_at), landedMs = visit.landed_at ? parseSql(visit.landed_at) : nowMs;
  const eng = raw.filter((e) => e.t === "engage");
  if (eng.length) await repo.raiseEngagement(db, visit.id, { visibleMs: plausibleVisibleMs(Math.max(...eng.map((e) => int(e.visible_ms, 0, ENGAGEMENT_WINDOW_MS))), clickedMs, nowMs), scrollPct: Math.max(...eng.map((e) => int(e.scroll_pct, 0, 100))), interactions: Math.max(...eng.map((e) => int(e.interactions, 0, 200))) });
  const pv = raw.filter((e) => e.t === "pv").length;
  if (pv) await repo.addPageViews(db, visit.id, pv, pagesAllowed(landedMs, nowMs));
  const verdict = await verifyVisit(db, visit.id, { final: false });
  return json({ success: true, landed, status: verdict.status ?? visit.status });
}

/** POST /v1/heartbeat: the site says which template version it runs, so staff can see which sites are connected and current. */
export async function handleHeartbeat(env, db, ver, body) {
  const v = String(body?.template_version ?? "").slice(0, 40);
  // The site counts calls to us that failed since its last heartbeat (see the tenant's takeFailures); staff see it next to the key.
  const failed = int(body?.failed_calls, 0, 1000000), why = String(body?.last_failure ?? "").replace(/[^\w:./ -]/g, "").slice(0, 60);
  await repo.touchIntegration(db, ver.integration.id, /^[\w.+-]*$/.test(v) ? v : null, failed ? `${failed} call(s) from the site to lummet-ads failed since the last check${why ? `; last: ${why}` : ""}` : null);
  return json({ success: true, site_status: ver.integration.site_status });
}

const SIGNED = { "/v1/clicks": handleClick, "/v1/events": handleEvent, "/v1/heartbeat": handleHeartbeat };

export async function handleSigned(env, db, request, path) {
  if (request.method !== "POST") return json({ success: false, error: "method_not_allowed" }, 405);
  const text = await request.text();
  const ver = await verifyRequest(env, db, request, text, path);
  if (!ver.ok) return json({ success: false, error: ver.error }, ver.status);
  let body; try { body = text ? JSON.parse(text) : {}; } catch (_) { return json({ success: false, error: "bad_json" }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ success: false, error: "bad_json" }, 400);
  // A call that failed on OUR side must be retryable with the same signature: the nonce is handed back (a call that succeeded keeps it, so a
  // repeat of that one is still refused as a replay, which is how a site learns its first attempt had in fact arrived).
  const nonceKey = `${ver.integration.id}:${request.headers.get("X-Ads-Nonce")}`;
  try {
    const res = await SIGNED[path](env, db, ver, body);
    if (res.status >= 500) await repo.releaseNonce(db, nonceKey).catch(() => {});
    return res;
  } catch (e) { await repo.releaseNonce(db, nonceKey).catch(() => {}); throw e; }
}

/** GET /{code} on a reserved redirect domain. Registers the click and sends the visitor to the stored page of the stored site. */
export async function handleReservedRedirect(env, db, request, host, code) {
  const domain = await repo.getActiveDomainByHost(db, host);
  if (!domain || !CODE_RE.test(code)) return new Response("Not found", { status: 404 });
  const ip = request.headers.get("CF-Connecting-IP") || "";
  if (ip && (await base.throttleHit(db, `click:${(await hmacHex("adnet-throttle", ip)).slice(0, 32)}`, 60, Math.floor(Date.now() / 1000))) > 120) return new Response("Too many requests", { status: 429, headers: { "retry-after": "60" } });
  const ctx = await repo.getClickContext(db, code);
  if (!ctx || ctx.kind !== "reserved" || ctx.domain_id !== domain.id) return new Response("Not found", { status: 404 });
  const siteRoot = `https://${ctx.site_host}/`;
  const integration = ctx && (await moduleOn(db)) && !ineligibleReason({ ...ctx, domain_status: domain.status }, { via: "reserved" }) && !(await agreementReason(db, ctx.partner_id)) ? await repo.getActiveIntegrationForSite(db, ctx.site_id) : null;
  if (!integration) return new Response(null, { status: 302, headers: { Location: siteRoot, "cache-control": "no-store" } });
  const secret = await integrationSecret(env, integration);
  const ipHash = ip ? await hmacHex(secret, dayHashInput(ip)) : null, ipHashPrev = ip ? await hmacHex(secret, prevDayHashInput(ip)) : null;
  const cf = request.cf || {};
  const hd = (n) => request.headers.get(n) || "";
  const v = await registerVisit(db, ctx, { country: cf.country, continent: cf.continent, ipHash, ipHashPrev, ua: hd("User-Agent"), referrer: hd("Referer"), asn: cf.asn, botScore: cf.botManagement?.score, verifiedBot: cf.botManagement?.verifiedBot === true, intel: () => ipSignals(env, db, { ip, ipHash }),
    prefetch: /prefetch|prerender/i.test(`${hd("Sec-Purpose")} ${hd("Purpose")} ${hd("X-Purpose")}`) || hd("X-Moz") === "prefetch" });
  if (v.geo) return new Response(null, { status: 302, headers: { Location: siteRoot, "cache-control": "no-store" } });
  const token = await makeToken({ visitId: v.id, integrationId: integration.id, secret });
  return new Response(null, { status: 302, headers: { Location: `https://${ctx.site_host}${ctx.page_path}?_lv=${token}`, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}

/** Cron / staff button: finish visits whose time is up, then decide earnings and release holds that are due. */
export async function sweepAll(db, opts = {}) {
  const verification = await sweepVerification(db, opts);
  const money_ = await sweepMoney(db, { now: opts.now ? new Date(opts.now) : new Date(), limit: opts.limit });
  // Retention runs in every sweep, a batch at a time, so a backlog clears over a few runs and never holds one run for long.
  const days = Number((await base.getSettings(db, SETTING_DEFAULTS)).retention_days) || 180;
  await pruneIpintelCache(db);
  const anonymised = await repo.anonymiseOldVisits(db, sqlTime((opts.now ? new Date(opts.now).getTime() : Date.now()) - days * 86400000), 500).catch(() => 0);
  return { ...verification, ...money_, anonymised };
}
export { sweepVerification, sweepMoney };
