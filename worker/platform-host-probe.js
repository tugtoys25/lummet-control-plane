// How a platform host binding is proven to be live.
//
// The normal proof is an HTTP request to https://<host>/. That proof is impossible for ONE case: a name in the SAME Cloudflare zone
// as the control plane itself (for example reviews.lummet.com while the portal is lummet.com). Cloudflare does not run Worker
// routes for a subrequest a Worker sends to its own zone, so the request skips the site's route and goes to the DNS target
// (the proxied placeholder record), which cannot answer: status 522 even though the host works for every visitor.
// For those names the proof is the configuration instead: the route exists and points at the site's Worker, and a proxied DNS
// record covers the name. Every other name is still proven by a real request.
//
// Reads only. Nothing here changes Cloudflare or the database.
const ADDRESS_TYPES = ["A", "AAAA", "CNAME"];

const portalHostOf = (env) => { try { return env?.PORTAL_BASE_URL ? new URL(env.PORTAL_BASE_URL).hostname.toLowerCase() : null; } catch (_) { return null; } };

/** True when `hostname` lives in the zone the control plane's own portal host lives in (zoneName = the binding's zone). */
export function isControlPlaneZone(env, zoneName) {
  const portal = portalHostOf(env);
  const zone = String(zoneName || "").toLowerCase();
  return !!(portal && zone && (portal === zone || portal.endsWith(`.${zone}`)));
}

/** Route + DNS proof from Cloudflare's own records. Returns { ok, problems }. */
export async function configurationProof(infra, env, b) {
  const problems = [];
  let routes;
  let records;
  try {
    routes = await infra.listWorkerRoutes(env, b.zone_id);
    records = await infra.listDnsRecords(env, b.zone_id);
  } catch (err) {
    return { ok: false, problems: [`Cloudflare could not be read: ${String(err?.message || err).slice(0, 160)}`] };
  }
  const hit = routes.find((r) => r.pattern === `${b.hostname}/*`);
  if (!hit) problems.push(`The route ${b.hostname}/* does not exist.`);
  else if (hit.script !== b.worker_name) problems.push(`The route ${b.hostname}/* points to ${hit.script || "nothing"}, not to ${b.worker_name}.`);
  const exact = records.filter((r) => String(r.name).toLowerCase() === b.hostname && ADDRESS_TYPES.includes(r.type));
  const parent = b.hostname.split(".").slice(1).join(".");
  const covered = records.some((r) => String(r.name).toLowerCase() === `*.${parent}` && r.proxied && ADDRESS_TYPES.includes(r.type));
  if (exact.length ? !exact.every((r) => r.proxied) : !covered) problems.push(`No proxied DNS record covers ${b.hostname}.`);
  return { ok: problems.length === 0, problems };
}

/**
 * Is the host live? `b` is a binding row (hostname, zone_id, zone_name, worker_name).
 * -> { ok, statusCode, method: "http" | "configuration", note?, problems?, access? }
 */
export async function probeBindingHost(infra, env, b) {
  const http = await infra.checkHealth(env, { url: `https://${b.hostname}/` });
  if (http.ok) return { ok: true, statusCode: http.statusCode ?? null, method: "http" };
  if (!isControlPlaneZone(env, b.zone_name)) return { ok: false, statusCode: http.statusCode ?? null, method: "http", ...(http.access ? { access: http.access } : {}) };
  const proof = await configurationProof(infra, env, b);
  if (!proof.ok) return { ok: false, statusCode: http.statusCode ?? null, method: "configuration", problems: proof.problems };
  return {
    ok: true, statusCode: http.statusCode ?? null, method: "configuration",
    note: `${b.hostname} is in the same Cloudflare zone as the control plane, which Cloudflare does not let the control plane request over HTTP (it answered ${http.statusCode ?? "nothing"}). Verified by the route and DNS records instead. Open https://${b.hostname}/ in a browser to see the site.`
  };
}
