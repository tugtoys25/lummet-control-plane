// Partner Ads: partner-facing pages (sign-up, sign-in, status). Plain forms, no scripts. Everything that comes from data goes through h().
import { renderAuthShell } from "../layout.js";
import { wrap } from "./adnet-partner-campaigns.js";
import { countrySelect } from "./adnet-pickers.js";
import { CONTACT_CSS, phoneField, contactField, termsField, contactScript } from "./adnet-contact-fields.js";
import { nonceToken } from "../../csp.js";
import { PRIVACY_URL, TERMS_URL } from "../../adnet/legal-links.js";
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
  invalid_phone: "Enter a valid phone number for the country you chose.", choose_contact: "Choose how we should contact you.",
  invalid_telegram: "Enter a Telegram username (5 to 32 letters, numbers or _) or a number with its country code.",
  invalid_whatsapp: "Enter a WhatsApp number with its country code.", invalid_call: "Enter the number to call, with its country code.",
  invalid_email_contact: "Enter a valid email address.", must_accept_terms: "Accept the Partner Ads terms to continue.",
  too_many_attempts: "Too many attempts. Try again later.", invalid_credentials: "Wrong email or password.", account_disabled: "This account has been closed.",
  invalid_link: "This reset link is not valid any more. Ask for a new one.", password_mismatch: "The two passwords do not match."
};

// The widget has its own reserved space above the button, so it never covers or shifts anything. It stretches with the card,
// and switches to the compact size where the card is narrower than the normal widget (300px).
const turnstile = (siteKey) => (siteKey ? `<style>.auth-card .auth-turnstile{display:block;position:static;width:100%;min-height:65px;margin:18px 0 0}.auth-card .auth-turnstile[data-size=compact]{min-height:140px;display:flex;justify-content:center}@media(max-width:440px){.auth-card{padding-left:12px;padding-right:12px}}</style><div class="cf-turnstile auth-turnstile" data-sitekey="${h(siteKey)}" data-size="flexible"></div><script nonce="${nonceToken()}">(function(){var w=document.querySelector('.cf-turnstile');if(w&&w.clientWidth&&w.clientWidth<300)w.setAttribute('data-size','compact')})();</script><script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>` : "");

/** The referral code comes with the link and is carried in a hidden field: nobody has to type it. Without a link, an optional box is shown only while referrals are on. */
const referralField = (code, on) => (code
  ? `<input type="hidden" name="referral_code" value="${h(code)}" /><p class="muted" style="margin:6px 0">You were invited by a Partner Ads member. Your invitation is applied automatically.</p>`
  : on ? `<label for="referral_code">Referral code (optional)</label><input type="text" id="referral_code" name="referral_code" maxlength="8" autocomplete="off" autocapitalize="characters" spellcheck="false" />` : "");

export function renderRegister({ values = {}, errors = {}, flashMessage = null, open = true, turnstileSiteKey = "", privacyUrl = "", refCode = "", referralsOn = false }) {
  if (!open) return renderAuthShell({ title: "Partner sign-up", bodyHtml: `<h1>Partner sign-up</h1><p class="auth-sub">Applications are closed at the moment.</p><p class="auth-alt"><a href="/partner-ads/login">Sign in</a></p>` });
  const err = (k) => (errors[k] ? `<div class="auth-flash"><div class="flash-error">${h(ERROR_TEXT[errors[k]] || errors[k])}</div></div>` : "");
  const rows = Array.from({ length: 3 }, (_, i) => {
    const c = (values.channels || [])[i] || {};
    return `<div class="row"><select name="channel_kind_${i}" aria-label="Channel ${i + 1} type"><option value="">Channel type</option>${CHANNEL_KINDS.map((k) => `<option value="${k}"${c.kind === k ? " selected" : ""}>${k}</option>`).join("")}</select>
      <input type="text" name="channel_url_${i}" placeholder="https://" value="${h(c.url)}" aria-label="Channel ${i + 1} address" />
      <input type="text" name="channel_size_${i}" inputmode="numeric" placeholder="Audience size" value="${h(c.audience_size)}" aria-label="Channel ${i + 1} audience size" /></div>`;
  }).join("");
  const body = `${WIDE}<style>${CONTACT_CSS}</style><h1>Become a partner</h1><p class="auth-sub">Tell us how you will bring visitors. Staff review every application.</p>${flash(flashMessage ? { message: flashMessage, type: "error" } : null)}
  <form method="post" action="/partner-ads/register" autocomplete="on">
    <label for="display_name">Your name</label>${err("display_name")}<input type="text" id="display_name" name="display_name" maxlength="80" required value="${h(values.display_name)}" />
    <label for="business_name">Business or channel name (optional)</label>${err("business_name")}<input type="text" id="business_name" name="business_name" maxlength="120" value="${h(values.business_name)}" />
    <label for="email">Email</label>${err("email")}<input type="email" id="email" name="email" maxlength="254" required value="${h(values.email)}" />
    <label for="password">Password (at least ${PASSWORD_MIN} characters)</label>${err("password")}<input type="password" id="password" name="password" minlength="${PASSWORD_MIN}" maxlength="200" required autocomplete="new-password" />
    <label>Country</label>${err("country")}${countrySelect("country", { selected: String(values.country || "").toUpperCase() })}
    ${phoneField(values, err("phone"))}
    <label>Channels: where you will promote (up to ${MAX_CHANNELS}; three rows shown)</label>${err("channels")}${rows}
    <label for="strategy">How will you promote?</label>${err("strategy")}<textarea id="strategy" name="strategy" maxlength="2000" required>${h(values.strategy)}</textarea>
    <label for="traffic_sources">Expected traffic sources (optional)</label>${err("traffic_sources")}<input type="text" id="traffic_sources" name="traffic_sources" maxlength="500" value="${h(values.traffic_sources)}" />
    ${contactField(values, { channel: err("contact_channel"), value: err("contact_value") })}
    ${err("accurate")}<label class="pa-check"><input type="checkbox" name="accurate" ${values.accurate ? "checked" : ""} /> <span>I confirm the information above is accurate.</span></label>
    ${termsField(values, err("terms"), privacyUrl)}
    ${referralField(refCode, referralsOn)}${turnstile(turnstileSiteKey)}<button class="auth-btn" type="submit">Send application</button>
  </form><p class="auth-alt">Already applied? <a href="/partner-ads/login">Sign in</a></p>${contactScript()}`;
  return renderAuthShell({ title: "Partner sign-up", bodyHtml: body });
}

export function renderPublicTerms({ version }) {
  const links = `<p><a href="${TERMS_URL}">Lummet terms of service</a> and <a href="${PRIVACY_URL}">privacy notice</a>.</p>`;
  const body = version
    ? `<h1>${h(version.title)}</h1><p class="auth-sub">Standard partner terms, version ${h(version.version)}.</p><div style="white-space:pre-wrap;overflow-wrap:anywhere">${h(version.body)}</div>`
    : `<h1>Partner Ads terms</h1><p class="auth-sub">The partner terms have not been published yet. Contact us before you apply if you need to read them first.</p>`;
  return renderAuthShell({ title: "Partner Ads terms", bodyHtml: `${body}${links}<p class="auth-alt"><a href="/partner-ads/register">Back to the application</a></p>` });
}

export const renderRegistered = () => renderAuthShell({ title: "Application received", bodyHtml: `<h1>Application received</h1><p class="auth-sub">Thank you. Sign in with your email and password to see the status of your application. If you already had an account with this email, nothing was changed.</p><p class="auth-alt"><a href="/partner-ads/login">Sign in</a></p>` });

export function renderLogin({ error = null, flashMessage = null, email = "", registrationOpen = false, turnstileSiteKey = "" }) {
  const msg = error ? { message: ERROR_TEXT[error] || "Could not sign in.", type: "error" } : flashMessage ? { message: flashMessage, type: "success" } : null;
  return renderAuthShell({ title: "Partner sign-in", bodyHtml: `<h1>Partner sign-in</h1><p class="auth-sub">For advertising partners.</p>${flash(msg)}
    <form method="post" action="/partner-ads/login"><label for="email">Email</label><input type="email" id="email" name="email" required autocomplete="username" value="${h(email)}" />
    <label for="password">Password</label><input type="password" id="password" name="password" required autocomplete="current-password" />
    ${turnstile(turnstileSiteKey)}<button class="auth-btn" type="submit">Sign in</button></form><p class="auth-alt"><a href="/partner-ads/forgot-password">Forgot your password?</a></p>${registrationOpen ? `<p class="auth-alt">New here? <a href="/partner-ads/register">Apply to become a partner</a></p>` : ""}` });
}

/** Step 1: ask for a link. The same confirmation is shown whether or not the address has an account. */
export function renderForgotPassword({ error = null, email = "", sent = false, turnstileSiteKey = "" }) {
  if (sent) return renderAuthShell({ title: "Check your email", bodyHtml: `<h1>Check your email</h1><p class="auth-sub">If there is a partner account for that address, we have sent a link to choose a new password. It works once and expires in one hour.</p><p class="auth-sub">Nothing arrived? Look in your spam folder, or ask again in a few minutes.</p><p class="auth-alt"><a href="/partner-ads/login">Back to sign in</a></p>` });
  const msg = error ? { message: ERROR_TEXT[error] || "Could not send the link. Try again.", type: "error" } : null;
  return renderAuthShell({ title: "Reset your password", bodyHtml: `<h1>Reset your password</h1><p class="auth-sub">Enter the email address of your partner account and we will send you a link to choose a new password.</p>${flash(msg)}
    <form method="post" action="/partner-ads/forgot-password"><label for="email">Email</label><input type="email" id="email" name="email" required maxlength="254" autocomplete="username" value="${h(email)}" />
    ${turnstile(turnstileSiteKey)}<button class="auth-btn" type="submit">Send reset link</button></form><p class="auth-alt"><a href="/partner-ads/login">Back to sign in</a></p>` });
}

/** Step 2: choose the new password. The token comes back as a hidden field; it is never shown on the page. */
export function renderResetPassword({ token = "", valid = true, errors = {}, turnstileSiteKey = "" }) {
  if (!valid) return renderAuthShell({ title: "Link not valid", bodyHtml: `<h1>This link is not valid</h1><p class="auth-sub">Reset links work once and expire after one hour. Ask for a new one.</p><p class="auth-alt"><a href="/partner-ads/forgot-password">Send me a new link</a></p>` });
  const err = (k) => (errors[k] ? `<div class="auth-flash"><div class="flash-error">${h(ERROR_TEXT[errors[k]] || errors[k])}</div></div>` : "");
  return renderAuthShell({ title: "Choose a new password", bodyHtml: `<h1>Choose a new password</h1><p class="auth-sub">You will be signed out on all devices.</p>${err("form")}
    <form method="post" action="/partner-ads/reset-password"><input type="hidden" name="token" value="${h(token)}" />
    <label for="next">New password (at least ${PASSWORD_MIN} characters)</label>${err("next")}<input type="password" id="next" name="next" minlength="${PASSWORD_MIN}" maxlength="200" required autocomplete="new-password" />
    <label for="confirm">Repeat the new password</label>${err("confirm")}<input type="password" id="confirm" name="confirm" minlength="${PASSWORD_MIN}" maxlength="200" required autocomplete="new-password" />
    ${turnstile(turnstileSiteKey)}<button class="auth-btn" type="submit">Save new password</button></form>` });
}

const STATUS_TEXT = {
  pending: "Your application is waiting for review. You will see the decision here.",
  approved: "Your application is approved. You can start campaigns and make tracking links.",
  rejected: "Your application was not approved.",
  suspended: "Your account is suspended. You cannot start campaigns until staff reactivate it."
};

export function renderDashboard({ partner, channels, notifications, overview = null }) {
  const unread = notifications.filter((n) => !n.read_at).length;
  const body = `<h1>Welcome, ${h(partner.display_name)}</h1>
  <p class="muted">Application status: <span class="tag">${h(partner.status)}</span></p>
  <p>${h(STATUS_TEXT[partner.status] || "")}</p>
  ${partner.status_reason && ["rejected", "suspended"].includes(partner.status) ? `<p><strong>Message from staff:</strong> ${h(partner.status_reason)}</p>` : ""}
  ${overview || ""}
  <h2>Notifications${unread ? ` (${unread} new)` : ""}</h2>
  ${notifications.length ? `<table><tbody>${notifications.map((n) => `<tr><td>${n.read_at ? "" : "<strong>New</strong> "}${h(n.title)}${n.body ? `<div style="color:var(--text-dim)">${h(n.body)}</div>` : ""}</td><td>${h(n.created_at)}</td></tr>`).join("")}</tbody></table>
  ${unread ? `<form method="post" action="/partner-ads/notifications/read"><button class="btn" type="submit">Mark all as read</button></form>` : ""}` : `<p class="muted">Nothing yet.</p>`}
  <form method="post" action="/partner-ads/preferences"><label for="email_notices">Email me these notices</label><select id="email_notices" name="email_notices"><option value="on">Yes</option><option value="off"${partner.email_notices === "off" ? " selected" : ""}>No</option></select> <button class="btn" type="submit">Save</button></form>
  <h2>Your application</h2>
  <table><tbody><tr><th>Email</th><td>${h(partner.email)}</td></tr><tr><th>Country</th><td>${h(partner.country)}</td></tr>${partner.business_name ? `<tr><th>Business</th><td>${h(partner.business_name)}</td></tr>` : ""}<tr><th>Submitted</th><td>${h(partner.created_at)}</td></tr></tbody></table>
  <p><a href="/partner-ads/account">Edit your details or change your password</a></p>
  <h2>Channels</h2><table><tbody>${channels.map((c) => `<tr><td>${h(c.kind)}</td><td>${h(c.url)}</td><td>${c.audience_size == null ? "" : h(c.audience_size)}</td></tr>`).join("")}</tbody></table>
  ${partner.status === "approved" ? `<p><a href="/partner-ads/campaigns">Your campaigns</a></p>` : ""}`;
  return wrap("Dashboard", body);
}
