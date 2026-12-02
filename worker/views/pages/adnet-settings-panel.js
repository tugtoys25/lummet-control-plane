// Partner Ads: one settings panel for the Overview, Rules and Finance pages.
// Each setting is a card that says what it is, what it is set to NOW (a badge), and which kind of answer it takes:
// flags and choices are a drop-down (the current option is selected), whole numbers are a number box with its range,
// the address is a URL box, lists are a text box. Cards stack on a phone; the control grows to the full width.
// Server-rendered, no scripts. The server still validates every value (adnet/config.js normalizeSettingValue).
import { escapeHtml as h } from "../layout.js";
import { ADNET_SETTINGS, settingsInGroup } from "../../adnet/config.js";
import { formatMoney } from "../../adnet/money.js";

const FIELD = "flex:1 1 200px;min-width:0;min-height:44px;padding:8px 10px;font-size:16px;border-radius:8px;box-sizing:border-box";
const dimText = (t) => `<span style="color:var(--text-dim);font-size:13px">${h(t)}</span>`;
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** What the setting is now, as a short readable word. */
export function currentLabel(def, value) {
  const v = String(value ?? "");
  if (def.type === "flag") return v === "on" ? "ON" : "OFF";
  if (def.type === "money") return formatMoney(Number(v) || 0);
  if (def.type === "text") return v === "" ? "empty (hidden)" : v.length > 40 ? `${v.slice(0, 40)}…` : v;
  if (v === "") return def.type === "url" || def.type === "webhook" ? "not set" : "empty";
  if (def.type === "webhook") { try { return `set (${new URL(v).hostname})`; } catch (_) { return "set"; } } // the address itself is a secret
  return v;
}

/** The kind of answer, in words, so nobody has to guess what to type. */
export function kindHint(def) {
  switch (def.type) {
    case "flag": return `Choose On or Off. Default: ${def.default}.`;
    case "choice": return `Choose one: ${def.allowed.join(" or ")}. Default: ${def.default}.`;
    case "int": return `A whole number from ${def.min} to ${def.max}. Default: ${def.default}.`;
    case "money": return `An amount in dollars, for example 5 or 7.25. Default: ${formatMoney(Number(def.default))}.`;
    case "text": return `Plain text, up to ${def.max} characters.${def.required ? "" : " Leave empty to hide it."} Saving an empty box ${def.required ? "is not allowed" : "hides it"}.`;
    case "url": return "The public https address, with no trailing slash and no path. Leave empty for not set.";
    case "webhook": return "A public https address. Leave empty to turn this channel off. Anyone with the address can post to it, so keep it private.";
    case "list": return def.allowed ? `Comma-separated, from: ${def.allowed.join(", ")}. Default: ${def.default}.` : def.items === "email" ? "Comma-separated email addresses. Empty means nobody." : "Comma-separated hostnames. Empty means none.";
    default: return "";
  }
}

/** The input itself, filled with the current value. `id` ties it to its label. */
export function controlHtml(key, def, value, id) {
  const v = String(value ?? "");
  const common = `id="${id}" name="value" style="${FIELD}"`;
  if (def.type === "flag" || def.type === "choice") {
    const options = def.type === "flag" ? ["on", "off"] : def.allowed;
    return `<select ${common}>${options.map((o) => `<option value="${h(o)}"${o === v ? " selected" : ""}>${h(cap(o))}</option>`).join("")}</select>`;
  }
  if (def.type === "int") return `<input ${common} type="number" inputmode="numeric" min="${def.min}" max="${def.max}" step="1" required value="${h(v)}" />`;
  if (def.type === "money") return `<input ${common} type="text" inputmode="decimal" autocomplete="off" required value="${h(formatMoney(Number(v) || 0).replace(/[$,]/g, ""))}" />`;
  if (def.type === "text") return `<textarea ${common} rows="${def.max > 100 ? 4 : 1}" maxlength="${def.max}" ${def.required ? "required" : ""}>${h(v)}</textarea>`;
  if (def.type === "webhook") return `<input ${common} type="url" inputmode="url" autocapitalize="off" autocomplete="off" spellcheck="false" placeholder="https://hooks.slack.com/services/…" value="${h(v)}" />`;
  if (def.type === "url") return `<input ${common} type="url" inputmode="url" autocapitalize="off" autocomplete="off" spellcheck="false" placeholder="https://ads.example.com" value="${h(v)}" />`;
  return `<input ${common} type="text" autocapitalize="off" autocomplete="off" spellcheck="false" placeholder="${h(def.allowed ? def.allowed.join(",") : "example.com,other.net")}" value="${h(v)}" />`;
}

function card(key, def, value, canEdit) {
  const id = `set-${key}`;
  const head = `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap"><code>${h(key)}</code><span class="role-badge" title="Current value">${h(currentLabel(def, value))}</span></div>`;
  const body = canEdit
    ? `<form method="post" action="/platform/ads/settings" style="display:grid;gap:6px"><input type="hidden" name="key" value="${h(key)}" /><label for="${id}" style="font-size:13px;color:var(--text-dim)">Change to</label>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:stretch">${controlHtml(key, def, value, id)}<button class="btn" type="submit" style="min-height:44px">Save</button></div>${dimText(kindHint(def))}</form>`
    : `<div>Current value: <strong>${h(currentLabel(def, value))}</strong></div>`;
  return `<div class="card" style="padding:14px;display:grid;gap:8px;max-width:760px">${head}<div style="font-size:14px">${h(def.help)}</div>${body}</div>`;
}

/** Every setting in `group` as a stack of cards. `settings` is { key: value } with defaults already merged in. */
export function settingsPanel(group, settings, canEdit) {
  return `<div style="display:grid;gap:12px">${settingsInGroup(group).map((k) => card(k, ADNET_SETTINGS[k], settings[k], canEdit)).join("")}</div>`;
}
