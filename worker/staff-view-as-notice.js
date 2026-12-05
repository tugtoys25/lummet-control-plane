// =====================================================
// STAFF VIEW-AS: TELLING THE CUSTOMER  (no migration)
//
// When a staff support session opens, the customer's organization owners and the person whose account was opened get one email: who,
// when, until when, why, and what staff cannot do in it. A staff-managed setting decides whether that happens:
//
//   STAFF_VIEW_AS_NOTIFY = on      (default) emailed; a staff member with "update" on Customer access, or a super admin, may switch it
//                                  off for ONE session by writing a reason (5-300 characters), which is kept in the audit log
//                          always  emailed every time; nobody can switch it off
//                          off     never emailed
//   an unset or invalid value means on: a mistake in the setting can only ever tell the customer more, never less.
//
// What this does not do: it does not hide the session from the customer. The start and end of every support session, with the reason
// staff wrote, stay in the customer's activity log whatever this setting says, and the customer's banner is unchanged.
//
// FAIL SOFT. The email is a courtesy and an audit aid, never a gate: a missing provider, no recipient or a queue error is recorded and the
// session still opens. One audit row (action view_as_request_notice_*, a staff-only family the customer feeds already leave out) records what
// happened, including a silenced session and its reason.
// Only verified, unsuppressed addresses receive it, each at most once per session (dedupe key).
// =====================================================
import { queueEmail, emailHash, portalLink, emailConfigured } from "./email.js";
import { logAudit } from "./audit.js";
import * as notifRepo from "./repositories/billing-notifications.js";

export const NOTICE_POLICIES = ["off", "on", "always"];
export const SILENCE_REASON_MIN = 5;
export const SILENCE_REASON_MAX = 300;

export function noticePolicy(env) {
  const v = String((env && env.STAFF_VIEW_AS_NOTIFY) ?? "on").trim().toLowerCase();
  return NOTICE_POLICIES.includes(v) ? v : "on";
}

const clean = (v) => String(v ?? "").replace(/\s+/g, " ").trim();

/**
 * Decides, before anything is opened, whether this session's start is announced.
 * `notifyCustomer` is what staff asked for (default true); `canSilence` is the caller's verdict on the permission.
 * Asking to silence when that is not allowed is refused, not quietly ignored, so staff never believe they were silent when they were not.
 */
export function decideNotice({ policy, notifyCustomer = true, silenceReason = "", canSilence = false }) {
  const wantsSilence = notifyCustomer === false;
  if (policy === "off") return { ok: true, send: false, silenced: false, why: "policy_off" };
  if (!wantsSilence) return { ok: true, send: true, silenced: false };
  if (policy === "always") return { ok: false, status: 403, error: "notice_required" };
  if (!canSilence) return { ok: false, status: 403, error: "silence_not_permitted" };
  const reason = clean(silenceReason);
  if (reason.length < SILENCE_REASON_MIN || reason.length > SILENCE_REASON_MAX) return { ok: false, status: 422, error: "silence_reason_required" };
  return { ok: true, send: false, silenced: true, silenceReason: reason, why: "silenced_by_staff" };
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const when = (iso) => `${String(new Date(iso).toISOString()).slice(0, 16).replace("T", " ")} UTC`;

/** The message. Exported for tests. No staff name or address is included; the reason is the one the customer's banner already shows. */
export function renderNotice({ brand, orgName, reason, startedAt, expiresAt, minutes, sensitive, restrictions, dashboardUrl }) {
  const subject = `${brand} support opened your account to help you`.slice(0, 120);
  const blocked = (restrictions || []).map((t) => String(t).replace(/ in a support session\.?$/, "")).filter(Boolean);
  const lines = [
    `A member of the ${brand} support team opened ${orgName ? `the ${orgName} account` : "your account"} to look into something for you.`,
    "",
    `Started: ${when(startedAt)}`,
    `Ends automatically: ${when(expiresAt)} (at most ${minutes} minutes)`,
    `Reason given: ${reason}`,
    "",
    sensitive
      ? "This session was approved to include security-sensitive actions."
      : `While it is open they cannot: ${blocked.join("; ")}.`,
    "",
    "Everything they do is recorded under their name and appears in your organization's activity log. A red support banner is shown on every page while the session is open.",
    "",
    "If you did not ask for help, or this does not look right, contact support from your dashboard straight away."
  ];
  const text = lines.join("\n") + (dashboardUrl ? `\n\nOpen your dashboard: ${dashboardUrl}` : "");
  const html = `<p>A member of the ${esc(brand)} support team opened ${orgName ? `the <b>${esc(orgName)}</b> account` : "your account"} to look into something for you.</p>`
    + `<p>Started: ${esc(when(startedAt))}<br>Ends automatically: ${esc(when(expiresAt))} (at most ${esc(minutes)} minutes)<br>Reason given: ${esc(reason)}</p>`
    + (sensitive ? "<p>This session was approved to include security-sensitive actions.</p>" : `<p>While it is open they cannot: ${esc(blocked.join("; "))}.</p>`)
    + "<p>Everything they do is recorded under their name and appears in your organization's activity log. A red support banner is shown on every page while the session is open.</p>"
    + "<p>If you did not ask for help, or this does not look right, contact support from your dashboard straight away.</p>"
    + (dashboardUrl ? `<p><a href="${esc(dashboardUrl)}">Open your dashboard</a></p>` : "");
  return { subject, text, html };
}

async function recipientsFor(env, { organizationId, userId }) {
  const byEmail = new Map();
  if (organizationId) for (const o of await notifRepo.listOwners(env, organizationId)) byEmail.set(String(o.email).toLowerCase(), o);
  if (userId) { const u = await notifRepo.getActiveUserForNotice(env, userId); if (u) byEmail.set(String(u.email).toLowerCase(), u); }
  const eligible = [...byEmail.values()].filter((o) => o.email_verified_at);
  const hashes = new Map();
  for (const o of eligible) hashes.set(o.email, await emailHash(o.email));
  const suppressed = await notifRepo.suppressedAmong(env, [...hashes.values()]);
  return eligible.filter((o) => !suppressed.has(hashes.get(o.email))).map((o) => ({ email: o.email, hash: hashes.get(o.email) }));
}

/**
 * Called once, right after a support session has opened. Never throws. Returns what staff should be told:
 *   { status: "queued" | "silenced" | "off" | "no_recipient" | "failed", recipients, emailConfigured }
 */
export async function announceSession(env, { decision, admin, impersonationId, organization, user, reason, startedAt, expiresAt, minutes, sensitive, restrictions, requestId = null, ipHash = null, endpoint = null, method = null }) {
  const record = (action, ok, detail) => logAudit(env, {
    adminId: admin ? admin.id : null, customerUserId: user ? user.id : null, organizationId: organization ? organization.id : null, endpoint, method,
    resource: "customer_session", resourceId: impersonationId, action, success: ok, statusCode: ok ? 200 : 500, errorMessage: ok ? null : detail,
    reason: ok && detail ? String(detail).slice(0, 500) : null, requestId, ipHash
  }).catch(() => {});
  try {
    if (!decision.send) {
      if (decision.silenced) { await record("view_as_request_notice_silenced", true, decision.silenceReason); return { status: "silenced", recipients: 0, emailConfigured: emailConfigured(env) }; }
      await record("view_as_request_notice_off", true, "STAFF_VIEW_AS_NOTIFY is off");
      return { status: "off", recipients: 0, emailConfigured: emailConfigured(env) };
    }
    const recipients = await recipientsFor(env, { organizationId: organization ? organization.id : null, userId: user ? user.id : null });
    if (!recipients.length) { await record("view_as_request_notice_skipped", true, "no verified recipient"); return { status: "no_recipient", recipients: 0, emailConfigured: emailConfigured(env) }; }
    const message = renderNotice({
      brand: String((env && env.BRAND_NAME) || "Lummet").slice(0, 60),
      orgName: organization ? organization.name : null, reason, startedAt, expiresAt, minutes, sensitive, restrictions, dashboardUrl: portalLink(env, "/app/overview")
    });
    let queued = 0;
    for (const r of recipients) {
      const q = await queueEmail(env, { to: r.email, template: "staff_view_as_notice", message, organizationId: organization ? organization.id : null, dedupeKey: `sva:${impersonationId}:${r.hash.slice(0, 16)}` });
      if (q.ok) queued += 1;
    }
    if (!queued) { await record("view_as_request_notice_failed", false, "could not queue the email"); return { status: "failed", recipients: 0, emailConfigured: emailConfigured(env) }; }
    await record("view_as_request_notice_queued", true, `${queued} recipient${queued === 1 ? "" : "s"}`);
    return { status: "queued", recipients: queued, emailConfigured: emailConfigured(env) };
  } catch (e) {
    console.error(JSON.stringify({ msg: "staff_view_as_notice_failed", impersonationId, error: String((e && e.message) || e).slice(0, 200) }));
    await record("view_as_request_notice_failed", false, String((e && e.message) || e).slice(0, 200));
    return { status: "failed", recipients: 0, emailConfigured: emailConfigured(env) };
  }
}
