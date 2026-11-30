// The phone, preferred-contact and terms parts of the partner application. Works without scripts; the script only helps
// (dialling code and example follow the country, the contact box follows the chosen channel).
import { nonceToken } from "../../csp.js";
import { PRIVACY_URL } from "../../adnet/legal-links.js";
import { DIAL, FORMATS, CONTACT_CHANNELS, CONTACT_LABEL } from "../../adnet/contact.js";

const h = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const HINTS = {
  telegram: { label: "Telegram username or number", placeholder: "@yourname", type: "text" },
  whatsapp: { label: "WhatsApp number, with country code", placeholder: "", type: "tel" },
  call: { label: "Number to call, with country code", placeholder: "", type: "tel" },
  email: { label: "Email address to contact you", placeholder: "you@example.com", type: "email" }
};

export const CONTACT_CSS = `.auth-card .row{margin-bottom:14px}.auth-card .row>select{flex-basis:100%;min-height:46px}.auth-card .pa-check{display:flex;gap:10px;align-items:flex-start;margin:14px 0 0;font-size:var(--fs-sm);font-weight:400;line-height:1.45;color:var(--ink)}.auth-card .pa-check input{flex:none;width:20px;height:20px;margin:1px 0 0;accent-color:var(--accent)}.auth-card .pa-check>span{flex:1;min-width:0}.auth-card .auth-btn{display:block}.auth-card input[type=tel]{width:100%;min-height:46px;padding:11px 14px;font:inherit;color:var(--ink);background:var(--bg);border:1px solid var(--border-strong);border-radius:var(--radius-sm)}.auth-card input[type=tel]:focus-visible{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}.auth-card .pa-phone{display:flex;align-items:stretch}.auth-card .pa-dial{display:flex;align-items:center;justify-content:center;min-width:72px;padding:0 12px;font-weight:700;font-variant-numeric:tabular-nums;background:var(--bg-tint);border:1px solid var(--border-strong);border-right:0;border-radius:var(--radius-sm) 0 0 var(--radius-sm)}.auth-card .pa-phone input{flex:1;min-width:0;border-radius:0 var(--radius-sm) var(--radius-sm) 0}.auth-card .pa-hint{margin:6px 0 0;font-size:var(--fs-xs)}.auth-card fieldset{margin:14px 0 0;padding:0;border:0;min-width:0}.auth-card legend{padding:0;margin-bottom:6px;font-size:var(--fs-xs);font-weight:700;color:var(--ink-dim)}.auth-card .pa-channels{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.auth-card .pa-channels label{display:flex;align-items:center;gap:10px;min-height:46px;margin:0;padding:8px 12px;font-size:var(--fs-sm);color:var(--ink);border:1px solid var(--border-strong);border-radius:var(--radius-sm);cursor:pointer}.auth-card .pa-channels label:has(input:checked){border-color:var(--accent);background:var(--accent-soft)}.auth-card .pa-channels input{accent-color:var(--accent);margin:0}`;

const dialText = (country) => (DIAL[country] ? `+${DIAL[country]}` : "+");

export function phoneField(values, error) {
  const country = String(values.country || "").toUpperCase();
  const example = FORMATS[country]?.[3] || "Phone number";
  return `<label for="phone">Phone number</label>${error}<div class="pa-phone"><span class="pa-dial" id="pa-dial" aria-live="polite">${h(dialText(country))}</span>
    <input type="tel" id="phone" name="phone" inputmode="tel" autocomplete="tel-national" maxlength="24" required value="${h(values.phone)}" placeholder="${h(example)}" aria-describedby="pa-phone-hint" /></div>
    <p class="pa-hint" id="pa-phone-hint">The country code follows the country you choose. Type your number without it.</p>`;
}

export function contactField(values, errors) {
  const chosen = CONTACT_CHANNELS.includes(values.contact_channel) ? values.contact_channel : "";
  const hint = HINTS[chosen] || { label: "Your contact detail for that channel", placeholder: "", type: "text" };
  return `<fieldset><legend>How should we contact you?</legend>${errors.channel}<div class="pa-channels">${CONTACT_CHANNELS.map((c) =>
    `<label><input type="radio" name="contact_channel" value="${c}" required${c === chosen ? " checked" : ""} /> ${CONTACT_LABEL[c]}</label>`).join("")}</div></fieldset>
    <label for="contact_value" id="pa-contact-label">${h(hint.label)}</label>${errors.value}<input type="${hint.type}" id="contact_value" name="contact_value" maxlength="254" required value="${h(values.contact_value)}" placeholder="${h(hint.placeholder)}" />`;
}

export const termsField = (values, error, privacyUrl) => `${error}<label class="pa-check"><input type="checkbox" name="terms" value="on" required${values.terms ? " checked" : ""} /> <span>I have read and accept the <a href="/partner-ads/partner-terms" target="_blank" rel="noopener">Partner Ads terms</a> and the <a href="${h(privacyUrl || PRIVACY_URL)}" target="_blank" rel="noopener">privacy notice</a>.</span></label>`;

export function contactScript() {
  const data = JSON.stringify({ dial: DIAL, formats: FORMATS, hints: HINTS });
  return `<script nonce="${nonceToken()}">(function(){
var D=${data},d=document,country=d.querySelector('select[name="country"]'),phone=d.getElementById('phone'),dial=d.getElementById('pa-dial'),box=d.getElementById('contact_value'),label=d.getElementById('pa-contact-label');
if(!country||!phone||!box)return;
var auto='';
function code(){return D.dial[country.value]?'+'+D.dial[country.value]:'+'}
function group(){var f=D.formats[country.value],raw=phone.value.trim();if(!raw||raw.charAt(0)==='+')return;var n=raw.replace(/\\D/g,'');if(!f)return;if(n.length>f[1]-1&&n.charAt(0)==='0'&&f[3].charAt(0)!=='0')n=n.slice(1);if(n.length<f[0]||n.length>f[1])return;var out=[],i=0;f[2].forEach(function(g){if(i<n.length){out.push(n.slice(i,i+g));i+=g}});if(i<n.length)out.push(n.slice(i));phone.value=out.join(' ')}
function full(){var n=phone.value.trim();if(!n)return'';if(n.charAt(0)==='+')return n;var f=D.formats[country.value];if(n.charAt(0)==='0'&&!(f&&f[3].charAt(0)==='0'))n=n.slice(1);return code()+' '+n}
function channel(){var c=d.querySelector('input[name="contact_channel"]:checked');return c?c.value:''}
function suggest(){var c=channel(),v='';if(c==='whatsapp'||c==='call')v=full();else if(c==='email'){var e=d.getElementById('email');v=e?e.value.trim():''}if(box.value===''||box.value===auto){box.value=v;auto=v}}
function apply(){var c=channel(),h=D.hints[c];if(!h)return;label.textContent=h.label;box.type=h.type;box.placeholder=h.placeholder||(code()+' ...')}
country.addEventListener('change',function(){dial.textContent=code();var f=D.formats[country.value];phone.placeholder=f?f[3]:'Phone number';group();apply();suggest()});
phone.addEventListener('blur',function(){group();suggest()});
Array.prototype.forEach.call(d.querySelectorAll('input[name="contact_channel"]'),function(r){r.addEventListener('change',function(){apply();suggest()})});
dial.textContent=code();apply();
})();</script>`;
}
