// Partner Ads notices: creates the digest and payout-threshold notices, and queues email for in-app notices.
// Runs on the control plane's maintenance tick. Email is OFF until staff switch notify_email_enabled on.
import { adsDb, SETTING_DEFAULTS } from "./config.js";
import { getSettings } from "../repositories/adnet.js";
import * as repo from "../repositories/adnet-reach.js";
import { queueEmail } from "../email.js";
import { activeKeyHealth } from "../repositories/adnet-ads.js";
import { siteHealth } from "./integration-health.js";

const BATCH = 40;
const stamp = (ms) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
function message(subject, body, link) {
  return {
    subject: `Lummet Partner Ads: ${subject}`.slice(0, 120),
    text: `${body}${link ? `\n\n${link}` : ""}`,
    html: `<p>${esc(body)}</p>${link ? `<p><a href="${esc(link)}">Open Partner Ads</a></p>` : ""}`
  };
}

/** Emails staff about approved sites whose integration is erroring or disconnected. At most one email per site, state and day. */
async function integrationAlerts(env, db, settings, staff, { now, today, origin }) {
  const stale = Number(settings.integration_stale_hours) || 24;
  const keys = await activeKeyHealth(db);
  const bad = [];
  for (const site of new Set(keys.map((k) => k.site_id))) {
    const mine = keys.filter((k) => k.site_id === site);
    const state = siteHealth(mine, now, stale);
    if (state === "erroring" || state === "disconnected") bad.push({ site: mine[0].site_name, host: mine[0].site_host, id: site, state, error: mine.find((k) => k.last_error)?.last_error });
  }
  for (const b of bad) {
    const text = b.state === "erroring" ? `The integration on ${b.site} (${b.host}) is erroring: ${b.error || "calls to lummet-ads are failing"}.` : `The integration on ${b.site} (${b.host}) has not reported for over ${stale} hours. Visits to it cannot qualify until it reconnects.`;
    for (const to of staff) await queueEmail(env, { to, template: "adnet_notice", dedupeKey: `adnet-health:${b.id}:${b.state}:${today}:${to}`, message: message(`Integration ${b.state}: ${b.site}`, text, origin && `${origin}/platform/ads/sites/${b.id}`) }).catch(() => {});
  }
  return bad.length;
}

export async function runAdsNotifications(env, { now = Date.now() } = {}) {
  const db = adsDb(env);
  if (!db) return { skipped: "no_ads_db" };
  const settings = await getSettings(db, SETTING_DEFAULTS);
  if (settings.module_enabled !== "on") return { skipped: "module_off" };
  const today = new Date(now).toISOString().slice(0, 10), yesterday = new Date(now - 86400000).toISOString().slice(0, 10);
  await repo.createEarningDigests(db, yesterday, today);
  if (settings.payouts_enabled === "on") await repo.createThresholdNotices(db, Number(settings.payout_min_micro) || 0);
  if (settings.notify_email_enabled !== "on") { await repo.skipAllNotices(db); return { emailed: 0 }; }

  const origin = String(env.PORTAL_BASE_URL || "").replace(/\/+$/, "");
  let emailed = 0, failed = 0;
  for (const n of await repo.unsentNotices(db, BATCH)) {
    if (n.email_notices !== "off") {
      // The dedupe key makes a repeat after a crash send nothing twice. A failure is retried on the next tick.
      const r = await queueEmail(env, { to: n.email, template: "adnet_notice", dedupeKey: `adnet:${n.id}`, message: message(n.title, n.body || n.title, origin && `${origin}/partner-ads`) }).catch(() => ({ ok: false }));
      if (!r.ok) { failed++; continue; }
      emailed++;
    }
    await repo.markNoticeHandled(db, n.id);
  }
  const staff = String(settings.notify_staff_emails || "").split(",").filter(Boolean);
  const suspicious = staff.length ? await repo.countInReview(db, stamp(now - 86400000)) : 0;
  if (suspicious) {
    const text = `${suspicious} visit(s) from the last 24 hours are waiting in the Partner Ads review queue.`;
    for (const to of staff) await queueEmail(env, { to, template: "adnet_notice", dedupeKey: `adnet-suspicious:${today}:${to}`, message: message("Suspicious traffic detected", text, origin && `${origin}/platform/ads/review`) }).catch(() => {});
  }
  const unhealthy = staff.length ? await integrationAlerts(env, db, settings, staff, { now, today, origin }) : 0;
  return { emailed, failed, suspicious, unhealthy };
}
