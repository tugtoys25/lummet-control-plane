// Partner Ads: the partner's Account page. Name, business, phone, preferred contact, channels and password.
// Email and country are shown but fixed: they decide payouts, rates and sign-in. Everything from data goes through h().
import { wrap } from "./adnet-partner-campaigns.js";
import { ERROR_TEXT } from "./adnet-partner.js";
import { CHANNEL_KINDS, MAX_CHANNELS, PASSWORD_MIN } from "../../adnet/validate.js";
import { CONTACT_CHANNELS, CONTACT_LABEL, DIAL, FORMATS } from "../../adnet/contact.js";

const h = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const TEXT = { ...ERROR_TEXT, current_required: "Enter your current password.", password_unchanged: "Choose a password you have not used here before.", password_mismatch: "The two new passwords do not match." };
const err = (errors, k) => (errors && errors[k] ? `<div class="flash flash-error" role="alert">${h(TEXT[errors[k]] || errors[k])}</div>` : "");

export function renderAccount({ partner, channels, values = null, errors = {}, pwErrors = {}, flashMessage = null }) {
  const v = values || { display_name: partner.display_name, business_name: partner.business_name, phone: partner.phone, contact_channel: partner.contact_channel, contact_value: partner.contact_value, traffic_sources: partner.traffic_sources, channels };
  const rows = Array.from({ length: MAX_CHANNELS }, (_, i) => {
    const c = (v.channels || [])[i] || {};
    const size = c.audience_size ?? c.audienceSize ?? "";
    return `<div class="acct-row"><select name="channel_kind_${i}" aria-label="Channel ${i + 1} type"><option value="">Channel type</option>${CHANNEL_KINDS.map((k) => `<option value="${k}"${c.kind === k ? " selected" : ""}>${k}</option>`).join("")}</select>
      <input type="text" name="channel_url_${i}" placeholder="https://" value="${h(c.url)}" aria-label="Channel ${i + 1} address" />
      <input type="text" name="channel_size_${i}" inputmode="numeric" placeholder="Audience size" value="${h(size)}" aria-label="Channel ${i + 1} audience size" /></div>`;
  }).join("");
  const dial = DIAL[String(partner.country).toUpperCase()], example = FORMATS[String(partner.country).toUpperCase()]?.[3] || "";
  const body = `<style>.acct-row{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px}.acct-row select,.acct-row input{flex:1;min-width:140px;width:auto!important}.acct-fixed td,.acct-fixed th{padding:6px 12px 6px 0;text-align:left}</style>
  <h1>Account</h1>
  <p class="muted">Keep your details current. Every change is recorded and you get a notice, so you can spot one you did not make.</p>
  ${flashMessage ? `<div class="flash ${flashMessage.type === "success" ? "flash-success" : "flash-error"}">${h(flashMessage.message)}</div>` : ""}
  <table class="acct-fixed"><tbody><tr><th scope="row">Email</th><td>${h(partner.email)}</td></tr><tr><th scope="row">Country</th><td>${h(partner.country)}</td></tr><tr><th scope="row">Status</th><td>${h(partner.status)}</td></tr></tbody></table>
  <p class="muted">Email and country decide your payouts and rates, so they cannot be edited here. Contact us to change them.</p>
  <h2>Your details</h2>
  <form method="post" action="/partner-ads/account" autocomplete="on">
    <label for="display_name">Your name</label>${err(errors, "display_name")}<input type="text" id="display_name" name="display_name" maxlength="80" required value="${h(v.display_name)}" />
    <label for="business_name">Business or channel name (optional)</label>${err(errors, "business_name")}<input type="text" id="business_name" name="business_name" maxlength="120" value="${h(v.business_name)}" />
    <label for="phone">Phone number${dial ? ` (without +${h(dial)})` : ""}</label>${err(errors, "phone")}<input type="tel" id="phone" name="phone" inputmode="tel" maxlength="24" required value="${h(v.phone)}" placeholder="${h(example)}" />
    <label for="contact_channel">How should we contact you?</label>${err(errors, "contact_channel")}<select id="contact_channel" name="contact_channel" required><option value="">Choose</option>${CONTACT_CHANNELS.map((c) => `<option value="${c}"${v.contact_channel === c ? " selected" : ""}>${h(CONTACT_LABEL[c])}</option>`).join("")}</select>
    <label for="contact_value">Your contact detail for that channel</label>${err(errors, "contact_value")}<input type="text" id="contact_value" name="contact_value" maxlength="120" value="${h(v.contact_value)}" />
    <label>Channels: where you promote (up to ${MAX_CHANNELS})</label>${err(errors, "channels")}${rows}
    <label for="traffic_sources">Expected traffic sources (optional)</label>${err(errors, "traffic_sources")}<input type="text" id="traffic_sources" name="traffic_sources" maxlength="500" value="${h(v.traffic_sources)}" />
    <button class="btn" type="submit">Save details</button>
  </form>
  <h2>Change password</h2>
  <form method="post" action="/partner-ads/account/password" autocomplete="off">
    <label for="current">Current password</label>${err(pwErrors, "current")}<input type="password" id="current" name="current" maxlength="200" required autocomplete="current-password" />
    <label for="next">New password (at least ${PASSWORD_MIN} characters)</label>${err(pwErrors, "next")}<input type="password" id="next" name="next" minlength="${PASSWORD_MIN}" maxlength="200" required autocomplete="new-password" />
    <label for="confirm">New password again</label>${err(pwErrors, "confirm")}<input type="password" id="confirm" name="confirm" minlength="${PASSWORD_MIN}" maxlength="200" required autocomplete="new-password" />
    <button class="btn" type="submit">Change password</button>
    <p class="muted">Changing your password signs you out on your other devices.</p>
  </form>`;
  return wrap("Account", body);
}
