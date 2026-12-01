// Partner Ads: staff alerts. One alert can go out on three channels: Slack, a generic webhook (JSON POST) and email.
// Staff alerts do NOT depend on notify_email_enabled (that switch is for partner emails). A channel with nothing configured is skipped.
// Every send is claimed in adnet_alert_log first, so one alert goes out once per channel per key (the key carries the day);
// a failed send gives its claim back and the next maintenance tick tries again.
import { queueEmail } from "../email.js";
import * as repo from "../repositories/adnet-ads.js";
import { normalizeWebhookUrl } from "./config.js";

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
export const CHANNELS = ["slack", "webhook", "email"];

/** Which channels are set up right now: { slack, webhook, email } as booleans / address counts. */
export function configuredChannels(settings) {
  const staff = String(settings.notify_staff_emails || "").split(",").filter(Boolean);
  return { slack: !!normalizeWebhookUrl(settings.alert_slack_webhook_url), webhook: !!normalizeWebhookUrl(settings.alert_webhook_url), email: staff.length };
}

async function post(env, url, body, headers = {}) {
  try {
    const r = await fetch(url, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(5000), headers: { "content-type": "application/json", "user-agent": "lummet-partner-ads-alerts", ...headers }, body });
    return r.status >= 200 && r.status < 300;
  } catch (_) { return false; }
}

async function sign(secret, body) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `sha256=${hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)))}`;
}

/**
 * alert = { key, kind, siteId?, title, text, link? }. Returns { sent: [channels], failed: [channels], skipped: n }.
 * `force` skips the once-per-key rule (the staff "send a test alert" button).
 */
export async function deliverAlert(env, db, settings, alert, { force = false } = {}) {
  const out = { sent: [], failed: [], skipped: 0 };
  const staff = String(settings.notify_staff_emails || "").split(",").filter(Boolean);
  const link = alert.link || "";
  const jobs = [];
  const slack = normalizeWebhookUrl(settings.alert_slack_webhook_url);
  if (slack) jobs.push(["slack", () => post(env, slack, JSON.stringify({ text: `*${alert.title}*\n${alert.text}${link ? `\n<${link}|Open Partner Ads>` : ""}` }))]);
  const hook = normalizeWebhookUrl(settings.alert_webhook_url);
  if (hook) jobs.push(["webhook", async () => {
    const body = JSON.stringify({ event: "lummet.partner_ads.alert", kind: alert.kind, site_id: alert.siteId || null, title: alert.title, text: alert.text, link: link || null, at: new Date().toISOString() });
    const secret = String(env.ADS_ALERT_WEBHOOK_SECRET || "");
    return post(env, hook, body, secret ? { "x-lummet-signature": await sign(secret, body) } : {});
  }]);
  if (staff.length) jobs.push(["email", async () => {
    let ok = true;
    for (const to of staff) {
      const r = await queueEmail(env, { to, template: "adnet_notice", dedupeKey: force ? null : `adnet-alert:${alert.key}:${to}`, message: { subject: `Lummet Partner Ads: ${alert.title}`.slice(0, 120), text: `${alert.text}${link ? `\n\n${link}` : ""}`, html: `<p>${esc(alert.text)}</p>${link ? `<p><a href="${esc(link)}">Open Partner Ads</a></p>` : ""}` } }).catch(() => ({ ok: false }));
      if (r && r.ok === false) ok = false;
    }
    return ok;
  }]);
  for (const [channel, run] of jobs) {
    const key = `${alert.key}:${channel}`;
    if (!force && !(await repo.claimAlert(db, { key, kind: alert.kind, siteId: alert.siteId, channel, detail: alert.text }))) { out.skipped++; continue; }
    if (await run()) { out.sent.push(channel); if (force) await repo.claimAlert(db, { key: `${key}:${Date.now()}`, kind: alert.kind, siteId: alert.siteId, channel, detail: alert.text }).catch(() => {}); }
    else { out.failed.push(channel); if (!force) await repo.releaseAlert(db, key).catch(() => {}); }
  }
  return out;
}
