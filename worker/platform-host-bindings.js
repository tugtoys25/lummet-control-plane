// Platform host bindings: lets STAFF serve a site from a hostname that customers may never claim, for example
//   - the root of a platform domain          lummet.app, www.lummet.app
//   - a name inside the portal's own zone    shop.lummet.com   (the portal host itself, lummet.com, stays protected)
// Migration 0116. Written against the same infra contract as site-domain-moves.js; `infra` and `redeploy` are injected.
//
// This is a SEPARATE, additive path. It does not use or change:
//   - the customer reservation rules (zone-domains.js reservedDomains / normalizeDomainInput / normalizeSubdomainInput),
//   - the site's platform address, platform_domain_id, host_label or tenants.host (the control plane keeps reaching the site there),
//   - customer custom domains (the `domains` table) or any existing route.
// A binding only ADDS a Worker route in the zone that already holds the hostname (and a proxied DNS record when nothing covers the
// name). It NEVER takes over a route that points at another Worker, never edits or deletes a DNS record it did not create, and
// never overwrites a customer's primary domain.
//
// Order (resumable; every step is idempotent):
//   1. dns      proxied record for the name unless one exists or a proxied wildcard covers it
//   2. route    `<host>/*` -> the site's Worker (refused when that pattern already points elsewhere)
//   3. check    https://<host>/ must answer; if not, the binding stays `pending` and verify() retries
//   4. primary  sites.primary_domain = host (only when requested and the site has no primary custom domain), then redeploy
import * as repo from "./repositories/platform-host-bindings.js";
import * as siteResources from "./repositories/site-resources.js";
import * as pd from "./platform-domains.js";
import { cnameTargetFor } from "./zone-domains.js";
import { isCustomHosted } from "./custom-hosting.js";
import { resolveResourceNames } from "./provisioning.js";
import { safeMessage } from "./platform-domains-admin.js";
import { probeBindingHost } from "./platform-host-probe.js";
import { addressIsOff } from "./repositories/platform-address.js";

export const PERMISSION = { area: "platform", resource: "platform_host_bindings", read: "read", manage: "update" };

const PROXIED_PLACEHOLDER = { type: "AAAA", content: "100::", ttl: 1, proxied: true };   // same record the wildcard uses (DEPLOYMENT.md)
const ALWAYS_DENIED = ["workers.dev", "pages.dev", "cloudflare.com", "localhost"];
const HOST_RE = /^(?=.{3,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]+)$/;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const fail = (error, status = 400, extra = {}) => ({ ok: false, error, status, ...extra });
const blocker = (code, message) => ({ code, message });
const gone = /not found|does not exist|10007/i;

export function normalizeBindingHost(input) {
  let host = String(input || "").trim().toLowerCase();
  if (!host || /\s/.test(host) || host.includes("*")) return { ok: false, error: "invalid_domain" };
  host = host.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").split(/[/?#]/)[0].replace(/:\d+$/, "").replace(/\.$/, "");
  try { host = new URL(`http://${host}`).hostname; } catch (_) { return { ok: false, error: "invalid_domain" }; }
  if (!HOST_RE.test(host) || IPV4.test(host)) return { ok: false, error: "invalid_domain" };
  return { ok: true, hostname: host };
}

const portalHost = (env) => { try { return env?.PORTAL_BASE_URL ? new URL(env.PORTAL_BASE_URL).hostname.toLowerCase() : null; } catch (_) { return null; } };

export function createPlatformHostBindingService({ infra, redeploy = async () => ({ ok: false, error: "redeploy_unavailable" }) }) {
  // ------------------------------------------------------------------ rules that need no network

  /** Names that can never be bound, by anyone. Returns a blocker or null. */
  async function hardDenied(env, hostname) {
    for (const r of ALWAYS_DENIED) if (hostname === r || hostname.endsWith(`.${r}`)) return blocker("host_not_allowed", `${hostname} is not a name Lummet can serve.`);
    if (hostname === portalHost(env)) return blocker("host_is_portal", `${hostname} is the control plane portal itself and cannot be given to a site.`);
    // The fallback origin customers point their CNAME at must never be taken by a site.
    const targets = new Set();
    if (env?.PLATFORM_CNAME_TARGET) targets.add(String(env.PLATFORM_CNAME_TARGET).toLowerCase().replace(/\.$/, ""));
    for (const d of await pd.listDomains(env)) targets.add(cnameTargetFor(env, d.hostname));
    if (targets.has(hostname)) return blocker("host_is_fallback_origin", `${hostname} is the address customers point their CNAME at; it cannot be given to a site.`);
    return null;
  }

  /** The Cloudflare zone that holds the hostname, in the platform account. Null when there is none. */
  async function resolveZone(env, hostname) {
    const rows = (await pd.listDomains(env))
      .filter((d) => hostname === d.hostname || hostname.endsWith(`.${d.hostname}`))
      .sort((a, b) => b.hostname.length - a.hostname.length);
    for (const d of rows) {
      const zoneId = d.cf_zone_id || (pd.normalizeHostname(env?.PLATFORM_DOMAIN_SUFFIX) === d.hostname ? env?.CF_ZONE_ID : null);
      if (zoneId) return { zoneId, zoneName: d.hostname, status: "active", via: "platform_domain" };
    }
    const labels = hostname.split(".");
    for (let i = 0; i <= labels.length - 2 && i < 4; i++) {
      const name = labels.slice(i).join(".");
      const z = await infra.findZoneByName(env, name);
      if (z) return { zoneId: z.zoneId, zoneName: z.name, status: z.status, via: "account_zone" };
    }
    return null;
  }

  // ------------------------------------------------------------------ evaluation (reads only)

  async function evaluate(env, { siteId, hostname: rawHost, makePrimary }) {
    const norm = normalizeBindingHost(rawHost);
    if (!norm.ok) return fail(norm.error, 422);
    const hostname = norm.hostname;
    const blockers = [];
    const warnings = [];

    const denied = await hardDenied(env, hostname);
    if (denied) blockers.push(denied);

    const site = await repo.getSite(env, siteId);
    if (!site) return fail("site_not_found", 404);
    const worker = await siteResources.findActiveResource(env, siteId, "worker");
    if (site.status !== "active") blockers.push(blocker("site_not_active", `The site is ${site.status}; only an active site can be given a host.`));
    if (!site.tenant_id) blockers.push(blocker("site_not_provisioned", "The site has no tenant yet (it has not finished provisioning)."));
    if (!worker) blockers.push(blocker("site_has_no_worker", "The site has no deployed Worker yet."));
    if (await isCustomHosted(env, siteId)) blockers.push(blocker("site_uses_own_cloudflare", "This site runs in the customer's own Cloudflare account; a platform host cannot route to it."));

    // ---- is the name free?
    const existing = await repo.findLiveByHost(env, hostname);
    if (existing) blockers.push(blocker("host_already_bound", existing.site_id === siteId ? `${hostname} is already bound to this site.` : `${hostname} is already bound to another site.`));
    if (await repo.customDomainHoldsHost(env, hostname)) blockers.push(blocker("host_is_customer_domain", `${hostname} is connected by a customer as a custom domain.`));
    if (await repo.tenantUsesHost(env, hostname)) blockers.push(blocker("host_is_site_address", `${hostname} is already a site's platform address.`));
    if (await repo.redirectHoldsHost(env, hostname)) blockers.push(blocker("host_is_reserved_redirect", `${hostname} is the old address of a moved site and is still reserved for it.`));
    for (const d of await pd.listDomains(env)) {
      if (!hostname.endsWith(`.${d.hostname}`)) continue;
      const label = hostname.slice(0, -(d.hostname.length + 1));
      if (label.includes(".")) continue;
      const holder = await repo.labelHeldOnDomain(env, { label, domainId: d.id, isDefault: d.is_default, exceptSiteId: null });
      if (holder) blockers.push(blocker("host_is_platform_address", holder === siteId ? `${hostname} is already this site's own platform address.` : `${hostname} is already another site's platform address.`));
    }

    // ---- the zone, and what Cloudflare already holds for the name (read-only calls)
    const plan = { dns: null, route: null };
    let zone = null;
    if (!denied) {
      zone = await resolveZone(env, hostname);
      if (!zone) blockers.push(blocker("zone_not_found", `No Cloudflare zone for ${hostname} was found in the platform account. Add the domain to the same Cloudflare account first.`));
      else if (zone.status !== "active") blockers.push(blocker("zone_not_active", `The zone ${zone.zoneName} is not active yet.`));
    }
    if (zone && zone.status === "active") {
      const access = await infra.probeZoneAccess(env, zone.zoneId);
      if (!access.ok) blockers.push(blocker("token_permissions", `The Cloudflare API token needs: ${access.missing.join(", ")} on ${zone.zoneName}.`));
      else {
        const records = await infra.listDnsRecords(env, zone.zoneId);
        const exact = records.filter((r) => String(r.name).toLowerCase() === hostname && ["A", "AAAA", "CNAME"].includes(r.type));
        if (exact.length) {
          if (exact.every((r) => r.proxied)) plan.dns = { action: "reuse", recordId: exact[0].id };
          else blockers.push(blocker("dns_not_proxied", `${hostname} has a DNS record that is not proxied (grey cloud). Turn the orange cloud on in Cloudflare DNS, or remove the record, then try again. Nothing was changed.`));
        } else {
          const parent = hostname.split(".").slice(1).join(".");
          const wildcard = records.find((r) => String(r.name).toLowerCase() === `*.${parent}` && r.proxied && ["A", "AAAA", "CNAME"].includes(r.type));
          plan.dns = wildcard ? { action: "covered", recordId: wildcard.id } : { action: "create" };
        }
        const routes = await infra.listWorkerRoutes(env, zone.zoneId);
        const hit = routes.find((r) => r.pattern === `${hostname}/*`);
        if (hit && worker && hit.script === worker.resource_name) plan.route = { action: "reuse", routeId: hit.id };
        else if (hit) blockers.push(blocker("route_in_use", `${hostname}/* already points to ${hit.script ? `the Worker ${hit.script}` : "nothing (a disabled route)"}. It was not changed.`));
        else plan.route = { action: "create" };
      }
    }

    // ---- the root of a platform domain: a site there can set cookies that every customer site on the domain receives
    for (const d of await pd.listDomains(env)) {
      if (hostname === d.hostname || hostname === `www.${d.hostname}`) {
        warnings.push(`${hostname} is the root of the platform domain ${d.hostname}. A site served there can set cookies for every customer site on *.${d.hostname}. Only bind a site you fully trust.`);
        break;
      }
    }

    // ---- primary domain decision
    let wantPrimary = false;
    const platformHost = site.tenant_id ? (await resolveResourceNames(env, site)).host : null;
    const primaryIsPlatform = !site.primary_domain || site.primary_domain === platformHost;
    const requested = makePrimary === undefined || makePrimary === null ? primaryIsPlatform : !!makePrimary;
    if (requested) {
      if (await repo.hasActivePrimaryCustomDomain(env, siteId)) warnings.push("The site has a primary custom domain; it stays primary and this host is added as an extra address.");
      else { wantPrimary = true; if (!primaryIsPlatform) warnings.push(`The site's current primary address (${site.primary_domain}) will be replaced; it is remembered and restored if you remove this binding.`); }
    }

    const effects = [
      `${hostname} will serve the site "${site.name}" from its own Worker${zone ? ` (zone ${zone.zoneName})` : ""}.`,
      plan.dns?.action === "create" ? "A proxied DNS record is created for it." : "No DNS record is created or changed.",
      "The site keeps its normal platform address; nothing existing is removed or redirected.",
      wantPrimary ? `${hostname} becomes the site's primary address and the site is redeployed so it learns its URL.` : "The site's primary address is not changed."
    ];
    return { ok: true, hostname, site, worker, zone, plan, wantPrimary, blockers, warnings, effects };
  }

  async function preview(env, input) {
    const e = await evaluate(env, input);
    if (!e.ok) return e;
    return { ok: true, hostname: e.hostname, siteId: e.site.id, siteName: e.site.name, zone: e.zone ? { id: e.zone.zoneId, name: e.zone.zoneName } : null, dns: e.plan.dns, route: e.plan.route, makesPrimary: e.wantPrimary, effects: e.effects, warnings: e.warnings, blockers: e.blockers };
  }

  // ------------------------------------------------------------------ bind / run / verify / remove

  async function bind(env, { siteId, hostname, makePrimary, confirmHostname, actorId }) {
    const e = await evaluate(env, { siteId, hostname, makePrimary });
    if (!e.ok) return e;
    if (e.blockers.length) return fail("binding_blocked", 409, { blockers: e.blockers });
    if (String(confirmHostname || "").trim().toLowerCase() !== e.hostname) return fail("confirmation_required", 422, { detail: `Type the host (${e.hostname}) to confirm.` });
    const row = await repo.insert(env, { id: crypto.randomUUID(), hostname: e.hostname, siteId, zoneId: e.zone.zoneId, zoneName: e.zone.zoneName, workerName: e.worker.resource_name, wantPrimary: e.wantPrimary, createdBy: actorId });
    if (!row) return fail("binding_blocked", 409, { blockers: [blocker("host_already_bound", `${e.hostname} is already bound.`)] });
    const result = await run(env, row.id);
    return result.ok ? { ...result, warnings: [...e.warnings, ...(result.warnings || [])] } : result;
  }

  async function stepDns(env, b) {
    const records = await infra.listDnsRecords(env, b.zone_id);
    const exact = records.filter((r) => String(r.name).toLowerCase() === b.hostname && ["A", "AAAA", "CNAME"].includes(r.type));
    if (exact.length) {
      if (!exact.every((r) => r.proxied)) throw new Error(`${b.hostname} has a DNS record that is not proxied; turn the orange cloud on and verify again`);
      return;                                                   // theirs (or ours from an earlier run): reuse, never edit
    }
    const parent = b.hostname.split(".").slice(1).join(".");
    if (records.some((r) => String(r.name).toLowerCase() === `*.${parent}` && r.proxied && ["A", "AAAA", "CNAME"].includes(r.type))) return;
    const created = await infra.createDnsRecord(env, b.zone_id, { name: b.hostname, ...PROXIED_PLACEHOLDER });
    await repo.update(env, b.id, { dns_record_id: created.id, dns_created: true });
  }

  async function stepRoute(env, b) {
    const routes = await infra.listWorkerRoutes(env, b.zone_id);
    const hit = routes.find((r) => r.pattern === `${b.hostname}/*`);
    if (hit) {
      if (hit.script !== b.worker_name) throw new Error(`route_in_use: ${b.hostname}/* points to ${hit.script || "nothing"}; it was not changed`);
      if (!b.route_id) await repo.update(env, b.id, { route_id: hit.id });
      return;
    }
    const r = await infra.ensureWorkerRoute(env, { pattern: `${b.hostname}/*`, workerName: b.worker_name, zoneId: b.zone_id });
    await repo.update(env, b.id, { route_id: r.routeId, route_created: true });
  }

  /** Runs whatever is left. Safe to call again after a failure or while pending. */
  async function run(env, id) {
    let b = await repo.get(env, id);
    if (!b) return fail("not_found", 404);
    if (b.status === "removed") return fail("binding_removed", 409);
    const site = await repo.getSite(env, b.site_id);
    if (!site || site.status === "deleted") return fail("site_not_found", 404);
    const warnings = [];

    for (const [key, fn] of [["dns", stepDns], ["route", stepRoute]]) {
      try { await fn(env, await repo.get(env, id)); }
      catch (err) {
        await repo.update(env, id, { status: "failed", last_error: `${key}: ${safeMessage(err)}` });
        return fail("binding_failed", 502, { step: key, detail: safeMessage(err), bindingId: id, state: "failed" });
      }
    }

    const probe = await probeBindingHost(infra, env, b);
    if (probe.note) warnings.push(probe.note);
    if (!probe.ok) {
      const detail = probe.problems?.length
        ? `${probe.problems.join(" ")} Verify again after fixing it.`
        : `https://${b.hostname}/ did not answer yet (status ${probe.statusCode ?? "unreachable"}). The route is in place; DNS and the certificate can take a few minutes. Verify again shortly.`;
      await repo.update(env, id, { status: "pending", last_error: `check: ${detail}`.slice(0, 300) });
      return { ok: true, state: "pending", bindingId: id, detail, warnings };
    }

    b = await repo.get(env, id);
    if (b.want_primary && !b.made_primary) {
      if (await repo.hasActivePrimaryCustomDomain(env, b.site_id)) warnings.push("The site has a primary custom domain, so this host was not made primary.");
      else {
        const fresh = await repo.getSite(env, b.site_id);
        await repo.setSitePrimary(env, b.site_id, b.hostname);
        b = await repo.update(env, id, { made_primary: true, previous_primary: fresh.primary_domain || null });
        const r = await redeploy(env, b.site_id);
        if (!r?.ok) { warnings.push(`The host is live, but the redeploy did not start (${r?.error || "unknown"}). Verify again to retry.`); await repo.update(env, id, { status: "active", last_error: `redeploy: ${r?.error || "unknown"}` }); return { ok: true, state: "active", bindingId: id, warnings }; }
      }
    } else if (b.made_primary && /^redeploy:/.test(b.last_error || "")) {
      const r = await redeploy(env, b.site_id);                // a verify after a failed redeploy
      if (!r?.ok) { warnings.push(`The redeploy still did not start (${r?.error || "unknown"}).`); return { ok: true, state: "active", bindingId: id, warnings }; }
    }
    await repo.update(env, id, { status: "active", last_error: null });
    return { ok: true, state: "active", bindingId: id, warnings };
  }

  async function verify(env, id) { return run(env, id); }

  async function remove(env, id, { confirmHostname } = {}) {
    const b = await repo.get(env, id);
    if (!b) return fail("not_found", 404);
    if (b.status === "removed") return { ok: true, unchanged: true, warnings: [] };
    if (String(confirmHostname || "").trim().toLowerCase() !== b.hostname) return fail("confirmation_required", 422, { detail: `Type the host (${b.hostname}) to confirm.` });
    const warnings = [];
    const site = await repo.getSite(env, b.site_id);
    if (site && site.status !== "deleted" && b.made_primary && site.primary_domain === b.hostname && await addressIsOff(env, b.site_id)) {
      return fail("platform_address_off", 409, { detail: "The site's platform address is turned off, and removing this host would make that address primary again. Turn the platform address back on first." });
    }

    // 1. the site stops announcing this host as its own address (only if it still does), before anything is taken away
    if (site && site.status !== "deleted" && b.made_primary && site.primary_domain === b.hostname) {
      const back = b.previous_primary || (await resolveResourceNames(env, site)).host;
      await repo.setSitePrimary(env, b.site_id, back);
      const r = await redeploy(env, b.site_id);
      if (!r?.ok) warnings.push(`Redeploy the site so it learns its address again (${r?.error || "it did not start"}).`);
    }
    // 2. then the route and the DNS record, but only the ones this feature created
    if (b.route_created && b.route_id) {
      try { await infra.deleteWorkerRoute(env, b.route_id, { zoneId: b.zone_id }); }
      catch (err) { if (!gone.test(String(err?.message))) return fail("provider_error", 502, { detail: safeMessage(err) }); }
    }
    if (b.dns_created && b.dns_record_id) {
      try { await infra.deleteDnsRecord(env, b.zone_id, b.dns_record_id); }
      catch (err) { if (!gone.test(String(err?.message))) return fail("provider_error", 502, { detail: safeMessage(err) }); }
    }
    await repo.update(env, id, { status: "removed", removed_at: new Date().toISOString(), route_id: null, dns_record_id: null });
    return { ok: true, warnings };
  }

  return { preview, bind, verify, remove, list: (env, opts) => repo.list(env, opts), __internal: { resolveZone, hardDenied } };
}
