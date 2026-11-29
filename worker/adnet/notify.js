// Partner Ads notices: creates the digest and payout-threshold notices, and queues email for in-app notices.
// Runs on the control plane's maintenance tick. Email is OFF until staff switch notify_email_enabled on.
import { adsDb, SETTING_DEFAULTS } from "./config.js";
import { getSettings } from "../repositories/adnet.js";
import * as repo from "../repositories/adnet-reach.js";
import { queueEmail } from "../email.js";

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
  return { emailed, failed, suspicious };
}
