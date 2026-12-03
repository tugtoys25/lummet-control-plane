// Platform address switch (staff only, migration 0118).
//
// A site that is served from a host binding (reviews.lummet.com) still answers on its platform address (reviews.lummet.app). This
// service lets staff turn that address off and on, or remove its route, WITHOUT touching the site, its binding or its data.
//
//   off, redirect   the address answers with a temporary redirect to the site's primary host (default)
//   off, gone       the address answers 410 Gone
//   removed         the address's Cloudflare route is deleted: nothing answers there until it is turned on again
//   on              back to normal
//
// The control plane manages every site through signed requests to <platform address>/en/api/super/*. Those must keep working, so
// before the address goes off a narrower route  <address>/en/api/super/*  is kept on the site's own Worker (Cloudflare uses the
// most specific route). Only the public part of the address goes off. Only routes this feature created are ever deleted.
//
// Every change has a preview that changes nothing and lists every blocker, then a typed confirmation (turning ON needs none).
import * as repo from "./repositories/platform-address.js";
import * as siteResources from "./repositories/site-resources.js";
import * as movesRepo from "./repositories/site-domain-moves.js";
import { routeZoneId } from "./repositories/site-resources.js";
import { isCustomHosted } from "./custom-hosting.js";
import { resolveResourceNames } from "./provisioning.js";
import { safeMessage } from "./platform-domains-admin.js";

export const MODES = ["redirect", "gone", "removed"];
export const GUARD_PATH = "/en/api/super/*";
const fail = (error, status = 400, extra = {}) => ({ ok: false, error, status, ...extra });
const blocker = (code, message) => ({ code, message });
const gone = /not found|does not exist|10007/i;
const selfWorker = (env) => env.CF_SELF_WORKER_NAME || "lummet-control-plane";

export function createPlatformAddressService({ infra }) {
  async function context(env, siteId) {
    const site = await repo.getSiteBasics(env, siteId);
    if (!site) return null;
    const platformHost = site.tenant_id ? (await resolveResourceNames(env, site)).host : null;
    const route = await siteResources.findActiveResource(env, siteId, "route");
    const worker = await siteResources.findActiveResource(env, siteId, "worker");
    return { site, platformHost, route, worker, zoneId: routeZoneId(route), state: await repo.get(env, siteId) };
  }

  const view = (c) => ({
    siteId: c.site.id, siteName: c.site.name, platformHost: c.platformHost, primaryHost: c.site.primary_domain || null,
    state: c.state ? c.state.mode : "on", redirectTo: c.state?.redirect_to || null, since: c.state?.updated_at || null
  });

  async function state(env, siteId) {
    const c = await context(env, siteId);
    if (!c) return fail("site_not_found", 404);
    return { ok: true, ...view(c) };
  }

  /** What would happen and what stops it. Reads only. `mode` is redirect | gone | removed | on. */
  async function evaluate(env, siteId, mode) {
    if (![...MODES, "on"].includes(mode)) return fail("invalid_mode", 422);
    const c = await context(env, siteId);
    if (!c) return fail("site_not_found", 404);
    const { site, platformHost, route, worker, zoneId, state: cur } = c;
    const blockers = [];
    const warnings = [];
    const effects = [];
    if (site.status === "deleted") return fail("site_not_found", 404);
    if (!platformHost) blockers.push(blocker("site_not_provisioned", "The site has no platform address yet."));
    if (await isCustomHosted(env, siteId)) blockers.push(blocker("site_uses_own_cloudflare", "This site runs in the customer's own Cloudflare account; it has no platform route to switch."));
    if (!route) blockers.push(blocker("no_platform_route", "The site has no platform route recorded."));
    else if (platformHost && route.resource_name !== `${platformHost}/*`) blockers.push(blocker("route_not_platform_address", `The site's recorded route is ${route.resource_name}, not ${platformHost}/*. It was not changed.`));
    if (!worker) blockers.push(blocker("site_has_no_worker", "The site has no deployed Worker."));
    if (await movesRepo.findOpenMove(env, siteId)) blockers.push(blocker("move_in_progress", "A platform-domain move of this site is unfinished. Resume or roll it back first."));

    if (mode === "on") {
      if (!cur) effects.push(`${platformHost} is already on. Nothing changes.`);
      else effects.push(`${platformHost} serves the site again.`, "The temporary rule that kept the management path is removed.");
      return { ok: true, c, mode, unchanged: !cur, blockers, warnings, effects };
    }

    // ---- turning off / removing
    const primary = site.primary_domain || null;
    if (!primary || primary === platformHost) blockers.push(blocker("platform_address_is_primary", `${platformHost} is the site's primary address. Bind another host and make it primary first (Make primary on its binding), then turn this address off.`));
    else if (mode === "redirect") effects.push(`${platformHost} answers with a temporary redirect to https://${primary}/.`);
    if (mode === "gone") effects.push(`${platformHost} answers 410 Gone to visitors.`);
    if (mode === "removed") effects.push(`The Cloudflare route ${platformHost}/* is deleted. Nothing answers on ${platformHost} until you turn it on (the route is then recreated).`);
    effects.push(`${platformHost}${GUARD_PATH.replace("*", "")}… stays on the site's Worker, so the control plane can still manage the site.`, "The site, its binding, its data and its primary address are not changed.");
    if (cur && cur.mode === mode) { return { ok: true, c, mode, unchanged: true, blockers, warnings, effects: [`${platformHost} is already in this state. Nothing changes.`] }; }
    warnings.push("Anything still pointing at the platform address (links, postbacks, embeds) will be redirected or stop working.");

    // what Cloudflare holds now (reads only)
    if (!blockers.length) {
      try {
        const routes = await infra.listWorkerRoutes(env, zoneId || env.CF_ZONE_ID);
        const main = routes.find((r) => r.pattern === `${platformHost}/*`);
        const expected = cur ? (cur.mode === "removed" ? null : selfWorker(env)) : worker.resource_name;
        if (cur?.mode === "removed") { if (main) blockers.push(blocker("route_exists_unexpectedly", `${platformHost}/* exists in Cloudflare although it was removed here (it points to ${main.script || "nothing"}). It was not changed.`)); }
        else if (!main) blockers.push(blocker("route_missing", `The route ${platformHost}/* no longer exists in Cloudflare.`));
        else if (main.script !== expected) blockers.push(blocker("route_changed_outside", `The route ${platformHost}/* points to ${main.script || "nothing"}, not to ${expected}. It was not changed.`));
        const guard = routes.find((r) => r.pattern === `${platformHost}${GUARD_PATH}`);
        if (guard && guard.script !== worker.resource_name) blockers.push(blocker("guard_route_in_use", `${platformHost}${GUARD_PATH} already points to ${guard.script || "nothing"}. It was not changed.`));
      } catch (err) { blockers.push(blocker("cloudflare_unreadable", `Cloudflare could not be read: ${safeMessage(err)}`)); }
    }
    return { ok: true, c, mode, unchanged: false, blockers, warnings, effects };
  }

  async function preview(env, siteId, mode) {
    const e = await evaluate(env, siteId, mode);
    if (!e.ok) return e;
    return { ok: true, siteId, siteName: e.c.site.name, platformHost: e.c.platformHost, mode, current: e.c.state ? e.c.state.mode : "on", unchanged: e.unchanged, effects: e.effects, warnings: e.warnings, blockers: e.blockers };
  }

  /** Applies `mode`. Resumable: every step is safe to run again, and a failure leaves the address as it was or on the way there. */
  async function apply(env, siteId, { mode, confirmHostname, actorId } = {}) {
    const e = await evaluate(env, siteId, mode);
    if (!e.ok) return e;
    if (e.blockers.length) return fail("address_blocked", 409, { blockers: e.blockers });
    if (e.unchanged) return { ok: true, unchanged: true, state: e.c.state ? e.c.state.mode : "on", warnings: [] };
    const { site, platformHost, route, worker, zoneId, state: cur } = e.c;
    if (mode !== "on" && String(confirmHostname || "").trim().toLowerCase() !== platformHost) return fail("confirmation_required", 422, { detail: `Type the address (${platformHost}) to confirm.` });
    if (mode !== "removed" && typeof infra.repointWorkerRoute !== "function") return fail("repoint_unsupported", 501, { detail: "This infrastructure provider cannot repoint a route." });
    const pattern = `${platformHost}/*`;
    const warnings = [];
    const zone = zoneId || env.CF_ZONE_ID || undefined;
    const step = (name, err) => fail("provider_error", 502, { step: name, detail: safeMessage(err) });

    if (mode === "on") {
      try {
        if (cur.mode === "removed") {
          const r = await infra.ensureWorkerRoute(env, { pattern, workerName: worker.resource_name, zoneId: zone });
          await siteResources.saveRoute(env, { siteId, provider: infra.PROVIDER_NAME || "cloudflare", routeId: r.routeId, pattern, zoneId });
        } else {
          await infra.repointWorkerRoute(env, route.resource_id, { pattern, workerName: worker.resource_name, zoneId: zone });
        }
      } catch (err) { return step("route", err); }
      if (cur.guard_created && cur.guard_route_id) {
        try { await infra.deleteWorkerRoute(env, cur.guard_route_id, { zoneId: zone }); }
        catch (err) { if (!gone.test(String(err?.message))) warnings.push(`The management route could not be removed (${safeMessage(err)}); it is harmless and can stay.`); }
      }
      await repo.remove(env, siteId);
      return { ok: true, state: "on", warnings };
    }

    // ---- off / removed
    let guardId = cur?.guard_route_id || null;
    let guardCreated = !!cur?.guard_created;
    if (!guardId) {
      try {
        const routes = await infra.listWorkerRoutes(env, zone);
        const existing = routes.find((r) => r.pattern === `${platformHost}${GUARD_PATH}`);
        if (existing) guardId = existing.id;
        else { guardId = (await infra.ensureWorkerRoute(env, { pattern: `${platformHost}${GUARD_PATH}`, workerName: worker.resource_name, zoneId: zone })).routeId; guardCreated = true; }
      } catch (err) { return step("management_route", err); }
    }
    const redirectTo = mode === "redirect" ? site.primary_domain : null;
    const base = { siteId, host: platformHost, zoneId, mode, redirectTo, guardRouteId: guardId, guardCreated, workerName: worker.resource_name, changedBy: actorId };
    try {
      if (mode === "removed") {
        if (cur?.mode !== "removed") {
          const id = cur ? cur.route_id : route.resource_id;
          try { await infra.deleteWorkerRoute(env, id, { zoneId: zone }); } catch (err) { if (!gone.test(String(err?.message))) throw err; }
        }
        await repo.save(env, { ...base, routeId: null });
      } else {
        // the row is written first so the control plane Worker already knows what to answer the moment the route points at it
        await repo.save(env, { ...base, routeId: cur?.mode === "removed" ? null : route.resource_id });
        if (cur?.mode === "removed") {
          const r = await infra.ensureWorkerRoute(env, { pattern, workerName: selfWorker(env), zoneId: zone });
          await siteResources.saveRoute(env, { siteId, provider: infra.PROVIDER_NAME || "cloudflare", routeId: r.routeId, pattern, zoneId });
          await repo.save(env, { ...base, routeId: r.routeId });
        } else {
          await infra.repointWorkerRoute(env, route.resource_id, { pattern, workerName: selfWorker(env), zoneId: zone });
        }
      }
    } catch (err) {
      if (!cur) { await repo.remove(env, siteId); if (guardCreated && guardId) { try { await infra.deleteWorkerRoute(env, guardId, { zoneId: zone }); } catch (_) { /* harmless leftover */ } } }
      return step("route", err);
    }
    return { ok: true, state: mode, warnings };
  }

  return { state, preview, apply };
}

/** For the request path: the answer for a switched-off platform address, or null (the host is not one, or the table does not exist). */
export async function platformAddressResponseFor(env, request) {
  const url = new URL(request.url);
  const hit = await repo.findByHost(env, url.hostname.toLowerCase());
  if (!hit) return null;
  const headers = { "Cache-Control": "public, max-age=60" };
  if (hit.mode === "redirect" && hit.redirect_to) {
    const get = ["GET", "HEAD"].includes(request.method.toUpperCase());
    return new Response(null, { status: get ? 302 : 307, headers: { ...headers, Location: `https://${hit.redirect_to}${url.pathname}${url.search}` } });
  }
  return new Response("<!doctype html><meta charset=\"utf-8\"><title>Gone</title><h1>410 Gone</h1><p>This address is no longer in use.</p>", { status: 410, headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } });
}

/** Called from the existing stop_routing teardown step: forgets a deleted site's switch row and its management route. Never throws for a missing table. */
export async function releaseAddressForSite(infra, env, siteId) {
  const row = await repo.get(env, siteId);
  if (!row) return 0;
  if (row.guard_created && row.guard_route_id) {
    try { await infra.deleteWorkerRoute(env, row.guard_route_id, { zoneId: row.zone_id || env.CF_ZONE_ID || undefined }); }
    catch (e) { if (!gone.test(String(e?.message))) throw new Error(`platform address management route ${row.host}: ${String(e?.message || e).slice(0, 160)}`); }
  }
  await repo.remove(env, siteId);
  return 1;
}
