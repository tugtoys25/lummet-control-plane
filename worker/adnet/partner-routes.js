// Partner-facing routes for Partner Ads. Returns a Response, or null when the path is not ours or the module is off (so the
// request falls through to the normal 404). Pages live under /partner-ads because /partners is already the public site's
// partner-logos page. Form posts only; the control plane's same-origin (CSRF) guard runs before this.
//
//   GET  /partner-ads                 dashboard (signed in) or redirect to sign-in
//   GET/POST /partner-ads/register    application form (needs registration_open = on)
//   GET/POST /partner-ads/login       sign-in
//   GET/POST /partner-ads/forgot-password   ask for a reset link by email
//   GET/POST /partner-ads/reset-password    choose a new password from the emailed link (?token=...)
//   POST /partner-ads/logout
//   /partner-ads/campaigns...      campaigns, links, banners (partner-campaign-routes.js)
//   /partner-ads/payments, /security, /statements   payments, two-factor, statements (partner-payout-routes.js)
//   /partner-ads/sites...          My sites: partners who need promotion add and prove a site they own (partner-site-routes.js, needs partner_sites_enabled)
//   POST /partner-ads/notifications/read
import { hasChromeMarkers, CHROME_HEADER } from "../site-chrome.js";
import { adsDb, SETTING_DEFAULTS } from "./config.js";
import * as repo from "../repositories/adnet.js";
import { setEmailNotices } from "../repositories/adnet-reach.js";
import * as svc from "./partner-service.js";
import { handlePartnerCampaignRoute } from "./partner-campaign-routes.js";
import { handlePartnerMoneyRoute } from "./partner-money-routes.js";
import { handlePartnerPayoutRoute } from "./partner-payout-routes.js";
import { handlePartnerAssetsRoute, handlePublicBannerFile } from "./partner-assets-routes.js";
import { handlePartnerClaimsRoute } from "./partner-claims-routes.js";
import { handlePartnerSiteRoute } from "./partner-site-routes.js";
import { handlePartnerAccountRoute } from "./partner-account-routes.js";
import { partnerTurnstile } from "./turnstile.js";
import { loadPartnerReport } from "./partner-reports.js";
import { resolveRange } from "./date-range.js";
import { renderOverview } from "../views/pages/adnet-partner-home.js";
import * as adsRepo from "../repositories/adnet-ads.js";
import * as moneyRepo from "../repositories/adnet-money.js";
import * as payoutRepo from "../repositories/adnet-payouts.js";
import { currentStandardVersion } from "../repositories/adnet-money.js";
import { PRIVACY_URL } from "./legal-links.js";
import { TURNSTILE_HEADER } from "../csp.js";
import { renderPublicTerms, renderRegister, renderRegistered, renderLogin, renderForgotPassword, renderResetPassword } from "../views/pages/adnet-partner.js";
import { renderPartnerOverview, renderNotifications } from "../views/pages/adnet-partner-overview.js";
import { renderHelp } from "../views/pages/adnet-partner-help.js";
import { renderReferrals, referralTab } from "../views/pages/adnet-partner-referrals.js";
import * as referralRepo from "../repositories/adnet-referrals.js";
import { partnerReferredCsv, partnerCommissionsCsv, EXPORT_MAX } from "./referral-export.js";
import { spreadsheet } from "./xlsx.js";
import { nextTier } from "./referral-tiers.js";
import { programFrom, ensureCode, attachReferral, normalizeCode, rateFor, tiersFor, percentText, REFERRAL_COOKIE } from "./referrals.js";
import { helpFacts, blockerList } from "./partner-help-facts.js";
import { nextAction, campaignStats, holdText } from "./partner-guidance.js";
import { payoutOverview } from "./payout-service.js";
import { APPEAL_DAYS } from "../repositories/adnet-claims.js";
// Crawlers, link previews and prefetchers open a referral link without a person behind it: they are not counted.
const BOT_RE = /bot|crawl|spider|slurp|preview|facebookexternalhit|embedly|whatsapp|telegram|headless|curl|wget|python-requests/i;

const NO_STORE = { "cache-control": "no-store" };
const page = (html, status = 200, extra = {}) => new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", ...(hasChromeMarkers(html) ? { [CHROME_HEADER]: "1" } : {}), ...(html.includes('class="cf-turnstile') ? { [TURNSTILE_HEADER]: "1" } : {}), ...NO_STORE, ...extra } });
const NOTICE_PAGE = 25;
const ID_OK = /^[A-Za-z0-9-]{8,64}$/;
/** Puts the unread count on the sidebar's Notifications link of any partner page (the shell is shared, so it is added here, once). */
export async function withUnreadBadge(res, unread) {
  if (!res || !unread || !String(res.headers.get("content-type") || "").includes("text/html")) return res;
  const text = await res.text();
  const n = unread > 99 ? "99+" : String(unread);
  const out = text.replace(/<a href="\/partner-ads\/notifications"(?: class="([^"]*)")?([^>]*)>Notifications<\/a>/, (_m, cls, rest) => `<a href="/partner-ads/notifications" class="${`${cls || ""} has-badge`.trim()}"${rest}>Notifications<span class="nav-badge" aria-label="${n} unread">${n}</span></a>`);
  return new Response(out, { status: res.status, headers: res.headers });
}
const redirect = (to, extra = {}) => new Response(null, { status: 302, headers: { Location: to, ...NO_STORE, ...extra } });

function applicationFromForm(form) {
  const channels = [0, 1, 2].map((i) => ({ kind: form.get(`channel_kind_${i}`) || "", url: form.get(`channel_url_${i}`) || "", audience_size: form.get(`channel_size_${i}`) || "" }));
  const f = (k) => String(form.get(k) ?? "");
  return { email: f("email"), password: f("password"), display_name: f("display_name"), business_name: f("business_name"), country: f("country"), phone: f("phone"), contact_channel: f("contact_channel"), contact_value: f("contact_value"), terms: form.get("terms") ? "on" : "", strategy: f("strategy"), traffic_sources: f("traffic_sources"), accurate: form.get("accurate") ? "on" : "", channels };
}

export async function handlePartnerRoute({ env, request, url, method, path, ipHash, requestId }) {
  if (path !== "/partner-ads" && !path.startsWith("/partner-ads/")) return null;
  const db = adsDb(env);
  if (!db) return null;
  // Speed: the sign-in lookup does not depend on the settings, so a signed-in page asks for both at the same time (one round trip
  // less before every partner page). Pages that are public never use it. A rejection here is still raised where it is awaited.
  const PUBLIC_PATH = /^\/partner-ads\/(?:login|register|forgot-password|reset-password|partner-terms|banner-files\/)/;
  const partnerLookup = PUBLIC_PATH.test(path) ? null : svc.currentPartner(request, db);
  partnerLookup?.catch(() => {});
  const settings = await repo.getSettings(db, SETTING_DEFAULTS);
  if (settings.module_enabled !== "on") return null;
  const registrationOpen = settings.registration_open === "on";
  const days = Number(settings.session_days) || 14;
  const readForm = async () => { try { return await request.formData(); } catch (_) { return null; } };

  // Public: the terms a new applicant is asked to accept (the published standard partner agreement).
  if (path === "/partner-ads/partner-terms" && method === "GET") {
    return page(renderPublicTerms({ version: await currentStandardVersion(db) }));
  }

  if (path === "/partner-ads/register") {
    const check = partnerTurnstile(env, settings, "register");
    const privacyUrl = PRIVACY_URL;
    const program = programFrom(settings);
    const cookieRef = normalizeCode((/(?:^|;\s*)pa_ref=([A-Za-z0-9]+)/.exec(request.headers.get("cookie") || "") || [])[1]);
    const linkRef = normalizeCode((url || new URL(request.url)).searchParams.get("ref"));
    const ref = program.enabled ? linkRef || cookieRef : "";
    const form_ = (options) => renderRegister({ ...options, turnstileSiteKey: check.siteKey, privacyUrl, refCode: ref, referralsOn: program.enabled });
    if (method === "GET") {
      const res = page(form_({ open: registrationOpen }));
      // The invitation is remembered for 30 days, so reading the terms first does not lose it.
      if (program.enabled && program.trackClicks && linkRef && linkRef !== cookieRef && !BOT_RE.test(request.headers.get("user-agent") || "")) {
        try { const r = await referralRepo.byCode(db, linkRef); if (r && r.status === "approved" && !r.referral_blocked) await referralRepo.recordVisit(db, r.id, new Date().toISOString().slice(0, 10)); } catch (err) { console.error(JSON.stringify({ level: "error", event: "referral_visit_failed", message: String(err && err.message).slice(0, 200) })); }
      }
      if (program.enabled && linkRef) res.headers.append("Set-Cookie", `${REFERRAL_COOKIE}=${linkRef}; Path=/partner-ads; Max-Age=2592000; HttpOnly; SameSite=Lax; Secure`);
      return res;
    }
    if (method !== "POST") return null;
    if (!registrationOpen) return page(renderRegister({ open: false }), 403);
    const form = await readForm();
    if (!form) return page(form_({ flashMessage: "Could not read the form." }), 400);
    const input = applicationFromForm(form);
    // Before any lookup or storage: a script without a valid answer learns and changes nothing.
    const human = await check.verify(request, form);
    if (!human.ok) return page(form_({ values: { ...input, password: "" }, errors: { form: human.error } , flashMessage: human.error === "turnstile_required" ? "Please complete the security check." : "The security check could not be completed. Try again." }), human.status);
    const res = await svc.register(env, db, input, { ipHash, requestId });
    if (res.ok && res.id) {
      // Remember the network, and link the referrer when the invitation is valid. Never allowed to fail the application itself.
      try { await attachReferral(db, { partnerId: res.id, code: normalizeCode(form.get("referral_code")) || ref, ipHash }); } catch (err) { console.error(JSON.stringify({ level: "error", event: "referral_attach_failed", message: String(err && err.message).slice(0, 200) })); }
    }
    if (res.ok) return page(renderRegistered());
    const values = { ...input, password: "" };
    return page(form_({ values, errors: res.errors || { form: res.error }, flashMessage: res.error ? "Too many attempts. Try again later." : null }), res.status || 400);
  }

  if (path === "/partner-ads/login") {
    const check = partnerTurnstile(env, settings, "login");
    const signIn = (options) => renderLogin({ ...options, registrationOpen, turnstileSiteKey: check.siteKey });
    if (method === "GET") return (await svc.currentPartner(request, db)) ? redirect("/partner-ads") : page(signIn((url || new URL(request.url)).searchParams.get("reset") === "1" ? { flashMessage: "Your password was changed. Sign in with the new one." } : {}));
    if (method !== "POST") return null;
    const form = await readForm();
    const email = String(form?.get("email") ?? "");
    const human = await check.verify(request, form); // before the password is looked at
    if (!human.ok) return page(signIn({ error: human.error, email }), human.status);
    const res = await svc.login(env, db, { email, password: form?.get("password") }, { ipHash, sessionDays: days });
    if (!res.ok) return page(signIn({ error: res.error, email }), res.status || 400);
    await repo.pruneExpired(db, Math.floor(Date.now() / 1000)).catch(() => {});
    return redirect("/partner-ads", { "Set-Cookie": svc.sessionCookie(res.token, days) });
  }

  // Forgot / reset password. The reset page carries a secret in its address, so it is never cached and never sends a Referer.
  if (path === "/partner-ads/forgot-password") {
    const check = partnerTurnstile(env, settings, "reset");
    const ask = (options) => renderForgotPassword({ ...options, turnstileSiteKey: check.siteKey });
    if (method === "GET") return page(ask({}));
    if (method !== "POST") return null;
    const form = await readForm();
    const email = String(form?.get("email") ?? "");
    const human = await check.verify(request, form);
    if (!human.ok) return page(ask({ error: human.error, email }), human.status);
    const res = await svc.requestPasswordReset(env, db, { email }, { ipHash, requestId });
    if (!res.ok) return page(ask({ error: res.error, email }), res.status || 400);
    return page(ask({ sent: true }));
  }

  if (path === "/partner-ads/reset-password") {
    const noReferrer = { "referrer-policy": "no-referrer" };
    const check = partnerTurnstile(env, settings, "reset");
    const choose = (options) => renderResetPassword({ ...options, turnstileSiteKey: check.siteKey });
    if (method === "GET") {
      const token = String((url || new URL(request.url)).searchParams.get("token") ?? "");
      const ok = !!(await svc.checkResetToken(db, token));
      return page(choose({ token, valid: ok }), ok ? 200 : 400, noReferrer);
    }
    if (method !== "POST") return null;
    const form = await readForm();
    const token = String(form?.get("token") ?? "");
    const human = await check.verify(request, form); // before the link is looked at or used up
    if (!human.ok) return page(choose({ token, errors: { form: human.error } }), human.status, noReferrer);
    const res = await svc.resetPassword(env, db, { token, next: form?.get("next"), confirm: form?.get("confirm") }, { ipHash, requestId });
    if (res.ok) return redirect("/partner-ads/login?reset=1", { "Set-Cookie": svc.clearCookie(), ...noReferrer });
    if (res.error === "invalid_link") return page(choose({ valid: false }), 400, noReferrer);
    return page(choose({ token, errors: res.errors || { form: res.error } }), res.status || 400, noReferrer);
  }

  if (path === "/partner-ads/logout" && method === "POST") {
    await svc.logout(request, db);
    return redirect("/partner-ads/login", { "Set-Cookie": svc.clearCookie() });
  }

  // Public: a banner's picture, the address inside the embed code on a partner's own website.
  if (path.startsWith("/partner-ads/banner-files/")) return handlePublicBannerFile({ db, path, method });

  const partner = await (partnerLookup || svc.currentPartner(request, db));
  if (!partner) return redirect("/partner-ads/login");
  // Speed: the unread count is only needed by the Overview, Notifications and the sidebar badge, so it runs alongside the page's own queries.
  const unreadLookup = repo.countUnreadNotifications(db, partner.id).catch(() => 0);
  const res = await (async () => {

  if (path === "/partner-ads" && method === "GET") {
    const [channels, unread] = await Promise.all([repo.listChannels(db, partner.id), repo.listNotificationsPage(db, partner.id, { filter: "unread", limit: 5 })]);
    const [terms, profileCount, mfa] = await Promise.all([moneyRepo.offeredVersions(db, partner.id).catch(() => []), payoutRepo.countActiveProfiles(db, partner.id).catch(() => 0), payoutRepo.getMfa(db, partner.id).catch(() => null)]);
    const base = { mfaEnabled: !!mfa && !mfa.pending, profileCount, termsAccepted: terms.every((v) => !!v.accepted) };
    let data = base;
    if (partner.status === "approved") {
      const [balances, report, byCampaign, campaigns] = await Promise.all([moneyRepo.balances(db, partner.id), loadPartnerReport(db, partner.id, resolveRange({ range: "30d" })), moneyRepo.partnerEarnedByCampaign(db, partner.id), adsRepo.listPartnerCampaigns(db, partner.id)]);
      data = { ...base, balances, report, byCampaign, campaigns };
    } else data = { ...base, campaigns: [], report: { totals: { clicks: 0 } } };
    const hold = holdText(settings.hold_hours);
    const nextStep = partner.status === "approved" ? nextAction("overview", { status: partner.status, ...campaignStats(data.campaigns), available: data.balances.available, pending: data.balances.pending, minMicro: Math.max(Number(settings.payout_min_micro) || 0, 0), holdHours: Number(settings.hold_hours) || 0, clicks: data.report.totals.clicks, qualified: data.report.totals.qualified }) : null;
    return page(renderPartnerOverview({ sitesEnabled: settings.partner_sites_enabled === "on", partner, channels, unreadItems: unread.rows, unreadTotal: await unreadLookup, data: partner.status === "approved" ? data : { ...data, balances: undefined }, nextStep, hold }));
  }
  if (path === "/partner-ads/referrals/export" && method === "GET") {
    const u = url || new URL(request.url);
    const program = programFrom(settings);
    if (!program.enabled || partner.status !== "approved") return redirect("/partner-ads/referrals"); // the page says why
    const kind = u.searchParams.get("kind") === "commissions" ? "commissions" : "partners";
    const list = kind === "commissions" ? await referralRepo.listCommissions(db, partner.id, { limit: EXPORT_MAX, offset: 0 }) : await referralRepo.listReferred(db, partner.id, { limit: EXPORT_MAX, offset: 0 });
    const today = new Date().toISOString().slice(0, 10);
    return spreadsheet(u, new Response(kind === "commissions" ? partnerCommissionsCsv(list) : partnerReferredCsv(list), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="referral-${kind}-${today}.csv"`, "cache-control": "no-store", "x-export-truncated": list.length >= EXPORT_MAX ? "yes" : "no" } }));
  }
  if (path === "/partner-ads/referrals" && method === "GET") {
    const u = url || new URL(request.url);
    const program = programFrom(settings);
    const tab = referralTab(u.searchParams.get("tab"));
    const pg = Math.min(Math.max(parseInt(u.searchParams.get("page"), 10) || 0, 0), 400);
    try {
      const prof = await referralRepo.profile(db, partner.id);
      const blocked = !!prof.referral_blocked;
      const code = program.enabled && partner.status === "approved" && !blocked ? await ensureCode(db, partner.id) : prof.referral_code || null;
      const totals = await referralRepo.referrerTotals(db, partner.id);
      const tiers = tiersFor(prof, program);
      const active = tiers.length ? await referralRepo.activeReferred(db, partner.id) : 0;
      const terms = await moneyRepo.currentStandardVersion(db).catch(() => null);
      let referred = []; let commissions = []; let hasMore = false;
      if (tab === "partners") { const r = await referralRepo.listReferred(db, partner.id, { limit: 26, offset: pg * 25 }); hasMore = r.length > 25; referred = r.slice(0, 25); }
      if (tab === "commissions") { const r = await referralRepo.listCommissions(db, partner.id, { limit: 26, offset: pg * 25 }); hasMore = r.length > 25; commissions = r.slice(0, 25); }
      return page(renderReferrals({ partner, program: { ...program, tiers }, ratePercent: percentText(rateFor(prof, program, active)), active, next: tiers.length && prof.referral_rate_bps === null ? nextTier(tiers, active) : null, ownRate: prof.referral_rate_bps !== null && prof.referral_rate_bps !== undefined, termsVersion: terms ? terms.version : null, code, link: code ? `${u.origin}/partner-ads/register?ref=${code}` : "", totals, tab, referred, commissions, page: pg, hasMore, registrationOpen, blocked }));
    } catch (err) {
      // For example the migration is not applied yet: say so plainly instead of failing the page.
      console.error(JSON.stringify({ level: "error", event: "referrals_page_failed", message: String(err && err.message).slice(0, 200) }));
      return page(renderReferrals({ partner, program: { ...program, enabled: false }, ratePercent: "", code: null, link: "", totals: {}, tab, registrationOpen }));
    }
  }
  if (path === "/partner-ads/help" && method === "GET") {
    const topic = (url || new URL(request.url)).searchParams.get("topic");
    // Live answers: the program's current hold time and minimum, and (for an approved partner) what is left before their next payout.
    const o = partner.status === "approved" ? await payoutOverview(db, partner).catch(() => null) : null;
    const payout = o ? { blockers: blockerList(o.blockers), available: o.balances.available, minimum: o.minMicro } : null;
    return page(renderHelp({ topic, facts: helpFacts(settings, { appealDays: APPEAL_DAYS }), payout }));
  }
  if (path === "/partner-ads/notifications" && method === "GET") {
    const u = url || new URL(request.url);
    const f = u.searchParams.get("filter"); const filter = ["unread", "read"].includes(f) ? f : "all";
    const pg = Math.min(Math.max(parseInt(u.searchParams.get("page"), 10) || 0, 0), 400);
    const { rows, hasMore } = await repo.listNotificationsPage(db, partner.id, { filter, limit: NOTICE_PAGE, offset: pg * NOTICE_PAGE });
    const m = u.searchParams.get("flash");
    return page(renderNotifications({ partner, items: rows, hasMore, filter, page: pg, unreadTotal: await unreadLookup, flashMessage: m ? { message: m.slice(0, 200), type: u.searchParams.get("flash_type") === "error" ? "error" : "success" } : null }));
  }
  if (path === "/partner-ads/links" || path.startsWith("/partner-ads/links/") || /^\/partner-ads\/campaigns\/[^/]+\/banners\//.test(path)) return handlePartnerAssetsRoute({ db, url: url || new URL(request.url), method, path, partner });
  if (path === "/partner-ads/account" || path === "/partner-ads/account/password") return handlePartnerAccountRoute({ env, db, request, url: url || new URL(request.url), method, path, partner, requestId });
  if (path === "/partner-ads/claims" || path.startsWith("/partner-ads/claims/")) return handlePartnerClaimsRoute({ db, request, url: url || new URL(request.url), method, path, partner });
  if (path === "/partner-ads/sites" || path.startsWith("/partner-ads/sites/")) return handlePartnerSiteRoute({ env, db, request, url: url || new URL(request.url), method, path, partner, requestId });
  if (path.startsWith("/partner-ads/campaigns") || path === "/partner-ads/reports" || path === "/partner-ads/reports.csv") return handlePartnerCampaignRoute({ db, request, url: url || new URL(request.url), method, path, partner, requestId });
  if (path === "/partner-ads/earnings" || path === "/partner-ads/earnings.csv" || path.startsWith("/partner-ads/terms")) return handlePartnerMoneyRoute({ db, request, url: url || new URL(request.url), method, path, partner, ipHash, requestId });
  if (path === "/partner-ads/payments" || path.startsWith("/partner-ads/payments/") || path === "/partner-ads/security" || path.startsWith("/partner-ads/security/") || path.startsWith("/partner-ads/statements")) return handlePartnerPayoutRoute({ env, db, request, url: url || new URL(request.url), method, path, partner, requestId });
  const bodyOf = async () => { try { return new URLSearchParams(await request.text()); } catch (_) { return new URLSearchParams(); } };
  const backTo = (body, message) => redirect(body.get("back") === "overview" ? "/partner-ads" : `/partner-ads/notifications${message ? `?flash=${encodeURIComponent(message)}&flash_type=success` : ""}`);
  if (path === "/partner-ads/preferences" && method === "POST") {
    const body = await bodyOf();
    await setEmailNotices(db, partner.id, body.get("email_notices") === "on" ? "on" : "off");
    return body.get("back") === "notifications" ? backTo(body, "Email preference saved") : redirect("/partner-ads/notifications?flash=" + encodeURIComponent("Email preference saved") + "&flash_type=success");
  }
  if (path === "/partner-ads/notifications/read" && method === "POST") {
    const body = await bodyOf();
    await repo.markNotificationsRead(db, partner.id);
    return backTo(body, "All notifications marked as seen");
  }
  const one = /^\/partner-ads\/notifications\/([A-Za-z0-9-]{8,64})\/read$/.exec(path);
  if (one && method === "POST" && ID_OK.test(one[1])) {
    const body = await bodyOf();
    await repo.markNotificationRead(db, partner.id, one[1]);
    return backTo(body, "");
  }
  return null;
  })();
  return withUnreadBadge(res, await unreadLookup);
}
