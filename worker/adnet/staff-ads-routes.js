// Staff routes for Partner Ads phase 2: sites, keys, pages, banners, reserved domains, campaigns. Same shape as staff-routes.js: pages and
// forms under /platform/ads/..., the same actions as JSON under /api/platform/ads/... (a form post or a JSON body, same checks).
//
//   sites        GET sites | POST sites | GET sites/:id | POST sites/:id/{consent,status,integrations,pages,creatives}
//                POST sites/:id/integrations/:iid/revoke | pages/:pid/status | creatives/:cid/status        (adnet_sites read / update)
//   domains      GET domains | POST domains | POST domains/:id/status                                       (adnet_domains read / update)
//   campaigns    GET campaigns | GET campaigns/:id | POST campaigns/:id/decision                            (adnet_campaigns read / update)
import { hasPermission } from "../rbac.js";
import { encryptSecret, aadFor, generateSecret } from "../crypto.js";
import { adsKeyEnv } from "./key.js";
import { syncAdsKeyToTenant, describePush } from "./site-push.js";
import { platformSites, platformSite, linkAdsSite } from "../repositories/adnet-pickers.js";
import { adsDb, SETTING_DEFAULTS, REASON_MAX } from "./config.js";
import { validDestinationPath } from "./protocol.js";
import { normalizeChannelUrl } from "./validate.js";
import * as base from "../repositories/adnet.js";
import * as repo from "../repositories/adnet-ads.js";
import * as moneyRepo from "../repositories/adnet-money.js";
import { renderSites, renderSite, renderNewKey, renderDomains, renderCampaigns, renderCampaign } from "../views/pages/adnet-staff-ads.js";

const PAGE = 25;
const ID = /^[A-Za-z0-9-]{8,64}$/;
const HOST = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const SAFE = /[^a-z_ ]/g;
export const CAMPAIGN_DECISIONS = {
  approve: { from: ["pending_approval"], to: "active", notice: { title: "Your campaign was approved", body: "You can now make tracking links." } },
  reject: { from: ["pending_approval"], to: "rejected", reasonRequired: true, notice: { title: "Your campaign was not approved", body: "See the message from staff on the campaign page." } },
  pause: { from: ["active"], to: "paused", reasonRequired: true, notice: { title: "Your campaign was paused", body: "See the message from staff on the campaign page." } },
  resume: { from: ["paused"], to: "active", notice: { title: "Your campaign is active again" } },
  complete: { from: ["active", "paused"], to: "completed", notice: { title: "Your campaign was completed" } }
};
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max);

export async function handleAdnetSitesRoute(ctx) {
  const { env, request, url, method, path, admin, requestId, logAudit, json, html } = ctx;
  const m = /^\/(api\/)?platform\/ads\/(sites|domains|campaigns)(?:\/([^/]+))?(?:\/([^/]+))?(?:\/([^/]+))?(?:\/([^/]+))?$/.exec(path);
  if (!m) return null;
  const isApi = !!m[1];
  const [, , area, a, b, c, d] = m;
  const resourceOf = { sites: "adnet_sites", domains: "adnet_domains", campaigns: "adnet_campaigns" }[area];
  const can = (action) => hasPermission(env, admin, "platform", resourceOf, action);
  const deny = () => (isApi ? json({ success: false, error: "forbidden" }, 403) : html(`<!DOCTYPE html><html><body style="font-family:sans-serif;padding:40px"><h1>403 — Forbidden</h1><p>You don't have access to this. Ask a super admin to grant it.</p><a href="/dashboard">Back to dashboard</a></body></html>`, 403));
  const db = adsDb(env);
  if (!db) return isApi ? json({ success: false, error: "ads_db_not_configured" }, 409) : html(`<!DOCTYPE html><html><body style="font-family:sans-serif;padding:40px"><p>The ADS_DB database is not bound to this Worker. See docs/ADNET_PHASE1.md.</p><a href="/platform/ads">Partner Ads</a></body></html>`);
  const flash = (() => { const f = url.searchParams.get("flash"); return f ? { message: f.slice(0, 300), type: url.searchParams.get("flash_type") === "error" ? "error" : "success" } : null; })();
  const back = (to, message, type = "success") => new Response(null, { status: 302, headers: { Location: `${to}${to.includes("?") ? "&" : "?"}flash=${encodeURIComponent(message)}&flash_type=${type}` } });
  const readBody = async () => {
    const ct = request.headers.get("content-type") || "";
    try {
      if (ct.includes("application/json")) { const t = await request.text(); return t.length <= 20000 ? JSON.parse(t) : {}; }
      return Object.fromEntries([...(await request.formData()).entries()].map(([k, v]) => [k, typeof v === "string" ? v : ""]));
    } catch (_) { return {}; }
  };
  const pageNo = Math.min(10000, Math.max(1, Number.parseInt(url.searchParams.get("page") || "1", 10) || 1));
  const audit = (resource, id, action, ok, status, err) => logAudit(env, { adminId: admin.id, endpoint: path, method, resource, resourceId: id, action, success: ok, statusCode: status, errorMessage: err || null, requestId, ipHash: ctx.ipHash });
  const a0 = { actorId: admin.id, requestId };
  const done = (to, ok, message, extra = {}) => (isApi ? json(ok ? { success: true, ...extra } : { success: false, error: message }, ok ? 200 : extra.status || 422) : back(to, ok ? message : `Could not save: ${String(message).replace(SAFE, "")}`, ok ? "success" : "error"));
  const settings = await base.getSettings(db, SETTING_DEFAULTS);

  // ---------------- sites
  if (area === "sites") {
    if (!a && method === "GET") {
      if (!(await can("read"))) return deny();
      const sites = await repo.listSites(db);
      return isApi ? json({ success: true, data: sites }) : html(await renderSites(env, admin, { sites, canEdit: await can("update"), flash, platform: await platformSites(env) }));
    }
    if (!a && method === "POST") {
      if (!(await can("update"))) return deny();
      const body = await readBody();
      const linked = clean(body.tenant_id, 64) ? await platformSite(env, clean(body.tenant_id, 64)) : null;
      const host = clean(body.host || linked?.host, 253).toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "");
      const name = clean(body.name || linked?.name, 80);
      if (name.length < 2 || !HOST.test(host)) return done("/platform/ads/sites", false, "name_and_host_required");
      const id = crypto.randomUUID();
      const ok = await repo.createSite(db, { id, tenantId: clean(body.tenant_id, 64) || null, name, host }, a0);
      await audit("adnet_site", id, "create", ok, ok ? 200 : 409);
      return ok ? done(`/platform/ads/sites/${id}`, true, "Site added", { id }) : done("/platform/ads/sites", false, "host_already_added", { status: 409 });
    }
    if (!ID.test(a || "")) return null;
    const site = await repo.getSite(db, a);
    if (!site) return isApi ? json({ success: false, error: "not_found" }, 404) : html("Not found", 404);
    const home = `/platform/ads/sites/${a}`;
    if (!b && method === "GET") {
      if (!(await can("read"))) return deny();
      const [integrations, pages, creatives] = await Promise.all([repo.listIntegrations(db, a), repo.listPages(db, a), repo.listCreatives(db, a)]);
      return isApi ? json({ success: true, data: { site, integrations, pages, creatives } }) : html(await renderSite(env, admin, { platform: await platformSites(env), site, integrations, pages, creatives, canEdit: await can("update"), baseUrl: settings.ads_base_url, flash }));
    }
    if (method !== "POST" || !b) return null;
    if (!(await can("update"))) return deny();
    const body = await readBody();
    if (b === "link" && !c && method === "POST") {
      if (!(await can("update"))) return deny();
      const tenantId = clean((await readBody()).tenant_id, 64) || null;
      if (tenantId && !(await platformSite(env, tenantId))) return done(home, false, "unknown_lummet_site");
      await linkAdsSite(db, a, tenantId);
      await audit("adnet_site", a, "link", true, 200);
      // The site that was linked before loses the key, the new one gets it (when it is approved and has an active key).
      const pushed = [];
      if (site.tenant_id && site.tenant_id !== tenantId) pushed.push(await syncAdsKeyToTenant(env, site.tenant_id));
      if (tenantId) pushed.push(await syncAdsKeyToTenant(env, tenantId));
      return done(home, true, tenantId ? `Linked. ${describePush(pushed[pushed.length - 1])}` : "Link removed", { applied: pushed.every((r) => r.applied) });
    }
    if (b === "consent" && !c) {
      const note = clean(body.note, 300);
      if (note.length < 5) return done(home, false, "note_required");
      await repo.recordConsent(db, { id: a, note, actorId: admin.id, requestId });
      await audit("adnet_site", a, "consent", true, 200);
      return done(home, true, "Consent recorded");
    }
    if (b === "status" && !c) {
      const to = String(body.to ?? "");
      if (!["approved", "disabled"].includes(to) || site.status === to) return done(home, false, "not_allowed", { status: 409 });
      if (to === "approved" && !site.owner_consent_at) return done(home, false, "record_owner_consent_first", { status: 409 });
      const ok = await repo.changeSiteStatus(db, { id: a, from: site.status, to, reason: clean(body.reason, REASON_MAX), actorId: admin.id, requestId });
      await audit("adnet_site", a, to, ok, ok ? 200 : 409);
      const pushed = ok && site.tenant_id ? await syncAdsKeyToTenant(env, site.tenant_id) : null;
      return ok ? done(home, true, `Site is now ${to}${pushed ? `. ${describePush(pushed)}` : ""}`, pushed ? { applied: pushed.applied } : {}) : done(home, false, "status_changed_meanwhile", { status: 409 });
    }
    if (b === "integrations" && !c) {
      const secret = generateSecret(); const id = crypto.randomUUID(); const keyVersion = await repo.nextKeyVersion(db, a);
      let enc; try { enc = await encryptSecret(adsKeyEnv(env), secret, aadFor("adnet_site_integrations", id, "secret_enc")); } catch (_) { return done(home, false, "encryption_key_not_configured", { status: 500 }); }
      await repo.createIntegration(db, { id, siteId: a, keyVersion, secretEnc: enc.encryptedSecret, secretIv: enc.secretIv }, a0);
      await audit("adnet_site", a, "integration_create", true, 200);
      const push = await syncAdsKeyToTenant(env, site.tenant_id);   // the new key is on the site's Worker before staff leave this page
      await audit("adnet_site", a, push.applied ? "key_applied_to_site" : "key_not_applied_to_site", push.applied, push.applied ? 200 : 202);
      return isApi ? json({ success: true, integration_id: id, secret, key_version: keyVersion, applied_to_site: push.applied, apply_note: describePush(push) }) : html(await renderNewKey(env, admin, { site, integrationId: id, secret, baseUrl: settings.ads_base_url, push: describePush(push), applied: push.applied }));
    }
    if (b === "integrations" && ID.test(c || "") && d === "revoke") {
      const ok = await repo.revokeIntegration(db, { id: c, siteId: a, actorId: admin.id, requestId });
      await audit("adnet_site", a, "integration_revoke", ok, ok ? 200 : 404);
      const pushed = ok && site.tenant_id ? await syncAdsKeyToTenant(env, site.tenant_id) : null;   // another active key replaces it, otherwise the secrets are removed
      return ok ? done(home, true, `Key revoked${pushed ? `. ${describePush(pushed)}` : ""}`, pushed ? { applied: pushed.applied } : {}) : done(home, false, "not_found_or_already_revoked", { status: 404 });
    }
    if (b === "pages" && !c) {
      const p = clean(body.path, 200); const title = clean(body.title, 120); const kind = body.kind === "post" ? "post" : "page";
      if (!validDestinationPath(p) || !title) return done(home, false, "valid_path_and_title_required");
      const id = await repo.addPage(db, { siteId: a, path: p, title, kind }, a0);
      return id ? done(home, true, "Page added", { id }) : done(home, false, "path_already_listed", { status: 409 });
    }
    if (b === "pages" && ID.test(c || "") && d === "status") {
      if (!["active", "hidden"].includes(body.status)) return done(home, false, "bad_status");
      await repo.setPageStatus(db, { id: c, siteId: a, status: body.status });
      return done(home, true, "Saved");
    }
    if (b === "creatives" && !c) {
      const width = Number(body.width), height = Number(body.height); const imageUrl = normalizeChannelUrl(clean(body.image_url, 300)); const name = clean(body.name, 80);
      if (!name || !imageUrl || !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 4000 || height > 4000) return done(home, false, "name_size_and_https_image_required");
      const id = await repo.addCreative(db, { siteId: a, name, width, height, imageUrl, alt: clean(body.alt, 120) }, a0);
      return done(home, true, "Banner added", { id });
    }
    if (b === "creatives" && ID.test(c || "") && d === "status") {
      if (!["active", "hidden"].includes(body.status)) return done(home, false, "bad_status");
      await repo.setCreativeStatus(db, { id: c, siteId: a, status: body.status });
      return done(home, true, "Saved");
    }
    return null;
  }

  // ---------------- domains
  if (area === "domains") {
    if (!a && method === "GET") {
      if (!(await can("read"))) return deny();
      const domains = await repo.listDomains(db);
      return isApi ? json({ success: true, data: domains }) : html(await renderDomains(env, admin, { domains, canEdit: await can("update"), flash }));
    }
    if (!(await can("update"))) return deny();
    if (!a && method === "POST") {
      const hostname = clean((await readBody()).hostname, 253).toLowerCase();
      if (!HOST.test(hostname)) return done("/platform/ads/domains", false, "valid_hostname_required");
      const id = await repo.addDomain(db, { hostname }, a0);
      return id ? done("/platform/ads/domains", true, "Domain added (pending)", { id }) : done("/platform/ads/domains", false, "domain_already_added", { status: 409 });
    }
    if (ID.test(a || "") && b === "status" && method === "POST") {
      const dom = await repo.getDomain(db, a); const to = String((await readBody()).to ?? "");
      if (!dom) return isApi ? json({ success: false, error: "not_found" }, 404) : html("Not found", 404);
      if (!["active", "disabled"].includes(to) || dom.status === to) return done("/platform/ads/domains", false, "not_allowed", { status: 409 });
      const ok = await repo.setDomainStatus(db, { id: a, from: dom.status, to, actorId: admin.id, requestId });
      return ok ? done("/platform/ads/domains", true, `Domain is now ${to}`) : done("/platform/ads/domains", false, "status_changed_meanwhile", { status: 409 });
    }
    return null;
  }

  // ---------------- campaigns
  if (!a && method === "GET") {
    if (!(await can("read"))) return deny();
    const status = ["pending_approval", "active", "paused", "completed", "rejected"].includes(url.searchParams.get("status")) ? url.searchParams.get("status") : null;
    const list = await repo.listCampaigns(db, { status, limit: PAGE, offset: (pageNo - 1) * PAGE });
    return isApi ? json({ success: true, data: list.rows, total: list.total, page: pageNo, pageSize: PAGE }) : html(await renderCampaigns(env, admin, { ...list, status, page: pageNo, pageSize: PAGE, flash }));
  }
  if (!ID.test(a || "")) return null;
  const camp = await repo.getCampaign(db, a);
  if (!camp) return isApi ? json({ success: false, error: "not_found" }, 404) : html("Not found", 404);
  const home = `/platform/ads/campaigns/${a}`;
  if (!b && method === "GET") {
    if (!(await can("read"))) return deny();
    const [links, counts, visits, earned, budgets] = await Promise.all([repo.listLinks(db, a), repo.visitCounts(db, { campaignId: a }), repo.recentVisits(db, a), moneyRepo.campaignEarned(db, a), moneyRepo.listBudgets(db)]);
    const campaignBudgets = budgets.filter((x) => x.scope === "campaign" && x.scope_id === a);
    return isApi ? json({ success: true, data: { campaign: camp, links, counts, visits, earned, budgets: campaignBudgets } }) : html(await renderCampaign(env, admin, { c: camp, links, counts, visits, earned, budgets: campaignBudgets, canEdit: await can("update"), flash }));
  }
  if (b === "decision" && method === "POST") {
    if (!(await can("update"))) return deny();
    const body = await readBody();
    const rule = Object.prototype.hasOwnProperty.call(CAMPAIGN_DECISIONS, body.decision) ? CAMPAIGN_DECISIONS[body.decision] : null;
    const reason = clean(body.reason, REASON_MAX + 1);
    if (!rule) return done(home, false, "unknown_decision");
    if (reason.length > REASON_MAX) return done(home, false, "reason_too_long");
    if (rule.reasonRequired && reason.length < 5) return done(home, false, "reason_required");
    if (!rule.from.includes(camp.status)) return done(home, false, "not_allowed_from_current_status", { status: 409 });
    if (rule.to === "active" && (camp.partner_status !== "approved" || camp.site_status !== "approved")) return done(home, false, "partner_and_site_must_be_approved", { status: 409 });
    if (rule.to === "active" && settings.require_campaign_budget === "on" && !(await moneyRepo.campaignHasBudget(db, a))) return done(home, false, "campaign_needs_a_budget", { status: 409 });
    const ok = await repo.changeCampaignStatus(db, { id: a, partnerId: camp.partner_id, from: camp.status, to: rule.to, action: `campaign.${body.decision}`, reason, actor: { type: "staff", id: admin.id }, requestId, notice: rule.notice });
    await audit("adnet_campaign", a, body.decision, ok, ok ? 200 : 409);
    return ok ? done(home, true, `Campaign is now ${rule.to}`, { status: rule.to }) : done(home, false, "status_changed_meanwhile", { status: 409 });
  }
  return null;
}
