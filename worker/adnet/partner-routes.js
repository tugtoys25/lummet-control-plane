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
import { renderPublicTerms, renderRegister, renderRegistered, renderLogin, renderForgotPassword, renderResetPassword, renderDashboard } from "../views/pages/adnet-partner.js";

const NO_STORE = { "cache-control": "no-store" };
const page = (html, status = 200, extra = {}) => new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", ...(hasChromeMarkers(html) ? { [CHROME_HEADER]: "1" } : {}), ...(html.includes('class="cf-turnstile') ? { [TURNSTILE_HEADER]: "1" } : {}), ...NO_STORE, ...extra } });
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
    const form_ = (options) => renderRegister({ ...options, turnstileSiteKey: check.siteKey, privacyUrl });
    if (method === "GET") return page(form_({ open: registrationOpen }));
    if (method !== "POST") return null;
    if (!registrationOpen) return page(renderRegister({ open: false }), 403);
    const form = await readForm();
    if (!form) return page(form_({ flashMessage: "Could not read the form." }), 400);
    const input = applicationFromForm(form);
    // Before any lookup or storage: a script without a valid answer learns and changes nothing.
    const human = await check.verify(request, form);
    if (!human.ok) return page(form_({ values: { ...input, password: "" }, errors: { form: human.error } , flashMessage: human.error === "turnstile_required" ? "Please complete the security check." : "The security check could not be completed. Try again." }), human.status);
    const res = await svc.register(env, db, input, { ipHash, requestId });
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

  const partner = await svc.currentPartner(request, db);
  if (!partner) return redirect("/partner-ads/login");

  if (path === "/partner-ads" && method === "GET") {
    const [channels, notifications] = await Promise.all([repo.listChannels(db, partner.id), repo.listNotifications(db, partner.id)]);
    let overview = null;
    if (partner.status === "approved") {
      const [balances, report, byCampaign, campaigns] = await Promise.all([moneyRepo.balances(db, partner.id), loadPartnerReport(db, partner.id, resolveRange({ range: "30d" })), moneyRepo.partnerEarnedByCampaign(db, partner.id), adsRepo.listPartnerCampaigns(db, partner.id)]);
      const mfa = await payoutRepo.getMfa(db, partner.id).catch(() => null);
      overview = renderOverview({ balances, report, byCampaign, campaigns, unread: notifications.filter((n) => !n.read_at).length, mfaEnabled: !!mfa && !mfa.pending });
    }
    return page(renderDashboard({ partner, channels, notifications, overview }));
  }
  if (path === "/partner-ads/links" || path.startsWith("/partner-ads/links/") || /^\/partner-ads\/campaigns\/[^/]+\/banners\//.test(path)) return handlePartnerAssetsRoute({ db, url: url || new URL(request.url), method, path, partner });
  if (path === "/partner-ads/account" || path === "/partner-ads/account/password") return handlePartnerAccountRoute({ env, db, request, url: url || new URL(request.url), method, path, partner, requestId });
  if (path === "/partner-ads/claims" || path.startsWith("/partner-ads/claims/")) return handlePartnerClaimsRoute({ db, request, url: url || new URL(request.url), method, path, partner });
  if (path.startsWith("/partner-ads/campaigns") || path === "/partner-ads/reports" || path === "/partner-ads/reports.csv") return handlePartnerCampaignRoute({ db, request, url: url || new URL(request.url), method, path, partner, requestId });
  if (path === "/partner-ads/earnings" || path === "/partner-ads/earnings.csv" || path.startsWith("/partner-ads/terms")) return handlePartnerMoneyRoute({ db, request, url: url || new URL(request.url), method, path, partner, ipHash, requestId });
  if (path === "/partner-ads/payments" || path.startsWith("/partner-ads/payments/") || path === "/partner-ads/security" || path.startsWith("/partner-ads/security/") || path.startsWith("/partner-ads/statements")) return handlePartnerPayoutRoute({ env, db, request, url: url || new URL(request.url), method, path, partner, requestId });
  if (path === "/partner-ads/preferences" && method === "POST") {
    const body = new URLSearchParams(await request.text());
    await setEmailNotices(db, partner.id, body.get("email_notices") === "on" ? "on" : "off");
    return redirect("/partner-ads");
  }

  if (path === "/partner-ads/notifications/read" && method === "POST") {
    await repo.markNotificationsRead(db, partner.id);
    return redirect("/partner-ads");
  }
  return null;
}
