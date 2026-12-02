// Partner Ads, phase 3: the visit verification engine. A click never counts by itself. Order (blueprint):
//   1 eligible at click (ads-service.js)   2 proof of arrival   3 hard rejects   4 engagement   5 risk review
// A visit that passes everything ends as 'qualified'. There is no hold, rate or earning here: that is Phase 4.
// Decisions made by the engine are stored on the visit (status + reason + flags), not as audit rows: a staff decision is audited,
// a machine verdict is data. Each verdict is written once (guarded update), so a repeated event or sweep cannot change a final status.
import * as repo from "../repositories/adnet-ads.js";
import * as base from "../repositories/adnet.js";
import { networkKind } from "./network-intel.js";
import { SETTING_DEFAULTS } from "./config.js";
import { TOKEN_TTL_MS } from "./protocol.js";
import { sqlTime, parseSql } from "./time.js";
import { earnVisit } from "./earnings.js";
export { sqlTime };

export const ENGAGEMENT_WINDOW_MS = 2 * 3600 * 1000;
const AUTOMATION_UA = /(headless|phantomjs|puppeteer|playwright|selenium|webdriver|python-requests|python-urllib|aiohttp|curl\/|wget\/|libwww|httpclient|okhttp|go-http-client|java\/|axios|node-fetch|scrapy|\bbot\b|bot\/|crawler|spider|slurp|facebookexternalhit|lighthouse|pingdom|uptimerobot)/i;

/** Signals read at click time from what the site (or the reserved-domain request) saw. */
export function clickSignals({ ua, country, prefetch, verifiedBot }) {
  const out = [];
  if (!String(ua || "").trim() || AUTOMATION_UA.test(String(ua))) out.push("automation");
  if (prefetch) out.push("prefetch");
  if (String(country || "").toUpperCase() === "T1") out.push("tor");
  if (verifiedBot) out.push("verified_bot");
  return out;
}

/** Geography: the visit must pass the global, site and campaign filters. An unknown country passes only a scope with no allow rule. */
export function geoReason(country, continent, rules) {
  const known = country && !["XX", "T1"].includes(country) ? country : null;
  for (const scope of ["global", "site", "campaign"]) {
    const rs = rules.filter((r) => r.scope === scope);
    const hit = (r) => (r.kind === "country" ? known !== null && r.value === known : continent != null && r.value === continent);
    if (rs.some((r) => r.mode === "block" && hit(r))) return "country_blocked";
    const allows = rs.filter((r) => r.mode === "allow");
    if (allows.length && !allows.some(hit)) return "country_not_allowed";
  }
  return null;
}

/** Step 3. Pure: everything it needs is passed in. Returns a reason code or null. */
export function hardRejectReason(v, s, { blockedNetwork, earlierRepeat, networkKind = null }) {
  const sig = new Set(String(v.signals || "").split(",").filter(Boolean));
  if (s.verify_reject_replay === "on" && v.load_count > 1) return "replay";
  if (s.verify_reject_tor === "on" && sig.has("tor")) return "tor";
  if (s.verify_reject_prefetch === "on" && sig.has("prefetch")) return "prefetch";
  if (s.verify_reject_automation === "on" && sig.has("automation")) return "automation";
  if (sig.has("verified_bot")) return "verified_bot";
  const min = Number(s.verify_bot_score_min);
  if (min > 0 && v.bot_score != null && v.bot_score < min) return "bot_score";
  if (blockedNetwork) return "blocked_network";
  if (networkKind === "datacenter" && s.verify_reject_datacenter === "on") return "datacenter";
  if ((sig.has("vpn") || sig.has("proxy")) && s.verify_reject_vpn_proxy === "on") return "vpn_proxy";
  if ((networkKind === "vpn" || networkKind === "proxy") && s.verify_reject_vpn_proxy === "on") return "vpn_proxy";
  if (s.verify_reject_unknown_country === "on" && (!v.country || v.country === "XX")) return "unknown_country";
  if (!String(s.verify_allowed_devices).split(",").includes(v.device || "unknown")) return "device_not_allowed";
  if (v.referrer_host && String(s.verify_blocked_referrers).split(",").filter(Boolean).some((h) => v.referrer_host === h || v.referrer_host.endsWith(`.${h}`))) return "blocked_source";
  if (earlierRepeat > 0) return "repeat_visit";
  return null;
}

/** Step 4. Returns the names of the engagement rules not met yet (empty = met). */
export function engagementShortfall(v, s) {
  const out = [];
  if (v.visible_ms < Number(s.verify_min_seconds) * 1000) out.push("time");
  if (v.scroll_pct < Number(s.verify_min_scroll_pct)) out.push("scroll");
  if (v.pages < Number(s.verify_min_pages)) out.push("pages");
  if (s.verify_require_interaction === "on" && v.interactions < 1) out.push("interaction");
  return out;
}

/** Step 5. Flags that send the visit to staff review ("review") and notes that are only shown ("info"). */
export async function riskFlags(db, v, s, nowMs) {
  const review = [], info = [];
  if (v.ip_hash && v.load_ip_hash && v.ip_hash !== v.load_ip_hash) info.push("ip_changed");
  // A site we do not host can only be reported by the visitor's own browser, which a script can imitate. Unless staff trust it, a person looks first.
  if (v.source === "browser" && s.outside_site_tracking !== "trusted") review.push("browser_reported");
  const spike = Number(s.risk_spike_per_hour);
  if (spike > 0 && (await repo.countPartnerClicksSince(db, v.partner_id, sqlTime(nowMs - 3600000))) > spike) review.push("traffic_spike");
  const since24 = sqlTime(nowMs - 86400000);
  const nv = Number(s.risk_network_visits);
  if (nv > 0 && v.asn != null) {
    const { total, same } = await repo.networkShare(db, v.partner_id, v.asn, since24);
    if (same >= nv && total > 0 && (same * 100) / total >= Number(s.risk_network_share_pct)) review.push("network_cluster");
  }
  const iv = Number(s.risk_identical_visits);
  if (iv > 0 && (await repo.countIdentical(db, v, since24)) >= iv) review.push("identical_behaviour");
  const pp = Number(s.risk_poor_history_pct);
  if (pp > 0) { const h = await repo.partnerHistory(db, v.partner_id); if (h.decided >= 20 && (h.rejected * 100) / h.decided >= pp) review.push("poor_history"); }
  return { review, info };
}

/**
 * Runs the steps for one visit. `final` is true only from the sweep, once the engagement window has passed: only then does a visit that
 * has not met the engagement rules get rejected (before that it simply waits for more events).
 * Returns { status, reason, changed }.
 */
export async function verifyVisit(db, id, { final = false, now = Date.now() } = {}) {
  const v = await repo.getVisit(db, id);
  if (!v) return { status: null, changed: false };
  if (!["new", "landed"].includes(v.status)) return { status: v.status, reason: v.reason, changed: false };
  if (!v.landed_at) {
    if (!final) return { status: v.status, changed: false };
    return { status: "abandoned", reason: "no_arrival", changed: await repo.markAbandoned(db, id) };
  }
  const s = await base.getSettings(db, SETTING_DEFAULTS);
  const win = Number(s.verify_repeat_window_hours);
  const [staffKind, earlierRepeat] = await Promise.all([
    repo.staffNetworkKind(db, v.asn),
    win > 0 && v.ip_hash ? repo.countEarlierFromNetwork(db, v, sqlTime(parseSql(v.clicked_at) - win * 3600000), { requireBrowser: s.verify_repeat_match !== "network_only" }) : 0
  ]);
  const kind = networkKind(v.asn, staffKind);
  const hard = hardRejectReason(v, s, { blockedNetwork: kind === "blocked", earlierRepeat, networkKind: kind });
  if (hard) return { status: "rejected", reason: hard, changed: await repo.setVerdict(db, { id, status: "rejected", reason: hard }) };
  const short = engagementShortfall(v, s);
  if (short.length) {
    if (!final) return { status: v.status, changed: false };
    return { status: "rejected", reason: "low_engagement", changed: await repo.setVerdict(db, { id, status: "rejected", reason: "low_engagement", flags: short.join(",") }) };
  }
  const { review, info } = await riskFlags(db, v, s, now);
  const flags = [...review, ...info].join(",") || null;
  const status = review.length ? "in_review" : "qualified";
  const wrote = await repo.setVerdict(db, { id, status, flags });
  if (wrote && status === "qualified") await earnVisit(db, id).catch(() => {}); // the money sweep catches up any that fail here
  return { status, changed: wrote };
}

/** Finishes visits whose time is up: never arrived (abandoned) or arrived but did not engage enough (rejected), and qualifies the rest. */
export async function sweepVerification(db, { now = Date.now(), limit = 200 } = {}) {
  const s = await base.getSettings(db, SETTING_DEFAULTS);
  const list = await repo.listForSweep(db, { clickedBefore: sqlTime(now - TOKEN_TTL_MS - 60000), landedBefore: sqlTime(now - Number(s.verify_finalize_minutes) * 60000), limit });
  const out = { checked: list.length, abandoned: 0, rejected: 0, in_review: 0, qualified: 0 };
  for (const row of list) {
    const r = await verifyVisit(db, row.id, { final: true, now });
    if (r.changed && r.status in out) out[r.status] += 1;
  }
  return out;
}
