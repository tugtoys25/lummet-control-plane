// Partner Ads notices: creates the digest and payout-threshold notices, and queues email for in-app notices.
// Runs on the control plane's maintenance tick. Email is OFF until staff switch notify_email_enabled on.
import { adsDb, SETTING_DEFAULTS } from "./config.js";
import { getSettings } from "../repositories/adnet.js";
import * as repo from "../repositories/adnet-reach.js";
import { queueEmail } from "../email.js";
import { activeKeyHealth, pruneAlerts } from "../repositories/adnet-ads.js";
import { countOpenClaims } from "../repositories/adnet-claims.js";
import { currentStandardVersion } from "../repositories/adnet-money.js";
import { deliverAlert, configuredChannels } from "./alerts.js";
import { siteHealth } from "./integration-health.js";
import * as referralRepo from "../repositories/adnet-referrals.js";
import * as noticeRepo from "../repositories/adnet-staff-notices.js";
import * as proofRepo from "../repositories/adnet-site-proof.js";
import { scanStaffNotices, sendStaffEmails, STAFF_FEED_EVENTS } from "./staff-notices.js";
import { notify as staffNotify } from "./staff-notice-write.js";
import { recheckProofs, remindOwners } from "./site-recheck.js";
import { settleProvenSites } from "./site-auto-approve.js";
import { sendWeeklyLandings } from "./site-weekly.js";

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

/** The notification catalogue: every event Partner Ads can tell someone about. Kept here so the list, the code and docs/ADNET_NOTIFICATIONS.md cannot drift apart (a test checks it). */
export const NOTIFICATION_EVENTS = [
  { id: "partner.application_received", audience: "partner", channel: "in-app + email", when: "A partner sends an application." },
  { id: "partner.approved", audience: "partner", channel: "in-app + email", when: "Staff approve the application." },
  { id: "partner.rejected", audience: "partner", channel: "in-app + email", when: "Staff reject the application." },
  { id: "partner.suspended", audience: "partner", channel: "in-app + email", when: "Staff suspend the account." },
  { id: "partner.disabled", audience: "partner", channel: "in-app + email", when: "Staff close the account." },
  { id: "partner.profile_updated", audience: "partner", channel: "in-app + email", when: "The partner changes their details." },
  { id: "partner.password_changed", audience: "partner", channel: "in-app + email", when: "The partner changes their password." },
  { id: "campaign.decision", audience: "partner", channel: "in-app + email", when: "Staff approve, reject, pause, resume or complete a campaign." },
  { id: "agreement.published", audience: "partner", channel: "in-app + email", when: "New standard partner terms are published and the partner has not accepted them." },
  { id: "earnings.digest", audience: "partner", channel: "in-app + email", when: "Daily, when visits earned money the day before." },
  { id: "traffic.not_counted", audience: "partner", channel: "in-app + email", when: "Daily, when visits were not counted the day before." },
  { id: "claim.answered", audience: "partner", channel: "in-app + email", when: "Staff answer a claim or an appeal." },
  { id: "referral.partner_approved", audience: "partner", channel: "in-app + email", when: "A partner who joined through your referral link is approved (referral_notify on)." },
  { id: "referral.commission", audience: "partner", channel: "in-app + email", when: "Daily, when referral commission was added to your balance the day before (referral_notify on)." },
  { id: "site.decision", audience: "partner", channel: "in-app + email", when: "Staff approve or pause a site the partner added in My sites." },
  { id: "site.proof_passed", audience: "partner", channel: "in-app + email", when: "A site the partner added in My sites passes an ownership check." },
  { id: "site.proof_reminder", audience: "partner", channel: "in-app + email", when: "Weekly, while a site the partner added in My sites still has no passing ownership proof (site_proof_reminders on; starts after three days, stops after two months)." },
  { id: "site.landings_weekly", audience: "partner", channel: "in-app + email", when: "Every Monday, when the site a partner added in My sites had snippet landings or promoter clicks in the last 7 days (site_landings_weekly on)." },
  { id: "site.proof_lost", audience: "partner", channel: "in-app + email", when: "A site the partner added in My sites failed its daily ownership re-check three times in a row." },
  { id: "payout.threshold", audience: "partner", channel: "in-app + email", when: "The available balance reaches the payout minimum." },
  { id: "payout.decision", audience: "partner", channel: "in-app + email", when: "A payout is approved, paid or declined." },
  { id: "staff.integration_health", audience: "staff", channel: "Slack, webhook, email", when: "A site integration is erroring or disconnected (once per site, state and day)." },
  { id: "staff.suspicious_traffic", audience: "staff", channel: "Slack, webhook, email", when: "Visits from the last 24 hours wait in the review queue (daily)." },
  { id: "staff.applications_waiting", audience: "staff", channel: "Slack, webhook, email", when: "Partner applications wait for a decision (daily)." },
  { id: "staff.referrals_waiting", audience: "staff", channel: "Slack, webhook, email", when: "Referral sign-ups wait for review or commissions wait to be settled (daily)." },
  { id: "staff.claims_waiting", audience: "staff", channel: "Slack, webhook, email", when: "Claims wait for an answer (daily)." },
  // The staff alerts feed (Partner Ads > Alerts, and one email per person with the permission). Defined in staff-notices.js.
  ...STAFF_FEED_EVENTS.map((e) => ({ id: e.id, audience: "staff", channel: "Alerts page + email", when: e.when }))
];

const siteLink = (origin, id) => origin && `${origin}/platform/ads/health${id ? `#${id}` : ""}`;

/** Staff alerts about approved sites whose integration is erroring or disconnected: once per site, state, channel and day. */
async function integrationAlerts(env, db, settings, { now, today, origin }) {
  const stale = Number(settings.integration_stale_hours) || 24;
  const keys = await activeKeyHealth(db);
  let bad = 0;
  for (const site of new Set(keys.map((k) => k.site_id))) {
    const mine = keys.filter((k) => k.site_id === site);
    const state = siteHealth(mine, now, stale);
    if (state !== "erroring" && state !== "disconnected") continue;
    bad++;
    const name = mine[0].site_name, host = mine[0].site_host, error = mine.find((k) => k.last_error)?.last_error;
    const text = state === "erroring" ? `The integration on ${name} (${host}) is erroring: ${error || "calls to lummet-ads are failing"}.` : `The integration on ${name} (${host}) has not reported for over ${stale} hours. Visits to it cannot qualify until it reconnects.`;
    await deliverAlert(env, db, settings, { key: `health:${site}:${state}:${today}`, kind: `integration_${state}`, siteId: site, title: `Integration ${state}: ${name}`, text, link: siteLink(origin, site) });
    await staffNotify(db, settings, { id: `health:${site}:${state}:${today}`, kind: "feed.integration_unhealthy", token: "health", title: `Integration ${state}: ${name}`, body: text, link: `/platform/ads/health#${site}` });
  }
  return bad;
}

/** Runs on the maintenance tick. Partner notices follow notify_email_enabled; staff alerts do not. */
export async function runAdsNotifications(env, { now = Date.now() } = {}) {
  const db = adsDb(env);
  if (!db) return { skipped: "no_ads_db" };
  const settings = await getSettings(db, SETTING_DEFAULTS);
  if (settings.module_enabled !== "on") return { skipped: "module_off" };
  const today = new Date(now).toISOString().slice(0, 10), yesterday = new Date(now - 86400000).toISOString().slice(0, 10);
  const origin = String(env.PORTAL_BASE_URL || "").replace(/\/+$/, "");
  await repo.createEarningDigests(db, yesterday, today);
  await repo.createNotCountedDigests(db, yesterday, today);
  const terms = await currentStandardVersion(db).catch(() => null);
  if (terms && terms.published_at && now - Date.parse(`${String(terms.published_at).replace(" ", "T")}Z`) < 30 * 86400000) await repo.createAgreementNotices(db, terms.id);
  // Referral notices: a failure here never stops the other notices.
  if (settings.referral_enabled === "on" && settings.referral_notify !== "off") {
    await referralRepo.createApprovedNotices(db).catch(() => {});
    await referralRepo.createCommissionDigests(db, yesterday, today).catch(() => {});
  }
  if (settings.payouts_enabled === "on") await repo.createThresholdNotices(db, Number(settings.payout_min_micro) || 0);
  await pruneAlerts(db).catch(() => {});

  // ---- the staff alerts feed (in-app and email). Each step is on its own so a failure in one never stops the rest of the tick.
  let feed = { created: 0 }, rechecked = { checked: 0 }, feedEmailed = { emailed: 0 };
  try {
    const referralsOn = settings.referral_enabled === "on";
    let budgetUsed = null;
    if (referralsOn && Number(settings.referral_monthly_budget_micro) > 0) {
      const monthStart = new Date(Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), 1));
      if ((await referralRepo.creditedSince(db, stamp(monthStart.getTime())).catch(() => 0)) >= Number(settings.referral_monthly_budget_micro)) budgetUsed = monthStart.toISOString().slice(0, 7);
    }
    feed = await scanStaffNotices(env, db, settings, { today, referralsOn, budgetUsed });
    const waiting = await repo.countInReview(db, stamp(now - 86400000));
    if (waiting) await staffNotify(db, settings, { id: `review:${today}`, kind: "feed.visits_in_review", token: "review", title: "Visits wait in the review queue", body: `${waiting} visit(s) from the last 24 hours wait for a decision.`, link: "/platform/ads/review" });
    rechecked = await recheckProofs(env, db, settings);
    await remindOwners(db, settings, { now }).catch(() => {});
    await sendWeeklyLandings(db, settings, { now }).catch(() => {});
    await settleProvenSites(env, db, settings).catch(() => {});
    feedEmailed = await sendStaffEmails(env, db, settings, { origin });
    await noticeRepo.prune(db); await proofRepo.pruneLandings(db);
  } catch (e) { console.error(JSON.stringify({ level: "error", event: "staff_feed_failed", message: String(e && e.message).slice(0, 200) })); }

  // ---- staff alerts: independent of the partner email switch
  const channels = configuredChannels(settings);
  let suspicious = 0, unhealthy = 0;
  if (channels.slack || channels.webhook || channels.email) {
    suspicious = await repo.countInReview(db, stamp(now - 86400000));
    if (suspicious) await deliverAlert(env, db, settings, { key: `suspicious:${today}`, kind: "suspicious_traffic", title: "Suspicious traffic detected", text: `${suspicious} visit(s) from the last 24 hours are waiting in the Partner Ads review queue.`, link: origin && `${origin}/platform/ads/review` });
    const pending = await repo.countPendingPartners(db);
    if (pending) await deliverAlert(env, db, settings, { key: `applications:${today}`, kind: "applications_waiting", title: "Partner applications waiting", text: `${pending} partner application(s) wait for a decision.`, link: origin && `${origin}/platform/ads/partners?status=pending` });
    const open = await countOpenClaims(db);
    if (open) await deliverAlert(env, db, settings, { key: `claims:${today}`, kind: "claims_waiting", title: "Partner claims waiting", text: `${open} claim(s) wait for an answer.`, link: origin && `${origin}/platform/ads/claims` });
    if (settings.referral_enabled === "on") {
      const work = await referralRepo.staffWork(db).catch(() => ({ review: 0, claw: 0 }));
      if (work.review + work.claw) await deliverAlert(env, db, settings, { key: `referrals:${today}`, kind: "referrals_waiting", title: "Referrals waiting", text: `${work.review} referral sign-up(s) wait for review and ${work.claw} commission(s) wait to be settled.`, link: origin && `${origin}/platform/ads/referrals` });
    }
    unhealthy = await integrationAlerts(env, db, settings, { now, today, origin });
  }

  // ---- partner email
  if (settings.notify_email_enabled !== "on") { await repo.skipAllNotices(db); return { emailed: 0, suspicious, unhealthy, feed: feed.created, rechecked: rechecked.checked, staffEmailed: feedEmailed.emailed }; }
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
  return { emailed, failed, suspicious, unhealthy, feed: feed.created, rechecked: rechecked.checked, staffEmailed: feedEmailed.emailed };
}
