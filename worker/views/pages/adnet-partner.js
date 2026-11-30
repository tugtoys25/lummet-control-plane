// Partner Ads: partner-facing pages (sign-up, sign-in, status). Plain forms, no scripts. Everything that comes from data goes through h().
import { renderAuthShell } from "../layout.js";
import { wrap } from "./adnet-partner-campaigns.js";
import { countrySelect } from "./adnet-pickers.js";
import { CHANNEL_KINDS, MAX_CHANNELS, PASSWORD_MIN } from "../../adnet/validate.js";

const h = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const WIDE = `<style>.auth-card textarea,.auth-card select{width:100%;padding:11px 14px;font:inherit;color:var(--ink);background:var(--bg);border:1px solid var(--border-strong);border-radius:var(--radius-sm)}.auth-card textarea{min-height:96px}.auth-card .row{display:flex;gap:8px;flex-wrap:wrap}.auth-card .row>*{flex:1 1 140px}.auth-card .check{display:flex;gap:8px;align-items:flex-start;font-weight:400}.auth-card .check input{margin-top:5px}.auth-card table{width:100%;border-collapse:collapse;font-size:var(--fs-sm)}.auth-card td,.auth-card th{padding:6px 4px;text-align:left;border-bottom:1px solid var(--border)}.auth-card .tag{display:inline-block;padding:2px 10px;border-radius:999px;border:1px solid var(--border-strong);font-size:var(--fs-xs);font-weight:700}</style>`;
const flash = (f) => (f && f.message ? `<div class="auth-flash"><div class="flash-${f.type === "success" ? "success" : "error"}">${h(f.message)}</div></div>` : "");

export const ERROR_TEXT = {
  turnstile_required: "Please complete the security check.", turnstile_failed: "The security check failed. Try again.", turnstile_verification_unavailable: "The security check could not be completed. Try again.",
  invalid_email: "Enter a valid email address.", password_too_short: `Use at least ${PASSWORD_MIN} characters.`, password_too_long: "Use at most 200 characters.",
  password_same_as_email: "The password must differ from the email address.", name_2_to_80: "Enter your name (2 to 80 characters).", too_long: "That is too long.",
  invalid_country: "Choose a country.", strategy_20_to_2000: "Describe how you will promote (20 to 2000 characters).", must_confirm: "Please confirm the information is accurate.",
  invalid_channel: "Each channel needs a type and an https address (audience size optional, whole number).", need_one_channel: "Add at least one channel.", too_many_channels: `At most ${MAX_CHANNELS} channels.`,
  too_many_attempts: "Too many attempts. Try again later.", invalid_credentials: "Wrong email or password.", account_disabled: "This account has been closed."
};

const turnstile = (siteKey) => (siteKey ? `<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script><div class="cf-turnstile auth-turnstile" data-sitekey="${h(siteKey)}"></div>` : "");

export function renderRegister({ values = {}, errors = {}, flashMessage = null, open = true, turnstileSiteKey = "" }) {
  if (!open) return renderAuthShell({ title: "Partner sign-up", bodyHtml: `<h1>Partner sign-up</h1><p class="auth-sub">Applications are closed at the moment.</p><p class="auth-alt"><a href="/partner-ads/login">Sign in</a></p>` });
  const err = (k) => (errors[k] ? `<div class="auth-flash"><div class="flash-error">${h(ERROR_TEXT[errors[k]] || errors[k])}</div></div>` : "");
  const rows = Array.from({ length: 3 }, (_, i) => {
    const c = (values.channels || [])[i] || {};
    return `<div class="row"><select name="channel_kind_${i}" aria-label="Channel ${i + 1} type"><option value="">Channel type</option>${CHANNEL_KINDS.map((k) => `<option value="${k}"${c.kind === k ? " selected" : ""}>${k}</option>`).join("")}</select>
      <input type="text" name="channel_url_${i}" placeholder="https://" value="${h(c.url)}" aria-label="Channel ${i + 1} address" />
      <input type="text" name="channel_size_${i}" inputmode="numeric" placeholder="Audience size" value="${h(c.audience_size)}" aria-label="Channel ${i + 1} audience size" /></div>`;
  }).join("");
  const body = `${WIDE}<h1>Become a partner</h1><p class="auth-sub">Tell us how you will bring visitors. Staff review every application.</p>${flash(flashMessage ? { message: flashMessage, type: "error" } : null)}
  <form method="post" action="/partner-ads/register" autocomplete="on">
    <label for="display_name">Your name</label>${err("display_name")}<input type="text" id="display_name" name="display_name" maxlength="80" required value="${h(values.display_name)}" />
    <label for="business_name">Business or channel name (optional)</label>${err("business_name")}<input type="text" id="business_name" name="business_name" maxlength="120" value="${h(values.business_name)}" />
    <label for="email">Email</label>${err("email")}<input type="email" id="email" name="email" maxlength="254" required value="${h(values.email)}" />
    <label for="password">Password (at least ${PASSWORD_MIN} characters)</label>${err("password")}<input type="password" id="password" name="password" minlength="${PASSWORD_MIN}" maxlength="200" required autocomplete="new-password" />
    <label>Country</label>${err("country")}${countrySelect("country", { selected: String(values.country || "").toUpperCase() })}
    <label>Channels: where you will promote (up to ${MAX_CHANNELS}; three rows shown)</label>${err("channels")}${rows}
    <label for="strategy">How will you promote?</label>${err("strategy")}<textarea id="strategy" name="strategy" maxlength="2000" required>${h(values.strategy)}</textarea>
    <label for="traffic_sources">Expected traffic sources (optional)</label>${err("traffic_sources")}<input type="text" id="traffic_sources" name="traffic_sources" maxlength="500" value="${h(values.traffic_sources)}" />
    ${err("accurate")}<label class="check"><input type="checkbox" name="accurate" ${values.accurate ? "checked" : ""} /> I confirm the information above is accurate.</label>
    ${turnstile(turnstileSiteKey)}<button class="auth-btn" type="submit">Send application</button>
  </form><p class="auth-alt">Already applied? <a href="/partner-ads/login">Sign in</a></p>`;
  return renderAuthShell({ title: "Partner sign-up", bodyHtml: body });
}

export const renderRegistered = () => renderAuthShell({ title: "Application received", bodyHtml: `<h1>Application received</h1><p class="auth-sub">Thank you. Sign in with your email and password to see the status of your application. If you already had an account with this email, nothing was changed.</p><p class="auth-alt"><a href="/partner-ads/login">Sign in</a></p>` });

export function renderLogin({ error = null, flashMessage = null, email = "", registrationOpen = false, turnstileSiteKey = "" }) {
  const msg = error ? { message: ERROR_TEXT[error] || "Could not sign in.", type: "error" } : flashMessage ? { message: flashMessage, type: "success" } : null;
  return renderAuthShell({ title: "Partner sign-in", bodyHtml: `<h1>Partner sign-in</h1><p class="auth-sub">For advertising partners.</p>${flash(msg)}
    <form method="post" action="/partner-ads/login"><label for="email">Email</label><input type="email" id="email" name="email" required autocomplete="username" value="${h(email)}" />
    <label for="password">Password</label><input type="password" id="password" name="password" required autocomplete="current-password" />
    ${turnstile(turnstileSiteKey)}<button class="auth-btn" type="submit">Sign in</button></form>${registrationOpen ? `<p class="auth-alt">New here? <a href="/partner-ads/register">Apply to become a partner</a></p>` : ""}` });
}

const STATUS_TEXT = {
  pending: "Your application is waiting for review. You will see the decision here.",
  approved: "Your application is approved. You can start campaigns and make tracking links.",
  rejected: "Your application was not approved.",
  suspended: "Your account is suspended. You cannot start campaigns until staff reactivate it."
};

export function renderDashboard({ partner, channels, notifications }) {
  const unread = notifications.filter((n) => !n.read_at).length;
  const body = `<h1>Welcome, ${h(partner.display_name)}</h1>
  <p class="muted">Application status: <span class="tag">${h(partner.status)}</span></p>
  <p>${h(STATUS_TEXT[partner.status] || "")}</p>
  ${partner.status_reason && ["rejected", "suspended"].includes(partner.status) ? `<p><strong>Message from staff:</strong> ${h(partner.status_reason)}</p>` : ""}
  <h2>Notifications${unread ? ` (${unread} new)` : ""}</h2>
  ${notifications.length ? `<table><tbody>${notifications.map((n) => `<tr><td>${n.read_at ? "" : "<strong>New</strong> "}${h(n.title)}${n.body ? `<div style="color:var(--text-dim)">${h(n.body)}</div>` : ""}</td><td>${h(n.created_at)}</td></tr>`).join("")}</tbody></table>
  ${unread ? `<form method="post" action="/partner-ads/notifications/read"><button class="btn" type="submit">Mark all as read</button></form>` : ""}` : `<p class="muted">Nothing yet.</p>`}
  <form method="post" action="/partner-ads/preferences"><label for="email_notices">Email me these notices</label><select id="email_notices" name="email_notices"><option value="on">Yes</option><option value="off"${partner.email_notices === "off" ? " selected" : ""}>No</option></select> <button class="btn" type="submit">Save</button></form>
  <h2>Your application</h2>
  <table><tbody><tr><th>Email</th><td>${h(partner.email)}</td></tr><tr><th>Country</th><td>${h(partner.country)}</td></tr>${partner.business_name ? `<tr><th>Business</th><td>${h(partner.business_name)}</td></tr>` : ""}<tr><th>Submitted</th><td>${h(partner.created_at)}</td></tr></tbody></table>
  <h2>Channels</h2><table><tbody>${channels.map((c) => `<tr><td>${h(c.kind)}</td><td>${h(c.url)}</td><td>${c.audience_size == null ? "" : h(c.audience_size)}</td></tr>`).join("")}</tbody></table>
  ${partner.status === "approved" ? `<p><a href="/partner-ads/campaigns">Your campaigns</a></p>` : ""}`;
  return wrap("Dashboard", body);
}
