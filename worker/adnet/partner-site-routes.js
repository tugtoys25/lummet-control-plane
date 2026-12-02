// Partner-facing routes for partners who NEED promotion: they add a website Lummet does not host (built with anything), prove they control it, list the pages
// they want promoted and watch what promoters send them. Called by partner-routes.js once a partner is signed in; returns null when the path is not ours or the
// feature is off, so the request falls through to the normal 404.
//   GET  /partner-ads/sites                          the partner's sites and the "add a site" form
//   POST /partner-ads/sites                          { host, name }
//   GET  /partner-ads/sites/:id                      one site: steps, proof card, pages, what promoters sent
//   POST /partner-ads/sites/:id/proof                { method, page? }   run one check now
//   POST /partner-ads/sites/:id/proof/rotate         make a new token
//   POST /partner-ads/sites/:id/pages                { path, title, kind }
//   POST /partner-ads/sites/:id/pages/:pageId/status { status: active|hidden }
//   POST /partner-ads/sites/:id/remove               take back a site that is still waiting and has no campaigns
//   GET  /partner-ads/sites/:id/landings.csv         the live snippet's landing counts per day and page (last 90 days) as a CSV
// A partner only ever sees and changes their own sites. Approving a site stays with staff; nothing here can make a site approved or paid.
import { hasChromeMarkers, CHROME_HEADER } from "../site-chrome.js";
import { SETTING_DEFAULTS } from "./config.js";
import * as repo from "../repositories/adnet.js";
import * as adsRepo from "../repositories/adnet-ads.js";
import * as proofRepo from "../repositories/adnet-site-proof.js";
import { runProof, countsAsProof, proofSatisfied, instructions, makeKeys, newToken, adsHostOf, METHODS } from "./site-proof.js";
import { notify } from "./staff-notice-write.js";
import { ensureBrowserKey } from "./site-connect.js";
import { afterProofPassed } from "./site-auto-approve.js";
import { renderMySites, renderMySite, SITE_ERRORS } from "../views/pages/adnet-partner-sites.js";

const NO_STORE = { "cache-control": "no-store" };
const page = (html, status = 200) => new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", ...(hasChromeMarkers(html) ? { [CHROME_HEADER]: "1" } : {}), ...NO_STORE } });
const go = (to, message, type = "success") => new Response(null, { status: 302, headers: { Location: `${to}${to.includes("?") ? "&" : "?"}flash=${encodeURIComponent(message)}&flash_type=${type}`, ...NO_STORE } });
const notFound = () => new Response("Not found", { status: 404, headers: NO_STORE });
const ID = /^[A-Za-z0-9-]{8,64}$/;
export const HOST_RE = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const PATH_RE = /^\/[\x21-\x7e]{0,198}$/;
export const PROOF_CHECKS_PER_WINDOW = 10;
export const PROOF_WINDOW_SECONDS = 300;
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max);

/** "https://www.Example.com/some/page?x=1" -> "www.example.com". Returns "" when it cannot be a public website address. */
export function normalizeHost(input) {
  let v = clean(input, 300).toLowerCase();
  if (!v) return "";
  v = v.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").split(/[/?#]/)[0].replace(/\.$/, "");
  if (v.includes("@") || v.includes(":")) return ""; // credentials and ports are never part of a site address
  return HOST_RE.test(v) ? v : "";
}
export const cleanSitePath = (v) => { const s = clean(v, 400).split(/[?#]/)[0]; return PATH_RE.test(s) ? s : ""; };

/** Is the feature on, and is this partner allowed to use it? */
export const sitesAvailable = (settings, partner) => settings.partner_sites_enabled === "on" && partner.status === "approved";

export async function handlePartnerSiteRoute({ env, db, request, url, method, path, partner, requestId }) {
  const m = /^\/partner-ads\/sites(?:\/([A-Za-z0-9-]{8,64}))?(?:\/(proof|pages|remove|landings\.csv))?(?:\/([A-Za-z0-9-]{1,64}))?(?:\/(status))?$/.exec(path);
  if (!m) return null;
  const settings = await repo.getSettings(db, SETTING_DEFAULTS);
  if (!sitesAvailable(settings, partner)) return null;
  const [, siteId, area, sub, subArea] = m;
  const flashOf = () => { const f = url.searchParams.get("flash"); return f ? { message: f.slice(0, 300), type: url.searchParams.get("flash_type") === "error" ? "error" : "success" } : null; };
  const readForm = async () => { try { return await request.formData(); } catch (_) { return new FormData(); } };
  const field = (form, k, max) => (form.get(k) instanceof File ? "" : clean(form.get(k), max));
  const limit = Math.max(1, Math.min(50, Number(settings.partner_site_limit) || 5));
  const baseUrl = settings.ads_base_url;
  const pend = (err) => SITE_ERRORS[err] || err;

  // ---------- the list and the add form
  if (!siteId) {
    if (area) return null;
    if (method === "GET") {
      const sites = await proofRepo.listOwnedSites(db, partner.id);
      return page(renderMySites({ sites, limit, flash: flashOf(), values: {}, policy: settings.site_proof_policy }));
    }
    if (method !== "POST") return null;
    const form = await readForm();
    const host = normalizeHost(form.get("host"));
    const name = field(form, "name", 80) || host;
    const values = { host: field(form, "host", 300), name: field(form, "name", 80) };
    const fail = async (err, status = 400) => page(renderMySites({ sites: await proofRepo.listOwnedSites(db, partner.id), limit, error: pend(err), values, policy: settings.site_proof_policy }), status);
    if (!host) return fail("bad_host");
    if (name.length < 2) return fail("name_2_to_80");
    // Never our own addresses: the control plane, the lummet-ads Worker and its reserved redirect domains.
    const own = [url.hostname, adsHostOf(baseUrl)].filter(Boolean).map((h) => h.replace(/^www\./, ""));
    if (own.includes(host.replace(/^www\./, ""))) return fail("not_allowed_host");
    if (await proofRepo.hostTaken(db, host)) return fail("host_taken", 409);
    const bucket = `psite:${partner.id}`;
    const nowSec = Math.floor(Date.now() / 1000);
    if ((await repo.throttleHit(db, bucket, 3600, nowSec)) > 20) return fail("too_many_attempts", 429);
    const id = crypto.randomUUID();
    const res = await proofRepo.createOwnedSite(db, { id, partnerId: partner.id, name, host, limit });
    if (res === "taken") return fail("host_taken", 409);
    if (res === "limit") return fail("site_limit", 409);
    await proofRepo.ensureKeys(db, id, makeKeys);
    await notify(db, settings, { id: `site-new:${id}`, kind: "feed.site_waiting", token: "sites", title: `A partner added a site: ${name}`, body: `${host} was added by a partner who needs promotion. It cannot be approved until its owner proves control (policy: ${settings.site_proof_policy}).`, link: `/platform/ads/sites/${id}` });
    return go(`/partner-ads/sites/${id}`, "Site added. Next: prove you control it with any one of the four options below.");
  }

  // ---------- one site (always scoped to this partner)
  const site = await proofRepo.getOwnedSite(db, partner.id, siteId);
  if (!site) return notFound();
  const home = `/partner-ads/sites/${site.id}`;

  if (!area) {
    if (method !== "GET") return null;
    const keys = await proofRepo.ensureKeys(db, site.id, makeKeys);
    const [proofs, landing, pages, promo] = await Promise.all([proofRepo.listProofs(db, site.id), proofRepo.landingSummary(db, site.id), adsRepo.listPages(db, site.id), proofRepo.promotionSummary(db, site.id)]);
    const instr = instructions({ host: site.host, proofToken: keys.proof_token, publicKey: keys.public_key, baseUrl });
    const satisfied = proofSatisfied(settings.site_proof_policy, site, proofs);
    return page(renderMySite({ site, proofs, landing, pages, promo, instr, policy: settings.site_proof_policy, satisfied, canAddPages: pages.length < proofRepo.MAX_OWNED_PAGES, flash: flashOf() }));
  }
  if (area === "landings.csv" && !sub) {
    if (method !== "GET") return null;
    const safe = (v) => { const t = String(v ?? ""); return /^[=+\-@\t\r]/.test(t) ? `'${t}` : t; };
    const csv = (cells) => cells.map((c) => `"${safe(c).replace(/"/g, '""')}"`).join(",");
    const lines = [csv(["date_utc", "page", "landings"]), ...(await proofRepo.landingsByDay(db, site.id)).map((r) => csv([r.day, r.path, r.hits]))];
    const name = site.host.replace(/[^a-z0-9.-]/gi, "_");
    return new Response(`${lines.join("\r\n")}\r\n`, { status: 200, headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="landings-${name}.csv"`, "x-content-type-options": "nosniff", ...NO_STORE } });
  }
  if (method !== "POST") return null;

  if (area === "remove" && !sub) {
    const ok = await proofRepo.removePendingOwnedSite(db, { siteId: site.id, partnerId: partner.id });
    return ok ? go("/partner-ads/sites", `${site.host} was removed.`) : go(home, pend("cannot_remove"), "error");
  }

  if (area === "proof" && !sub) {
    const form = await readForm();
    const methodName = field(form, "method", 20);
    if (!METHODS.includes(methodName)) return go(home, pend("unknown_method"), "error");
    // Each check makes a request to the partner's own website or DNS: a partner cannot use it to hammer anything.
    const nowSec = Math.floor(Date.now() / 1000);
    if ((await repo.throttleHit(db, `pproof:${partner.id}`, PROOF_WINDOW_SECONDS, nowSec)) > PROOF_CHECKS_PER_WINDOW) return go(home, pend("too_many_checks"), "error");
    const r = await runProof(env, db, site, methodName, { page: cleanSitePath(field(form, "page", 200)) || "/", baseUrl });
    await repo.auditStatement(db, { actorType: "partner", actorId: partner.id, action: `site.proof_${methodName}_${r.ok ? "passed" : "failed"}`, entityType: "site", entityId: site.id, requestId }).run();
    if (r.ok && r.firstPass) {
      await notify(db, settings, { id: `proof:${site.id}:${methodName}:passed`, kind: "feed.proof_passed", token: "sites", title: `Proof passed: ${site.host}`, body: `${r.detail} (checked by the partner who owns the site)`, link: `/platform/ads/sites/${site.id}` });
      await proofRepo.notifyPartner(db, { id: `proof-ok:${site.id}:${methodName}`, partnerId: partner.id, kind: "site.proof_passed", title: `Ownership confirmed: ${site.host}`, body: "Staff have been told. Once they approve the site, other partners can promote your pages." });
    }
    // The owner proved control, so the hand-written owner-consent step is satisfied by the proof itself.
    if (r.ok && countsAsProof(settings.site_proof_policy, methodName) && !site.owner_consent_at) await proofRepo.recordProofConsent(db, site.id, methodName);
    if (r.ok && site.status === "approved" && settings.outside_site_tracking !== "off") await ensureBrowserKey(env, db, site.id, { a0: { actorId: partner.id, requestId } });
    // With site_auto_approve on, a proof that counts also approves the site (the same decision staff make by hand).
    const settled = r.ok ? await afterProofPassed(env, db, settings, site.id, methodName, { a0: { actorId: partner.id, requestId } }).catch(() => null) : null;
    return go(home, settled?.approved ? `${r.detail} Your site was approved automatically.` : r.detail, r.ok ? "success" : "error");
  }

  if (area === "proof" && sub === "rotate" && !subArea) {
    await proofRepo.ensureKeys(db, site.id, makeKeys);
    await proofRepo.rotateToken(db, site.id, newToken(), { actorId: partner.id, requestId });
    return go(home, "A new token was made. The old DNS record, file and meta tag no longer count: put the new values in place and check again.");
  }

  if (area === "pages" && !sub) {
    const form = await readForm();
    const p = cleanSitePath(form.get("path"));
    const title = field(form, "title", 120);
    const kind = field(form, "kind", 10) === "post" ? "post" : "page";
    if (!p) return go(home, pend("bad_path"), "error");
    if (title.length < 2) return go(home, pend("title_2_to_120"), "error");
    const res = await proofRepo.addOwnedPage(db, { siteId: site.id, partnerId: partner.id, path: p, title, kind });
    if (res === "exists") return go(home, pend("page_exists"), "error");
    if (res === "limit") return go(home, pend("page_limit"), "error");
    return go(home, "Page added. Once the site is approved, partners can promote it.");
  }

  if (area === "pages" && sub && ID.test(sub) && subArea === "status") {
    const form = await readForm();
    const status = field(form, "status", 10);
    if (!["active", "hidden"].includes(status)) return go(home, pend("not_allowed"), "error");
    const ok = await proofRepo.setOwnedPageStatus(db, { siteId: site.id, pageId: sub, status, partnerId: partner.id });
    return go(home, ok ? (status === "active" ? "Page is visible to promoters." : "Page is hidden from promoters.") : pend("not_allowed"), ok ? "success" : "error");
  }
  return null;
}
