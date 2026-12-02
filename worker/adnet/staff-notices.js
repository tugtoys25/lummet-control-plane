// Partner Ads: the staff alerts feed. Something happens (an application arrives, a site proof passes or fails, a payout is requested ...) and every staff member
// who is allowed to act on it sees it in Partner Ads > Alerts, and gets one email (setting staff_notify_email). Nobody sees or is emailed what their permissions do not cover.
// Notices are written by the maintenance tick (every 5 minutes) for what is waiting, and at once for proof results. The id of a notice names the thing, so it is written once.
import { hasPermission } from "../rbac.js";
import { queueEmail } from "../email.js";
import { formatMoney } from "./money.js";
import * as repo from "../repositories/adnet-staff-notices.js";
import { TOKENS, notify, on } from "./staff-notice-write.js";
export { TOKENS, notify };

/** The events, for the notification catalogue (docs and tests keep this list and docs/ADNET_NOTIFICATIONS.md the same). */
export const STAFF_FEED_EVENTS = [
  { id: "feed.partner_application", token: "partners", when: "A partner application arrives." },
  { id: "feed.site_waiting", token: "sites", when: "A site waits for approval." },
  { id: "feed.campaign_waiting", token: "campaigns", when: "A campaign waits for approval." },
  { id: "feed.payout_requested", token: "payouts", when: "A partner requests a payout." },
  { id: "feed.claim_opened", token: "claims", when: "A partner opens a claim or appeal." },
  { id: "feed.visits_in_review", token: "review", when: "Visits wait in the review queue (once a day)." },
  { id: "feed.proof_passed", token: "sites", when: "A site ownership proof passes (DNS record, file, meta tag or live snippet)." },
  { id: "feed.proof_failed", token: "sites", when: "Staff run a proof check and it fails." },
  { id: "feed.proof_overridden", token: "sites", when: "A site is approved without a passing proof (with the reason)." },
  { id: "feed.site_auto_approved", token: "sites", when: "A site is approved automatically because its owner proved control (site_auto_approve on)." },
  { id: "feed.proof_lost", token: "sites", when: "A site we do not host failed its daily ownership re-check three times in a row." },
  { id: "feed.integration_unhealthy", token: "health", when: "A site integration is erroring or disconnected (once per site, state and day)." },
  { id: "feed.referral_held", token: "referrals", when: "A referral sign-up is held for review (same network as the referrer)." },
  { id: "feed.referral_clawback", token: "referrals", when: "A referral commission must be settled because its earning was reversed after payout." },
  { id: "feed.referral_budget_used", token: "referrals", when: "The monthly referral budget is used up." }
];

/** The tokens this admin may see. */
export async function visibleTokens(env, admin) {
  const out = [];
  for (const [token, t] of Object.entries(TOKENS)) { for (const r of t.resources) if (await hasPermission(env, admin, "platform", r, "read")) { out.push(token); break; } }
  return out;
}

/** Emails of staff who may see a notice: super admins and everyone with read on one of its permissions. */
export async function recipients(env, token) {
  const resources = TOKENS[token]?.resources || [];
  if (!env.LUMMET_DB || !resources.length) return [];
  const r = await env.LUMMET_DB.prepare(`SELECT DISTINCT a.email FROM lummet_admins a WHERE a.role IN ('super_admin', 'master_admin') OR EXISTS (SELECT 1 FROM lummet_admin_permissions p WHERE p.admin_id = a.id AND p.area = 'platform' AND p.action = 'read' AND p.allowed = 1 AND p.resource IN (${resources.map(() => "?").join(",")}))`).bind(...resources).all();
  return (r.results || []).map((x) => String(x.email || "").trim().toLowerCase()).filter((e) => /^[^\s@]+@[^\s@]+$/.test(e));
}

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
/** Emails new notices, once per person. Runs on the tick. A failure keeps the notice unsent for the next tick (the dedupe key stops doubles). */
export async function sendStaffEmails(env, db, settings, { origin = "", limit = 30 } = {}) {
  if (settings.staff_notify_email === "off") { await repo.skipOldEmails(db); return { emailed: 0 }; }
  const extra = String(settings.notify_staff_emails || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  let emailed = 0;
  for (const n of await repo.unsentEmails(db, limit)) {
    const to = [...new Set([...(await recipients(env, n.resource)), ...extra])];
    const link = n.link ? `${origin}${n.link}` : "";
    let ok = true;
    for (const addr of to) {
      const r = await queueEmail(env, { to: addr, template: "adnet_notice", dedupeKey: `adnet-staff:${n.id}:${addr}`, message: { subject: `Lummet Partner Ads: ${n.title}`.slice(0, 120), text: `${n.body || n.title}${link ? `\n\n${link}` : ""}`, html: `<p>${esc(n.body || n.title)}</p>${link ? `<p><a href="${esc(link)}">Open Partner Ads</a></p>` : ""}` } }).catch(() => ({ ok: false }));
      if (r && r.ok === false) ok = false; else emailed += 1;
    }
    if (ok) await repo.markEmailed(db, n.id);
  }
  return { emailed };
}

/** Looks for what is waiting and writes one notice per thing. Recent items only (three days), at most 40 of each kind per run. */
export async function scanStaffNotices(env, db, settings, { today, referralsOn = false, budgetUsed = null } = {}) {
  if (!on(settings)) return { created: 0 };
  let created = 0;
  const add = async (n) => { if (await notify(db, settings, n)) created += 1; };
  for (const p of await repo.newPartners(db)) await add({ id: `partner:${p.id}`, kind: "feed.partner_application", token: "partners", title: `New partner application: ${p.display_name || "a partner"}`, body: "A partner application waits for a decision.", link: `/platform/ads/partners/${p.id}` });
  for (const s of await repo.newSites(db)) await add({ id: `site:${s.id}`, kind: "feed.site_waiting", token: "sites", title: `Site waiting for approval: ${s.name}`, body: `${s.host} is waiting${s.tenant_id ? "" : ". It is not hosted by Lummet, so check the ownership proof first"}.`, link: `/platform/ads/sites/${s.id}` });
  for (const c of await repo.newCampaigns(db)) await add({ id: `campaign:${c.id}`, kind: "feed.campaign_waiting", token: "campaigns", title: `Campaign waiting for approval: ${c.name}`, body: `From ${c.partner || "a partner"}.`, link: `/platform/ads/campaigns/${c.id}` });
  for (const r of await repo.newPayouts(db)) await add({ id: `payout:${r.id}`, kind: "feed.payout_requested", token: "payouts", title: `Payout requested: ${formatMoney(r.amount_micro)}`, body: `From ${r.partner || "a partner"}.` });
  for (const c of await repo.newClaims(db)) await add({ id: `claim:${c.id}`, kind: "feed.claim_opened", token: "claims", title: "A partner opened a claim", body: `From ${c.partner || "a partner"}.` });
  if (referralsOn) {
    for (const p of await repo.heldReferrals(db)) await add({ id: `refheld:${p.id}`, kind: "feed.referral_held", token: "referrals", title: `Referral held for review: ${p.display_name || "a partner"}`, body: `Referred by ${p.referrer || "a partner"} from the same network. No commission accrues until you decide.`, link: "/platform/ads/referrals?tab=partners&review=1" });
    for (const k of await repo.clawReviews(db)) await add({ id: `refclaw:${k.visit_id}`, kind: "feed.referral_clawback", token: "referrals", title: `Commission to settle: ${formatMoney(k.amount_micro)}`, body: "The earning was reversed after the commission was paid out.", link: "/platform/ads/referrals?tab=commissions&status=clawback_review" });
    if (budgetUsed) await add({ id: `refbudget:${budgetUsed}`, kind: "feed.referral_budget_used", token: "referrals", title: "Monthly referral budget used up", body: "Further commission waits for next month, oldest first." });
  }
  return { created };
}
