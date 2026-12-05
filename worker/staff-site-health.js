// =====================================================
// STAFF: LIVE SITE HEALTH CHECK  (no migration)
//
// worker/site-health.js reports uptime from recorded status changes and says plainly that nothing probes a live site. This adds the
// missing piece for staff: an ON-DEMAND request to the site's own public address, so "is it actually answering right now?" has an
// answer. It is read-only and changes nothing: one GET per site, nothing is stored, no body is read or returned.
//
//   healthy   the site answered with 2xx or 3xx
//   held      it answered with the maintenance header (x-lummet-access): the platform is holding the site, e.g. billing
//   degraded  it answered with 4xx: reachable, but the health page is not serving
//   down      5xx, no answer within the timeout, or it could not be reached
//
// The address is the one the deploy health step uses (primary domain, a platform address for hosts inside the control plane's own zone,
// or the customer's own Cloudflare host), plus the product line's health path. Only https hostnames are probed: no IP literals, no
// localhost, no ports, no redirects followed, so a mistaken or malicious address cannot turn this into a request to an internal service.
// =====================================================
import * as sites from "./sites.js";
import * as repo from "./repositories/staff-site-lifecycle.js";
import { lineProfile } from "./template-lines.js";
import { resolveResourceNames } from "./provisioning.js";
import { healthSiteFor } from "./deployments.js";

export const PROBE_TIMEOUT_MS = 8000;
export const PROBE_MAX_SITES = 10;
const PROBEABLE = ["active", "provisioned"];
const asId = (v) => (typeof v === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(v) ? v : null);

/** A public DNS hostname only: at least one dot, letters/digits/hyphens, no IP address, no localhost, no internal suffixes. */
export function isPublicHostname(host) {
  const h = String(host || "").trim().toLowerCase();
  if (h.length < 4 || h.length > 253 || !h.includes(".")) return false;
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(h)) return false;
  if (/^[0-9.]+$/.test(h)) return false;                                   // IPv4 literal
  if (/\.(local|localhost|internal|lan|home|corp|intranet|test|invalid)$/.test(h)) return false;
  return true;
}

function classify({ statusCode, access }) {
  if (access) return "held";
  if (statusCode === null || statusCode === undefined) return "down";
  if (statusCode >= 500) return "down";
  if (statusCode >= 400) return "degraded";
  return "healthy";
}

/** The URL to probe for a site row, or why there is none. Exported for tests. */
export async function probeTarget(env, site) {
  if (!site) return { ok: false, status: 404, error: "site_not_found" };
  if (!PROBEABLE.includes(site.status)) return { ok: false, status: 409, error: "site_not_probeable", currentStatus: site.status };
  let host = null;
  try {
    const names = await resolveResourceNames(env, site);
    const adjusted = await healthSiteFor(env, site, names.host);
    host = adjusted.primary_domain || names.host || null;
  } catch (_) { host = site.primary_domain || null; }
  if (!host) return { ok: false, status: 409, error: "no_address" };
  if (!isPublicHostname(host)) return { ok: false, status: 409, error: "address_not_probeable" };
  const line = (await repo.getSiteRow(env, site.id).catch(() => null))?.template_line || "casino";
  const path = lineProfile(line).healthPath || "/";
  return { ok: true, host, url: `https://${host}${path.startsWith("/") ? path : `/${path}`}` };
}

async function probe(url, { fetchImpl, now, timeoutMs }) {
  const started = now();
  try {
    const res = await fetchImpl(url, { method: "GET", redirect: "manual", headers: { "user-agent": "lummet-staff-health-check" }, signal: AbortSignal.timeout(timeoutMs) });
    const access = res.headers && typeof res.headers.get === "function" ? res.headers.get("x-lummet-access") : null;
    // A 3xx with redirect: "manual" is an opaque redirect (status 0) in some runtimes: that still proves the site answered.
    const statusCode = res.type === "opaqueredirect" ? 302 : res.status;
    return { statusCode, access: access || null, latencyMs: Math.max(0, now() - started) };
  } catch (e) {
    return { statusCode: null, access: null, latencyMs: Math.max(0, now() - started), error: e && e.name === "TimeoutError" ? "timeout" : "unreachable" };
  }
}

/** One site. Never throws; a site that cannot be probed says why. */
export async function checkSite(env, { siteId } = {}, { fetchImpl = fetch, now = Date.now, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const sid = asId(siteId);
  if (!sid) return { ok: false, status: 422, error: "site_required" };
  const site = await sites.getSite(env, sid);
  const target = await probeTarget(env, site);
  if (!target.ok) return target;
  const r = await probe(target.url, { fetchImpl, now, timeoutMs });
  return { ok: true, siteId: sid, name: site.name, url: target.url, state: classify(r), statusCode: r.statusCode, latencyMs: r.latencyMs, ...(r.error ? { error: r.error } : {}), checkedAt: new Date(now()).toISOString() };
}

/** Every probeable site of one organization, at most PROBE_MAX_SITES at once. Sites that cannot be probed are listed with the reason. */
export async function checkOrganization(env, { organizationId } = {}, deps = {}) {
  const oid = asId(organizationId);
  if (!oid) return { ok: false, status: 422, error: "target_required" };
  if (!(await repo.getOrganization(env, oid))) return { ok: false, status: 404, error: "organization_not_found" };
  const rows = (await repo.listSiteRows(env, oid)).filter((s) => PROBEABLE.includes(s.status));
  const picked = rows.slice(0, PROBE_MAX_SITES);
  const results = await Promise.all(picked.map(async (s) => {
    const r = await checkSite(env, { siteId: s.id }, deps);
    return r.ok ? r : { ok: false, siteId: s.id, name: s.name, error: r.error };
  }));
  return { ok: true, results, skipped: Math.max(0, rows.length - picked.length) };
}
