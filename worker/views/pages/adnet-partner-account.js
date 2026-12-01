// Partner Ads: the partner's Account page. Name, business, phone, preferred contact, channels and password.
// Email and country are shown but fixed: they decide payouts, rates and sign-in. Everything from data goes through h().
import { wrap, tag } from "./adnet-partner-campaigns.js";
import { OVERVIEW_CSS } from "./adnet-partner-overview.js";
import { nbaStrip } from "./adnet-partner-nba.js";
import { sectionAction } from "../../adnet/partner-guidance.js";
import { ERROR_TEXT } from "./adnet-partner.js";
import { CHANNEL_KINDS, MAX_CHANNELS, PASSWORD_MIN } from "../../adnet/validate.js";
import { CONTACT_CHANNELS, CONTACT_LABEL, DIAL, FORMATS } from "../../adnet/contact.js";

const h = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const TEXT = { ...ERROR_TEXT, current_required: "Enter your current password.", password_unchanged: "Choose a password you have not used here before.", password_mismatch: "The two new passwords do not match." };
const err = (errors, k) => (errors && errors[k] ? `<div class="flash flash-error" role="alert">${h(TEXT[errors[k]] || errors[k])}</div>` : "");

export const ACCOUNT_TABS = [["profile", "Profile"], ["channels", "Channels"], ["security", "Password & security"], ["application", "Application"]];
export const accountTab = (t) => (ACCOUNT_TABS.some(([id]) => id === t) ? t : "profile");
/** The sub-tab bar for the Account page. Plain links, so every tab works without a script. */
export const accountTabs = (active) => `<nav class="tabs" aria-label="Account sections">${ACCOUNT_TABS.map(([id, label]) => `<a href="/partner-ads/account${id === "profile" ? "" : `?tab=${id}`}"${id === active ? ' aria-current="page"' : ""}>${h(label)}</a>`).join("")}</nav>`;
const hid = (name, value) => `<input type="hidden" name="${h(name)}" value="${h(value)}" />`;
const STATUS_HELP = { pending: "Staff are reviewing your application. You will get a notice when it is decided.", approved: "Your account is approved. You can start campaigns and make links.", rejected: "Your application was not approved. The reason is on your Overview.", suspended: "Your account is paused. The reason is on your Overview.", disabled: "Your account is closed." };

export function renderAccount({ partner, channels, values = null, errors = {}, pwErrors = {}, flashMessage = null, tab = "profile" }) {
  tab = accountTab(tab);
  const v = values || { display_name: partner.display_name, business_name: partner.business_name, phone: partner.phone, contact_channel: partner.contact_channel, contact_value: partner.contact_value, traffic_sources: partner.traffic_sources, channels };
  const chans = Array.from({ length: MAX_CHANNELS }, (_, i) => v.channels?.[i] || {});
  const sizeOf = (c) => c.audience_size ?? c.audienceSize ?? "";
  const rows = chans.map((c, i) => `<div class="acct-row"><select name="channel_kind_${i}" aria-label="Channel ${i + 1} type"><option value="">Channel type</option>${CHANNEL_KINDS.map((k) => `<option value="${k}"${c.kind === k ? " selected" : ""}>${k}</option>`).join("")}</select>
      <input type="text" name="channel_url_${i}" placeholder="https://" value="${h(c.url)}" aria-label="Channel ${i + 1} address" />
      <input type="text" name="channel_size_${i}" inputmode="numeric" placeholder="Audience size" value="${h(sizeOf(c))}" aria-label="Channel ${i + 1} audience size" /></div>`).join("");
  // One save endpoint handles the whole profile, so each tab carries the other tab's current values as hidden fields.
  const carryChannels = chans.map((c, i) => `${hid(`channel_kind_${i}`, c.kind)}${hid(`channel_url_${i}`, c.url)}${hid(`channel_size_${i}`, sizeOf(c))}`).join("");
  const carryProfile = ["display_name", "business_name", "phone", "contact_channel", "contact_value", "traffic_sources"].map((k) => hid(k, v[k])).join("");
  const dial = DIAL[String(partner.country).toUpperCase()], example = FORMATS[String(partner.country).toUpperCase()]?.[3] || "";
  const flashHtml = flashMessage ? `<div class="flash ${flashMessage.type === "success" ? "flash-success" : "flash-error"}">${h(flashMessage.message)}</div>` : "";
  const intro = (text) => `<h1>Account</h1><p class="muted">${text}</p>${flashHtml}${accountTabs(tab)}${nbaStrip(sectionAction("account", { tab, channels: (channels || []).length }))}`;
  const css = `<style>.acct-row{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px}.acct-row select,.acct-row input{flex:1;min-width:140px;width:auto!important}.acct-fixed td,.acct-fixed th{padding:6px 12px 6px 0;text-align:left}</style>${OVERVIEW_CSS}`;
  let inner;
  if (tab === "channels") {
    inner = `${intro("Tell us where you promote. Staff look at your channels when they review campaigns, so accurate addresses and audience sizes help you get approved faster.")}
  <div class="pcard"><h2>Where you promote</h2><p class="muted">Up to ${MAX_CHANNELS} channels. Use the full https address of each one, and your best estimate of its audience.</p>
  <form method="post" action="/partner-ads/account" autocomplete="on">${hid("tab", "channels")}${carryProfile}
    ${err(errors, "channels")}${rows}<button class="btn" type="submit">Save channels</button></form></div>
  <p class="muted">Your channels are reviewed by staff, so keep them accurate. Your phone, name and contact details are on the <a href="/partner-ads/account">Profile</a> tab.</p>`;
  } else if (tab === "security") {
    inner = `${intro("Keep your account safe. Changing your password signs you out everywhere else, and every change is recorded.")}
  <div class="pcard"><h2>Change password</h2>
  <form method="post" action="/partner-ads/account/password" autocomplete="off">${hid("tab", "security")}
    <label for="current">Current password</label>${err(pwErrors, "current")}<input type="password" id="current" name="current" maxlength="200" required autocomplete="current-password" />
    <label for="next">New password (at least ${PASSWORD_MIN} characters)</label>${err(pwErrors, "next")}<input type="password" id="next" name="next" minlength="${PASSWORD_MIN}" maxlength="200" required autocomplete="new-password" />
    <label for="confirm">New password again</label>${err(pwErrors, "confirm")}<input type="password" id="confirm" name="confirm" minlength="${PASSWORD_MIN}" maxlength="200" required autocomplete="new-password" />
    <button class="btn" type="submit">Change password</button>
    <p class="muted">Changing your password signs you out on your other devices.</p>
  </form></div>
  <div class="pcard"><h2>Two-factor protection</h2><p class="muted">A code from an authenticator app is asked for before payment details change or a payout is requested.</p><p><a class="btn alt" href="/partner-ads/security">Manage two-factor</a></p></div>
  <p class="muted">Forgot your password instead? Sign out and use <a href="/partner-ads/forgot-password">Forgot password</a> on the sign-in page.</p>`;
  } else if (tab === "application") {
    inner = `${intro("What you told us when you applied, and where your application stands. Email and country decide your payouts and rates, so they cannot be edited here. Contact us to change them.")}
  <div class="pcard"><h2>Status ${tag(partner.status)}</h2><p class="muted">${h(STATUS_HELP[partner.status] || "")}</p>
  <table class="acct-fixed"><tbody><tr><th scope="row">Email</th><td>${h(partner.email)}</td></tr><tr><th scope="row">Country</th><td>${h(partner.country)}</td></tr>${partner.business_name ? `<tr><th scope="row">Business</th><td>${h(partner.business_name)}</td></tr>` : ""}<tr><th scope="row">Submitted</th><td>${h(partner.created_at)}</td></tr></tbody></table></div>
  <div class="pcard"><h2>Channels</h2>${channels.length ? `<table><tbody>${channels.map((c) => `<tr><td>${h(c.kind)}</td><td>${h(c.url)}</td><td>${c.audience_size == null ? "" : h(c.audience_size)}</td></tr>`).join("")}</tbody></table>` : `<p class="muted">No channels added yet.</p>`}<p><a href="/partner-ads/account?tab=channels">Edit channels</a></p></div>
  <p class="muted">Read the <a href="/partner-ads/terms">partner terms</a> you agreed to.</p>`;
  } else {
    inner = `${intro("Keep your details current. Every change is recorded and you get a notice, so you can spot one you did not make.")}
  <table class="acct-fixed"><tbody><tr><th scope="row">Email</th><td>${h(partner.email)}</td></tr><tr><th scope="row">Country</th><td>${h(partner.country)}</td></tr><tr><th scope="row">Status</th><td>${h(partner.status)}</td></tr></tbody></table>
  <p class="muted">Email and country decide your payouts and rates, so they cannot be edited here. Contact us to change them.</p>
  <div class="pcard"><h2>Your details</h2>
  <form method="post" action="/partner-ads/account" autocomplete="on">${hid("tab", "profile")}${carryChannels}
    ${err(errors, "channels")}
    <label for="display_name">Your name</label>${err(errors, "display_name")}<input type="text" id="display_name" name="display_name" maxlength="80" required value="${h(v.display_name)}" />
    <label for="business_name">Business or channel name (optional)</label>${err(errors, "business_name")}<input type="text" id="business_name" name="business_name" maxlength="120" value="${h(v.business_name)}" />
    <label for="phone">Phone number${dial ? ` (without +${h(dial)})` : ""}</label>${err(errors, "phone")}<input type="tel" id="phone" name="phone" inputmode="tel" maxlength="24" required value="${h(v.phone)}" placeholder="${h(example)}" />
    <label for="contact_channel">How should we contact you?</label>${err(errors, "contact_channel")}<select id="contact_channel" name="contact_channel" required><option value="">Choose</option>${CONTACT_CHANNELS.map((c) => `<option value="${c}"${v.contact_channel === c ? " selected" : ""}>${h(CONTACT_LABEL[c])}</option>`).join("")}</select>
    <label for="contact_value">Your contact detail for that channel</label>${err(errors, "contact_value")}<input type="text" id="contact_value" name="contact_value" maxlength="120" value="${h(v.contact_value)}" />
    <label for="traffic_sources">Expected traffic sources (optional)</label>${err(errors, "traffic_sources")}<input type="text" id="traffic_sources" name="traffic_sources" maxlength="500" value="${h(v.traffic_sources)}" />
    <button class="btn" type="submit">Save details</button>
  </form></div>`;
  }
  return wrap("Account", `${css}${inner}`);
}
