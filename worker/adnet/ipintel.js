// Partner Ads: VPN, proxy and Tor detection through an outside IP-data provider (open decision 6). Runs inside lummet-ads only.
//
// Privacy: the site Worker forwards the visitor's address inside its signed HTTPS call. It is used for ONE lookup and then dropped: it is
// never written to a table, a log line or an error. Verdicts are cached under the HASHED address (adnet_ipintel_cache).
// Cost control: lookups happen only for clicks that already passed the cheap checks, a cached verdict is reused, and a daily cap stops spend.
// Failure is not evidence: a timeout, a bad key or an unknown provider answer adds no signal (the visit is judged by every other rule).
// Mapping (deliberately cautious, so real visitors are not rejected on a guess): only an ACTIVE VPN counts as vpn, Tor as tor, and a pure
// proxy (proxy without vpn or tor) as proxy. IPQS's "suspected" VPN flag alone, which can include whole datacenter ranges, adds nothing.
import * as base from "../repositories/adnet.js";
import { SETTING_DEFAULTS } from "./config.js";
import { sqlTime } from "./time.js";

export const PROVIDERS = {
  ipqualityscore: {
    label: "IPQualityScore",
    url: (key, ip) => `https://ipqualityscore.com/api/json/ip/${encodeURIComponent(key)}/${encodeURIComponent(ip)}?strictness=1&allow_public_access_points=true`,
    /** body -> { vpn, proxy, tor } or null when the provider said it could not answer. */
    parse(body) {
      if (!body || body.success !== true) return null;
      const tor = body.active_tor === true || body.tor === true, vpn = body.active_vpn === true;
      return { vpn, tor, proxy: body.proxy === true && !vpn && !tor && body.vpn !== true };
    }
  }
};

const V4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
const V6 = /^[0-9a-f:.]{2,45}$/i;
/** A literal IPv4 or IPv6 address, or null. Anything else (a hostname, a path, junk) is never sent to a provider. */
export function cleanIp(v) {
  const s = String(v ?? "").trim();
  if (V4.test(s)) return s;
  return s.includes(":") && V6.test(s) && s.split(":").length <= 8 ? s : null;
}
const toSignals = (r) => [r.vpn && "vpn", r.proxy && "proxy", r.tor && "tor"].filter(Boolean);
const TIMEOUT_MS = 1200;

/**
 * Returns { signals: [...], status } where status is off | no_key | bad_ip | cached | looked_up | cap | failed.
 * `fetchImpl` is injectable for tests. Never throws.
 */
export async function ipSignals(env, db, { ip, ipHash, nowMs = Date.now(), fetchImpl = fetch } = {}) {
  try {
    const s = await base.getSettings(db, SETTING_DEFAULTS);
    const provider = PROVIDERS[s.ipintel_provider];
    if (!provider) return { signals: [], status: "off" };
    const key = String(env?.IPINTEL_API_KEY || "").trim();
    if (!key) return { signals: [], status: "no_key" };
    const addr = cleanIp(ip);
    if (!addr) return { signals: [], status: "bad_ip" };
    const hash = /^[0-9a-f]{64}$/.test(String(ipHash || "")) ? ipHash : null;
    if (hash) {
      const hit = await db.prepare(`SELECT signals FROM adnet_ipintel_cache WHERE ip_hash = ? AND provider = ? AND expires_at > ?`).bind(hash, s.ipintel_provider, sqlTime(nowMs)).first();
      if (hit) return { signals: String(hit.signals || "").split(",").filter(Boolean), status: "cached" };
    }
    const day = new Date(nowMs).toISOString().slice(0, 10);
    if ((await base.throttleHit(db, `ipintel:${day}`, 86400, Math.floor(nowMs / 1000))) > Number(s.ipintel_daily_cap)) return { signals: [], status: "cap" };
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    let verdict = null;
    try {
      const res = await fetchImpl(provider.url(key, addr), { signal: ctl.signal, headers: { accept: "application/json" } });
      verdict = res.ok ? provider.parse(await res.json()) : null;
      if (!verdict) console.warn(JSON.stringify({ level: "warn", event: "ipintel_unanswered", provider: s.ipintel_provider, http: res.status }));
    } catch (_) {
      console.warn(JSON.stringify({ level: "warn", event: "ipintel_failed", provider: s.ipintel_provider })); // never the URL: it holds the key
    } finally { clearTimeout(timer); }
    if (!verdict) return { signals: [], status: "failed" };
    const signals = toSignals(verdict);
    if (hash) await db.prepare(`INSERT OR REPLACE INTO adnet_ipintel_cache (ip_hash, provider, signals, expires_at) VALUES (?, ?, ?, ?)`).bind(hash, s.ipintel_provider, signals.join(","), sqlTime(nowMs + Number(s.ipintel_cache_hours) * 3600000)).run();
    return { signals, status: "looked_up" };
  } catch (_) {
    return { signals: [], status: "failed" };
  }
}

export const pruneIpintelCache = (db, nowMs = Date.now(), limit = 500) => db.prepare(`DELETE FROM adnet_ipintel_cache WHERE ip_hash IN (SELECT ip_hash FROM adnet_ipintel_cache WHERE expires_at <= ? LIMIT ?)`).bind(sqlTime(nowMs), limit).run().then((r) => Number(r?.meta?.changes || 0)).catch(() => 0);
