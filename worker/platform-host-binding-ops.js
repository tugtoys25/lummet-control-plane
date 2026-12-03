// Platform host binding operations, built ON TOP of the merged binding service (worker/platform-host-bindings.js, unchanged):
//   1. transfer        move a binding to another site in one step (repoints only the route the binding created)
//   2. change primary  make the bound host the site's primary address, or give the platform address back, keeping the binding
//   3. re-check        read-only health check of one binding or all of them
//   4. history         the audit trail of one binding
//   5. bulk bind / remove several hosts of one site at once (e.g. the apex and www)
//
// Nothing here changes bind, verify or remove. Bulk calls them. The same rules hold:
//   - every change has a preview that changes nothing and lists every blocker, then a typed confirmation;
//   - a Cloudflare route is only changed when this feature created it and it still looks exactly as it left it;
//   - a DNS record is never touched here (a binding's record belongs to the host, not to the site);
//   - sites.primary_domain is the only site column written, and domains.is_primary (customer domains) never is.
// `infra` and `redeploy` are injected, like the base service.
import * as base from "./repositories/platform-host-bindings.js";
import * as ops from "./repositories/platform-host-binding-ops.js";
import * as siteResources from "./repositories/site-resources.js";
import { isCustomHosted } from "./custom-hosting.js";
import { resolveResourceNames } from "./provisioning.js";
import { safeMessage } from "./platform-domains-admin.js";
import { normalizeBindingHost } from "./platform-host-bindings.js";
import { probeBindingHost } from "./platform-host-probe.js";
import { addressIsOff } from "./repositories/platform-address.js";

export const MAX_BULK = 10;
export const CHECK_BATCH = 20;

const fail = (error, status = 400, extra = {}) => ({ ok: false, error, status, ...extra });
const blocker = (code, message) => ({ code, message });
const finding = (severity, code, message) => ({ severity, code, message });
const ADDRESS_TYPES = ["A", "AAAA", "CNAME"];

const ACTION_LABEL = { bind: "Bound", verify: "Verified", remove: "Removed", transfer: "Transferred", primary: "Primary address changed" };

/** "a.com, www.a.com" or an array -> { hosts (unique, normalized), invalid } */
export function parseHostList(input) {
  const raw = Array.isArray(input) ? input : String(input || "").split(/[\s,;]+/);
  const hosts = [];
  const invalid = [];
  for (const item of raw.map((x) => String(x || "").trim()).filter(Boolean)) {
    const n = normalizeBindingHost(item);
    if (!n.ok) invalid.push(item);
    else if (!hosts.includes(n.hostname)) hosts.push(n.hostname);
  }
  return { hosts, invalid };
}
const phraseFor = (hosts) => [...hosts].sort().join(", ");
const phraseMatches = (typed, hosts) => {
  const { hosts: got, invalid } = parseHostList(typed);
  return !invalid.length && phraseFor(got) === phraseFor(hosts);
};

export function createPlatformHostBindingOps({ infra, redeploy = async () => ({ ok: false, error: "redeploy_unavailable" }), service }) {
  const platformHostOf = async (env, site) => {
    try { return site?.tenant_id ? (await resolveResourceNames(env, site)).host : null; } catch (_) { return null; }
  };

  /** Gives the binding's host to the site as its primary address (DB first, then the redeploy), remembering what it replaces. */
  async function makePrimaryFor(env, b, site, warnings) {
    const fresh = await base.getSite(env, site.id);
    let previous = fresh?.primary_domain || null;
    const other = await ops.otherPrimaryBinding(env, site.id, b.id);
    if (other && fresh?.primary_domain === other.hostname) {
      previous = other.previous_primary || null;                    // keep the ORIGINAL address, not the other binding's host
      await ops.setState(env, other.id, { madePrimary: false, wantPrimary: false, previousPrimary: null });
    }
    await base.setSitePrimary(env, site.id, b.hostname);
    await ops.setState(env, b.id, { madePrimary: true, wantPrimary: true, previousPrimary: previous });
    const r = await redeploy(env, site.id);
    if (!r?.ok) {
      warnings.push(`The host is now the primary address, but the redeploy did not start (${r?.error || "unknown"}). Run Verify to retry it.`);
      await ops.setState(env, b.id, { lastError: `redeploy: ${r?.error || "unknown"}` });
    }
    return r;
  }

  /** Gives the site its earlier primary address back (or its platform address) and redeploys it. */
  async function restorePrimaryFor(env, b, site, warnings) {
    const back = b.previous_primary || (await platformHostOf(env, site));
    await base.setSitePrimary(env, site.id, back);
    await ops.setState(env, b.id, { madePrimary: false, wantPrimary: false, previousPrimary: null });
    const r = await redeploy(env, site.id);
    if (!r?.ok) warnings.push(`Redeploy the site so it learns its address again (${r?.error || "it did not start"}).`);
    return back;
  }

  /** Same decision bind() makes for the primary address of a site that is about to receive the host. */
  async function primaryDecision(env, site, makePrimary, warnings) {
    const platformHost = await platformHostOf(env, site);
    const primaryIsPlatform = !site.primary_domain || site.primary_domain === platformHost;
    const requested = makePrimary === undefined || makePrimary === null ? primaryIsPlatform : !!makePrimary;
    if (!requested) return false;
    if (await base.hasActivePrimaryCustomDomain(env, site.id)) { warnings.push("The site has a primary custom domain; it stays primary and this host is added as an extra address."); return false; }
    if (!primaryIsPlatform) warnings.push(`The site's current primary address (${site.primary_domain}) will be replaced; it is remembered and restored if you remove this binding.`);
    return true;
  }

  // ================================================================== 1. transfer

  async function evaluateTransfer(env, id, { toSiteId, makePrimary }) {
    const b = await base.get(env, id);
    if (!b) return fail("not_found", 404);
    if (b.status === "removed") return fail("binding_removed", 409);
    const site = await base.getSite(env, toSiteId);
    if (!site) return fail("site_not_found", 404);
    const oldSite = await base.getSite(env, b.site_id);
    const blockers = [];
    const warnings = [];

    if (b.site_id === toSiteId) blockers.push(blocker("same_site", `${b.hostname} is already bound to this site.`));
    if (b.status !== "active") blockers.push(blocker("binding_not_active", `The binding is ${b.status}. Verify it first, so you know it is live before it is moved.`));
    const denied = service?.__internal?.hardDenied ? await service.__internal.hardDenied(env, b.hostname) : null;
    if (denied) blockers.push(denied);

    // ---- the receiving site must satisfy the same conditions as for a new binding
    const worker = await siteResources.findActiveResource(env, toSiteId, "worker");
    if (site.status !== "active") blockers.push(blocker("site_not_active", `The site is ${site.status}; only an active site can be given a host.`));
    if (!site.tenant_id) blockers.push(blocker("site_not_provisioned", "The site has no tenant yet (it has not finished provisioning)."));
    if (!worker) blockers.push(blocker("site_has_no_worker", "The site has no deployed Worker yet."));
    if (await isCustomHosted(env, toSiteId)) blockers.push(blocker("site_uses_own_cloudflare", "This site runs in the customer's own Cloudflare account; a platform host cannot route to it."));

    // ---- the route: only one this binding created may be repointed
    const plan = { route: null, dns: { action: "unchanged" } };
    if (!b.route_created || !b.route_id) blockers.push(blocker("route_not_owned", "This binding reused a route that already existed, so it cannot be repointed safely. Remove the binding and bind the host to the other site instead."));
    if (typeof infra.repointWorkerRoute !== "function") blockers.push(blocker("transfer_unsupported", "This infrastructure provider cannot repoint a route."));
    if (b.route_created && b.route_id && typeof infra.repointWorkerRoute === "function") {
      const access = await infra.probeZoneAccess(env, b.zone_id);
      if (!access.ok) blockers.push(blocker("token_permissions", `The Cloudflare API token needs: ${access.missing.join(", ")} on ${b.zone_name || "the zone"}.`));
      else {
        const pattern = `${b.hostname}/*`;
        const routes = await infra.listWorkerRoutes(env, b.zone_id);
        const mine = routes.find((r) => r.id === b.route_id);
        if (!mine) {
          const other = routes.find((r) => r.pattern === pattern);
          blockers.push(other
            ? blocker("route_changed_outside", `The route recorded for ${b.hostname} was replaced in Cloudflare by another one (${other.script ? `the Worker ${other.script}` : "no Worker"}). It was not changed.`)
            : blocker("route_missing", `The Cloudflare route for ${b.hostname} no longer exists. Run Verify to recreate it, then transfer.`));
        } else if (mine.pattern !== pattern) blockers.push(blocker("route_changed_outside", `The route now has the pattern ${mine.pattern}. It was not changed.`));
        else if (worker && mine.script === worker.resource_name) plan.route = { action: "already_pointing", routeId: mine.id };   // a transfer that stopped half-way: resume
        else if (mine.script === b.worker_name) plan.route = { action: "repoint", routeId: mine.id };
        else blockers.push(blocker("route_changed_outside", `The route now points to ${mine.script ? `the Worker ${mine.script}` : "nothing"}, not to the site's Worker. It was not changed.`));
      }
    }

    // ---- the primary address of both sites
    const restoreOld = !!(b.made_primary && oldSite && oldSite.status !== "deleted" && oldSite.primary_domain === b.hostname);
    if (restoreOld && await addressIsOff(env, oldSite.id)) blockers.push(blocker("platform_address_off", `${oldSite.name}'s platform address is turned off, and this transfer would make it primary again. Turn that address on first.`));
    const wantPrimary = site.status === "active" && site.tenant_id ? await primaryDecision(env, site, makePrimary, warnings) : false;

    const effects = [
      `${b.hostname} is repointed from ${oldSite?.name || b.site_id} to "${site.name}": the route changes Worker in place, so there is no gap and no DNS change.`,
      restoreOld ? `${oldSite.name} gets its earlier primary address back and is redeployed.` : `${oldSite?.name || "The current site"}'s primary address is not changed.`,
      wantPrimary ? `${b.hostname} becomes "${site.name}"'s primary address and that site is redeployed.` : `"${site.name}"'s primary address is not changed.`,
      `"${site.name}" keeps its normal platform address.`
    ];
    return { ok: true, binding: b, site, oldSite, worker, plan, restoreOld, wantPrimary, blockers, warnings, effects };
  }

  async function previewTransfer(env, id, input) {
    const e = await evaluateTransfer(env, id, input);
    if (!e.ok) return e;
    return { ok: true, bindingId: id, hostname: e.binding.hostname, fromSiteId: e.binding.site_id, fromSiteName: e.oldSite?.name || null, toSiteId: e.site.id, toSiteName: e.site.name, route: e.plan.route, makesPrimary: e.wantPrimary, restoresOldPrimary: e.restoreOld, effects: e.effects, warnings: e.warnings, blockers: e.blockers };
  }

  async function transfer(env, id, { toSiteId, makePrimary, confirmHostname }) {
    const e = await evaluateTransfer(env, id, { toSiteId, makePrimary });
    if (!e.ok) return e;
    if (e.blockers.length) return fail("transfer_blocked", 409, { blockers: e.blockers, bindingId: id });
    const b = e.binding;
    if (String(confirmHostname || "").trim().toLowerCase() !== b.hostname) return fail("confirmation_required", 422, { detail: `Type the host (${b.hostname}) to confirm.`, bindingId: id });
    const warnings = [...e.warnings];

    // 1. Cloudflare: repoint the route this binding created. Nothing else has changed yet, so a failure here changes nothing.
    if (e.plan.route.action === "repoint") {
      try { await infra.repointWorkerRoute(env, b.route_id, { pattern: `${b.hostname}/*`, workerName: e.worker.resource_name, zoneId: b.zone_id }); }
      catch (err) { return fail("provider_error", 502, { step: "route", detail: safeMessage(err), bindingId: id }); }
    }
    // 2. DB: the old site stops announcing the host (before the binding leaves it), then the binding belongs to the new site.
    if (e.restoreOld) await base.setSitePrimary(env, b.site_id, b.previous_primary || (await platformHostOf(env, e.oldSite)));
    await ops.reassign(env, id, { siteId: toSiteId, workerName: e.worker.resource_name, wantPrimary: e.wantPrimary });
    // 3. the old site learns its address again
    if (e.restoreOld) {
      const r = await redeploy(env, e.oldSite.id);
      if (!r?.ok) warnings.push(`Redeploy ${e.oldSite.name} so it learns its address again (${r?.error || "it did not start"}).`);
    }
    // 4. the host must answer before the new site is told it is primary (the same order bind() uses)
    const probe = await probeBindingHost(infra, env, b);
    if (probe.note) warnings.push(probe.note);
    if (!probe.ok) {
      const detail = `https://${b.hostname}/ did not answer yet (status ${probe.statusCode ?? "unreachable"}). The route now points at the new site. Verify again shortly${e.wantPrimary ? "; the primary address is set then" : ""}.`;
      await ops.setState(env, id, { status: "pending", lastError: `check: ${detail}`.slice(0, 300) });
      return { ok: true, state: "pending", bindingId: id, detail, warnings };
    }
    if (e.wantPrimary) await makePrimaryFor(env, await base.get(env, id), e.site, warnings);
    const now = await base.get(env, id);
    await ops.setState(env, id, { status: "active", lastError: /^redeploy:/.test(now?.last_error || "") ? now.last_error : null });
    return { ok: true, state: "active", bindingId: id, warnings };
  }

  // ================================================================== 2. change primary

  async function evaluatePrimary(env, id, { primary }) {
    const b = await base.get(env, id);
    if (!b) return fail("not_found", 404);
    if (b.status === "removed") return fail("binding_removed", 409);
    const site = await base.getSite(env, b.site_id);
    const blockers = [];
    const warnings = [];
    if (!site || site.status === "deleted") return fail("site_not_found", 404);
    if (site.status !== "active") blockers.push(blocker("site_not_active", `The site is ${site.status}.`));
    const platformHost = await platformHostOf(env, site);
    const isPrimaryNow = site.primary_domain === b.hostname;
    let unchanged = false;
    const effects = [];

    if (primary) {
      if (isPrimaryNow) { unchanged = true; effects.push(`${b.hostname} is already the site's primary address. Nothing changes.`); }
      else {
        if (b.status !== "active") blockers.push(blocker("binding_not_active", `The binding is ${b.status}. Verify it first; only a live host can become the primary address.`));
        if (await base.hasActivePrimaryCustomDomain(env, b.site_id)) blockers.push(blocker("site_has_primary_custom_domain", "The site has a primary custom domain, which stays primary. Change that domain first if this host should replace it."));
        const other = await ops.otherPrimaryBinding(env, b.site_id, b.id);
        if (other && site.primary_domain === other.hostname) warnings.push(`${other.hostname} is the primary address now; this host replaces it, and removing either binding later restores the original address.`);
        else if (site.primary_domain && site.primary_domain !== platformHost) warnings.push(`The site's current primary address (${site.primary_domain}) will be replaced; it is remembered and restored if you revert or remove this binding.`);
        effects.push(`${b.hostname} becomes the site's primary address and the site is redeployed so it learns its URL.`, "The binding itself (route, DNS) is not touched.");
      }
    } else if (!isPrimaryNow) {
      unchanged = true;
      effects.push(`${b.hostname} is not the site's primary address. Nothing changes.`);
    } else if (await addressIsOff(env, b.site_id)) {
      blockers.push(blocker("platform_address_off", "The site's platform address is turned off. Turn it on first; giving it back as the primary address would announce an address that no longer serves the site."));
    } else if (!b.made_primary) {
      blockers.push(blocker("primary_not_set_by_binding", `${b.hostname} was made the primary address outside this binding, so it is not reverted from here.`));
    } else {
      const back = b.previous_primary || platformHost;
      effects.push(`The site's primary address goes back to ${back || "its platform address"} and the site is redeployed.`, `${b.hostname} stays bound and keeps serving the site.`);
    }
    return { ok: true, binding: b, site, unchanged, blockers, warnings, effects };
  }

  async function previewPrimary(env, id, { primary }) {
    const e = await evaluatePrimary(env, id, { primary });
    if (!e.ok) return e;
    return { ok: true, bindingId: id, hostname: e.binding.hostname, siteName: e.site.name, primary: !!primary, unchanged: e.unchanged, effects: e.effects, warnings: e.warnings, blockers: e.blockers };
  }

  async function setPrimary(env, id, { primary, confirmHostname }) {
    const e = await evaluatePrimary(env, id, { primary });
    if (!e.ok) return e;
    if (e.blockers.length) return fail("primary_blocked", 409, { blockers: e.blockers, bindingId: id });
    if (e.unchanged) return { ok: true, unchanged: true, bindingId: id, state: e.binding.status, warnings: [] };
    const b = e.binding;
    if (String(confirmHostname || "").trim().toLowerCase() !== b.hostname) return fail("confirmation_required", 422, { detail: `Type the host (${b.hostname}) to confirm.`, bindingId: id });
    const warnings = [...e.warnings];
    if (primary) await makePrimaryFor(env, b, e.site, warnings);
    else await restorePrimaryFor(env, b, e.site, warnings);
    return { ok: true, state: (await base.get(env, id)).status, bindingId: id, warnings };
  }

  // ================================================================== 3. re-check (reads only)

  async function zoneState(env, zoneId, cache) {
    if (!cache.has(zoneId)) {
      try { cache.set(zoneId, { routes: await infra.listWorkerRoutes(env, zoneId), records: await infra.listDnsRecords(env, zoneId) }); }
      catch (err) { cache.set(zoneId, { error: safeMessage(err) }); }
    }
    return cache.get(zoneId);
  }

  async function checkOne(env, b, cache) {
    const findings = [];
    const site = await base.getSite(env, b.site_id);
    if (!site || site.status === "deleted") findings.push(finding("error", "site_deleted", "The site was deleted but this binding is still live."));
    else if (site.status !== "active") findings.push(finding("warning", "site_not_active", `The site is ${site.status}.`));
    if (b.status === "failed") findings.push(finding("error", "binding_failed", b.last_error || "A step failed. Run Verify."));
    else if (b.status === "pending") findings.push(finding("warning", "binding_pending", "The host has not answered yet. Run Verify."));

    const zone = await zoneState(env, b.zone_id, cache);
    if (zone.error) findings.push(finding("error", "zone_unreachable", `Cloudflare could not be read for ${b.zone_name || "the zone"}: ${zone.error}`));
    else {
      const hit = zone.routes.find((r) => r.pattern === `${b.hostname}/*`);
      if (!hit) findings.push(finding("error", "route_missing", `The route ${b.hostname}/* no longer exists in Cloudflare. Run Verify to recreate it.`));
      else if (hit.script !== b.worker_name) findings.push(finding("error", "route_points_elsewhere", `The route ${b.hostname}/* points to ${hit.script ? `the Worker ${hit.script}` : "nothing"}, not to the site's Worker (${b.worker_name}).`));
      else if (b.route_id && hit.id !== b.route_id) findings.push(finding("warning", "route_replaced", "The route works, but it is not the one this binding recorded (it was recreated outside)."));

      const exact = zone.records.filter((r) => String(r.name).toLowerCase() === b.hostname && ADDRESS_TYPES.includes(r.type));
      const parent = b.hostname.split(".").slice(1).join(".");
      const covered = zone.records.some((r) => String(r.name).toLowerCase() === `*.${parent}` && r.proxied && ADDRESS_TYPES.includes(r.type));
      if (exact.length && !exact.every((r) => r.proxied)) findings.push(finding("error", "dns_not_proxied", `The DNS record for ${b.hostname} is not proxied (grey cloud).`));
      else if (!exact.length && !covered) findings.push(finding("error", "dns_missing", `No DNS record covers ${b.hostname}. Run Verify to recreate it.`));
      else if (b.dns_created && b.dns_record_id && !zone.records.some((r) => r.id === b.dns_record_id)) findings.push(finding("warning", "dns_record_replaced", "The DNS record this binding created was deleted, but another record covers the host."));
    }

    const probe = await probeBindingHost(infra, env, b);
    if (probe.ok && probe.note) findings.push(finding("info", "verified_by_configuration", probe.note));
    else if (!probe.ok) findings.push(finding("error", "not_answering", probe.problems?.length ? probe.problems.join(" ") : `https://${b.hostname}/ answered with status ${probe.statusCode ?? "unreachable"}${probe.access ? ` (access: ${probe.access})` : ""}.`));

    if (site && b.made_primary && site.primary_domain !== b.hostname) findings.push(finding("warning", "primary_changed", `The site's primary address is ${site.primary_domain || "empty"}, no longer this host.`));
    return { bindingId: b.id, hostname: b.hostname, siteId: b.site_id, siteName: site?.name || null, status: b.status, healthy: !findings.some((f) => f.severity === "error"), findings };
  }

  async function check(env, id) {
    const b = await base.get(env, id);
    if (!b) return fail("not_found", 404);
    if (b.status === "removed") return fail("binding_removed", 409);
    const one = await checkOne(env, b, new Map());
    return { ok: true, results: [one], summary: { checked: 1, unhealthy: one.healthy ? 0 : 1 }, hasMore: false, nextOffset: null };
  }

  /** One page of live bindings per call (Cloudflare reads are shared per zone); the caller asks for the next page until hasMore is false. */
  async function checkAll(env, { offset = 0, limit = CHECK_BATCH } = {}) {
    const size = Math.max(1, Math.min(Number(limit) || CHECK_BATCH, 25));
    const start = Math.max(0, Number(offset) || 0);
    const rows = await ops.listLive(env, { limit: size + 1, offset: start });
    const page = rows.slice(0, size);
    const cache = new Map();
    const results = [];
    for (const b of page) results.push(await checkOne(env, b, cache));
    const hasMore = rows.length > size;
    return { ok: true, results, summary: { checked: results.length, unhealthy: results.filter((r) => !r.healthy).length }, hasMore, nextOffset: hasMore ? start + size : null };
  }

  // ================================================================== 4. history

  async function history(env, id) {
    const b = await base.get(env, id);
    if (!b) return fail("not_found", 404);
    const rows = await ops.history(env, id);
    return {
      ok: true,
      binding: { id: b.id, hostname: b.hostname, siteId: b.site_id, status: b.status, createdBy: b.created_by || null, createdAt: b.created_at || null, removedAt: b.removed_at || null },
      events: rows.map((r) => ({ at: r.created_at, action: r.action, label: ACTION_LABEL[r.action] || r.action, by: r.admin_email || (r.admin_id ? `admin #${r.admin_id}` : "system"), success: !!r.success, error: r.error_message || null, note: r.reason || null }))
    };
  }

  // ================================================================== 5. bulk

  function readBulk({ hostnames, primaryHost }) {
    const { hosts, invalid } = parseHostList(hostnames);
    if (invalid.length) return fail("invalid_domain", 422, { detail: `Not a valid host: ${invalid.join(", ")}` });
    if (!hosts.length) return fail("no_hosts", 422, { detail: "Give at least one host." });
    if (hosts.length > MAX_BULK) return fail("too_many_hosts", 422, { detail: `At most ${MAX_BULK} hosts per request.` });
    let primary = null;
    if (primaryHost) {
      const n = normalizeBindingHost(primaryHost);
      if (!n.ok || !hosts.includes(n.hostname)) return fail("primary_host_not_in_list", 422, { detail: "The primary host must be one of the listed hosts." });
      primary = n.hostname;
    }
    return { ok: true, hosts, primary };
  }

  async function previewBulkBind(env, { siteId, hostnames, primaryHost }) {
    const p = readBulk({ hostnames, primaryHost });
    if (!p.ok) return p;
    const items = [];
    for (const host of p.hosts) {
      const r = await service.preview(env, { siteId, hostname: host, makePrimary: host === p.primary });   // false for every other host: one primary at most
      if (!r.ok) return r;
      items.push({ hostname: r.hostname, siteName: r.siteName, effects: r.effects, warnings: r.warnings, blockers: r.blockers, makesPrimary: r.makesPrimary });
    }
    const blocked = items.filter((i) => i.blockers.length);
    return { ok: true, siteId, siteName: items[0]?.siteName || null, items, blocked: blocked.length, canProceed: !blocked.length, confirmPhrase: phraseFor(p.hosts) };
  }

  /** All-or-nothing preflight: nothing is created unless every host passes. After that each host is bound on its own and can be verified on its own. */
  async function bulkBind(env, { siteId, hostnames, primaryHost, confirmPhrase, actorId }) {
    const p = await previewBulkBind(env, { siteId, hostnames, primaryHost });
    if (!p.ok) return p;
    if (!p.canProceed) return fail("binding_blocked", 409, { items: p.items.filter((i) => i.blockers.length) });
    const { hosts, primary } = readBulk({ hostnames, primaryHost });
    if (!phraseMatches(confirmPhrase, hosts)) return fail("confirmation_required", 422, { detail: `Type the hosts (${p.confirmPhrase}) to confirm.` });
    const results = [];
    for (const host of hosts) {
      const r = await service.bind(env, { siteId, hostname: host, makePrimary: host === primary, confirmHostname: host, actorId });
      results.push({ hostname: host, ok: !!r.ok, status: r.status || 200, state: r.state || null, bindingId: r.bindingId || null, error: r.ok ? null : r.error, detail: r.detail || null, warnings: r.warnings || [] });
    }
    if (!results.some((r) => r.ok)) return fail("bulk_failed", 502, { results });
    return { ok: true, partial: results.some((r) => !r.ok), results };
  }

  async function previewBulkRemove(env, { hostnames }) {
    const p = readBulk({ hostnames });
    if (!p.ok) return p;
    const items = [];
    for (const host of p.hosts) {
      const b = await base.findLiveByHost(env, host);
      if (!b) { items.push({ hostname: host, bindingId: null, effects: [], warnings: [], blockers: [blocker("not_bound", `${host} has no live binding.`)] }); continue; }
      const site = await base.getSite(env, b.site_id);
      const effects = [`${host} stops serving ${site?.name || b.site_id}.`];
      if (b.made_primary && site && site.primary_domain === host) effects.push("The site's earlier primary address is restored and the site is redeployed.");
      effects.push(b.route_created ? "The Cloudflare route this binding created is deleted." : "The Cloudflare route is left alone (it existed before the binding).");
      effects.push(b.dns_created ? "The DNS record this binding created is deleted." : "No DNS record is deleted.");
      items.push({ hostname: host, bindingId: b.id, siteName: site?.name || null, effects, warnings: [], blockers: [] });
    }
    const blocked = items.filter((i) => i.blockers.length);
    return { ok: true, items, blocked: blocked.length, canProceed: !blocked.length, confirmPhrase: phraseFor(p.hosts) };
  }

  async function bulkRemove(env, { hostnames, confirmPhrase }) {
    const p = await previewBulkRemove(env, { hostnames });
    if (!p.ok) return p;
    if (!p.canProceed) return fail("removal_blocked", 409, { items: p.items.filter((i) => i.blockers.length) });
    const { hosts } = readBulk({ hostnames });
    if (!phraseMatches(confirmPhrase, hosts)) return fail("confirmation_required", 422, { detail: `Type the hosts (${p.confirmPhrase}) to confirm.` });
    const results = [];
    for (const item of p.items) {
      const r = await service.remove(env, item.bindingId, { confirmHostname: item.hostname });
      results.push({ hostname: item.hostname, ok: !!r.ok, status: r.status || 200, bindingId: item.bindingId, error: r.ok ? null : r.error, detail: r.detail || null, warnings: r.warnings || [] });
    }
    if (!results.some((r) => r.ok)) return fail("bulk_failed", 502, { results });
    return { ok: true, partial: results.some((r) => !r.ok), results };
  }

  return { previewTransfer, transfer, previewPrimary, setPrimary, check, checkAll, history, previewBulkBind, bulkBind, previewBulkRemove, bulkRemove };
}
