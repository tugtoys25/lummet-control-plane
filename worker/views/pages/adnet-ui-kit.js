// Partner Ads: small shared pieces for a consistent, modern look: cards, status chips, empty states, filterable and sortable tables,
// typed form controls, and the stacked earnings bar. Server-rendered; the one script (tables) is optional: without it every table is
// still complete and readable. Everything that comes from data goes through h().
import { nonceToken } from "../../csp.js";
import { COUNTRIES, CURRENCIES } from "../../adnet/payout-fields.js";

export const h = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const KIT_CSS = `<style>
[hidden]{display:none!important}
.pa .pcard{border:1px solid var(--border);border-radius:var(--radius-md,12px);background:var(--surface,transparent);padding:16px 18px;margin:14px 0}
.pa .pcard>h2:first-child,.pa .pcard>h3:first-child{margin-top:0}
.pa .pcard.is-warn{border-color:#d99a1c;background:rgba(217,154,28,.07)}.pa .pcard.is-ok{border-color:var(--ok,#1f9d55)}
.pa .pcard-head{display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap}.pa .pcard-head h2,.pa .pcard-head h3{margin:0}
.pa .chip{display:inline-block;padding:2px 10px;border-radius:999px;font-size:12px;font-weight:700;border:1px solid var(--border);color:var(--text-dim,var(--ink-dim));background:transparent;white-space:nowrap}
.pa .chip.ok{color:var(--ok,#1f9d55);border-color:var(--ok,#1f9d55)}.pa .chip.warn{color:#9a6a05;border-color:#d99a1c}.pa .chip.bad{color:var(--danger,#d64545);border-color:var(--danger,#d64545)}.pa .chip.info{color:var(--accent,#3b6ef6);border-color:var(--accent,#3b6ef6)}
.pa .state{padding:26px 20px;border:1px dashed var(--border);border-radius:var(--radius-md,12px);text-align:center}.pa .state strong{display:block;font-size:16px;margin-bottom:4px}.pa .state p{margin:4px auto 10px;max-width:46ch;color:var(--text-dim,var(--ink-dim))}
.pa .tbar{display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap;margin:8px 0}.pa .tbar input[type=search]{width:min(280px,100%)!important;margin:0}.pa .tbar .tcount{font-size:12px;color:var(--text-dim,var(--ink-dim))}
.pa table.dt th[data-sort]{cursor:pointer;user-select:none;white-space:nowrap}.pa table.dt th[data-sort]::after{content:"\\2195";margin-left:6px;opacity:.35;font-size:11px}
.pa table.dt th[aria-sort=ascending]::after{content:"\\25B2";opacity:.9}.pa table.dt th[aria-sort=descending]::after{content:"\\25BC";opacity:.9}
.pa table.dt td.num,.pa table.dt th.num{text-align:right;font-variant-numeric:tabular-nums}.pa .tscroll{overflow-x:auto}
.pa .ebar{display:flex;height:14px;border-radius:999px;overflow:hidden;background:var(--bg-tint,rgba(128,128,128,.15));margin:10px 0 8px}.pa .ebar span{display:block;min-width:0}
.pa .e-paid{background:var(--ok,#1f9d55)}.pa .e-avail{background:var(--accent,#3b6ef6)}.pa .e-flight{background:#7a5af8}.pa .e-pend{background:#d99a1c}
.pa .elegend{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px 16px;font-size:13px}.pa .elegend div{display:flex;flex-direction:column}.pa .elegend i{display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:6px}
.pa .elegend b{font-size:16px;font-variant-numeric:tabular-nums}.pa .elegend span{color:var(--text-dim,var(--ink-dim))}
.pa .mcards{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:12px;margin:10px 0}
.pa .mcard{display:flex;flex-direction:column;gap:4px;padding:14px 16px;border:1px solid var(--border);border-radius:var(--radius-md,12px);text-decoration:none;color:inherit;background:var(--surface,transparent)}
.pa .mcard:hover,.pa .mcard:focus-visible{border-color:var(--accent,#3b6ef6)}.pa .mcard strong{font-size:15px}.pa .mcard small{color:var(--text-dim,var(--ink-dim))}.pa .mcard .mgo{margin-top:auto;padding-top:6px;font-size:13px;font-weight:700;color:var(--accent,#3b6ef6)}
.pa .kindhead{margin:18px 0 2px;font-size:14px;font-weight:700}
.pa .pf{display:grid;gap:14px}.pa .pf fieldset{border:1px solid var(--border);border-radius:var(--radius-md,12px);padding:12px 16px 14px;margin:0}.pa .pf legend{font-weight:700;font-size:14px;padding:0 6px}
.pa .pf .row{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:10px 16px}.pa .pf .fld{display:flex;flex-direction:column;gap:3px;min-width:0}.pa .pf .fld.wide{grid-column:1/-1}
.pa .pf label{margin:0;font-weight:600;font-size:14px}.pa .pf .opt{font-weight:400;color:var(--text-dim,var(--ink-dim))}.pa .pf input,.pa .pf select,.pa .pf textarea{width:100%;box-sizing:border-box;margin:0}
.pa .pf .pf-help{font-size:12px;color:var(--text-dim,var(--ink-dim))}.pa .pf .pf-err{font-size:13px;color:var(--danger,#d64545);font-weight:600}.pa .pf .bad{border-color:var(--danger,#d64545)!important}
.pa .pf .confirm{border:1px solid var(--accent,#3b6ef6);background:var(--accent-soft,rgba(59,110,246,.07))}
.pa .steps{display:flex;gap:6px 18px;flex-wrap:wrap;font-size:13px;color:var(--text-dim,var(--ink-dim));margin:6px 0 2px}.pa .steps b{color:inherit}
.pa .checks{list-style:none;margin:8px 0;padding:0;display:grid;gap:6px}.pa .checks li{display:flex;gap:8px;align-items:flex-start}.pa .checks li::before{content:"\\2022";color:#d99a1c;font-weight:900}
.pa .pdetail{display:flex;gap:12px;justify-content:space-between;align-items:flex-start;flex-wrap:wrap}.pa .pdetail .hint{font-family:var(--font-mono,monospace);letter-spacing:.04em}.pa .pdetail small{color:var(--text-dim,var(--ink-dim));display:block}
.pa details.inline>summary{cursor:pointer;font-size:13px;color:var(--accent,#3b6ef6)}.pa details.inline form{display:grid;gap:6px;margin-top:8px;max-width:280px}
.pa .qr-setup{display:flex;gap:18px;flex-wrap:wrap;align-items:center}.pa .qr-setup .qr-img{background:#fff;padding:8px;border-radius:10px;line-height:0}
</style>`;

export const chip = (text, tone = "") => `<span class="chip${tone ? ` ${tone}` : ""}">${h(text)}</span>`;
export const emptyState = ({ title, body = "", action = "" }) => `<div class="state"><strong>${h(title)}</strong>${body ? `<p>${h(body)}</p>` : ""}${action}</div>`;
export const card = (inner, tone = "") => `<section class="pcard${tone ? ` is-${tone}` : ""}">${inner}</section>`;

/**
 * A table with a filter box and clickable, sortable headings. `heads`: [{ label, sort: "text"|"num"|false, num: true }].
 * `rows`: arrays of cells; a cell is a string of HTML or { html, v } where v is the value to sort by. Without the script (or without
 * JavaScript) the table is simply complete: the filter box stays hidden and headings are plain.
 */
let tableSeq = 0;
export function dataTable({ heads, rows, empty, filterLabel = "Filter", filter = true }) {
  if (!rows.length) return empty || "";
  const id = `dt${++tableSeq}`;
  const cell = (c, i) => { const o = typeof c === "object" && c !== null ? c : { html: c }; return `<td${heads[i]?.num ? ' class="num"' : ""}${o.v !== undefined ? ` data-v="${h(o.v)}"` : ""}>${o.html ?? ""}</td>`; };
  return `<div class="tbar">${filter && rows.length > 4 ? `<input type="search" hidden data-dt-filter="${id}" placeholder="${h(filterLabel)}" aria-label="${h(filterLabel)}" autocomplete="off" />` : "<span></span>"}<span class="tcount" data-dt-count="${id}"></span></div>
  <div class="tscroll"><table class="dt" data-dt="${id}"><thead><tr>${heads.map((x) => `<th${x.sort ? ` data-sort="${x.sort}"` : ""}${x.num ? ' class="num"' : ""}>${h(x.label)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map(cell).join("")}</tr>`).join("")}</tbody></table></div>
  <div hidden data-dt-empty="${id}">${emptyState({ title: "Nothing matches", body: "Try a different word, or clear the filter." })}</div>`;
}
/** One small script for every dataTable on the page. Put it once, near the end of the page body. */
export const tableScript = () => `<script nonce="${nonceToken()}">(function(){document.querySelectorAll('table[data-dt]').forEach(function(t){var id=t.getAttribute('data-dt'),inp=document.querySelector('[data-dt-filter="'+id+'"]'),cnt=document.querySelector('[data-dt-count="'+id+'"]'),emp=document.querySelector('[data-dt-empty="'+id+'"]'),body=t.tBodies[0],rows=[].slice.call(body.rows);function upd(){var q=inp?inp.value.trim().toLowerCase():'',n=0;rows.forEach(function(r){var m=!q||r.textContent.toLowerCase().indexOf(q)>-1;r.hidden=!m;if(m)n++});if(cnt)cnt.textContent=(q?n+' of ':'')+rows.length+(rows.length===1?' row':' rows');if(emp)emp.hidden=n>0}
if(inp){inp.hidden=false;inp.addEventListener('input',upd)}
t.querySelectorAll('th[data-sort]').forEach(function(th){th.tabIndex=0;th.setAttribute('role','button');function go(){var dir=th.getAttribute('aria-sort')==='ascending'?'descending':'ascending';t.querySelectorAll('th').forEach(function(x){x.removeAttribute('aria-sort')});th.setAttribute('aria-sort',dir);var i=th.cellIndex,num=th.getAttribute('data-sort')==='num',s=dir==='descending'?-1:1;rows.sort(function(a,b){var x=a.cells[i].getAttribute('data-v')||a.cells[i].textContent.trim(),y=b.cells[i].getAttribute('data-v')||b.cells[i].textContent.trim();if(num){return s*((parseFloat(x)||0)-(parseFloat(y)||0))}return s*x.localeCompare(y)});rows.forEach(function(r){body.appendChild(r)})}th.addEventListener('click',go);th.addEventListener('keydown',function(e){if(e.key==='Enter'||e.key===' '){e.preventDefault();go()}})});upd()})})();</script>`;

// ---------- typed form controls (partner payment details, and the staff preview of the same form)
const COUNTRY_OPTIONS = Object.entries(COUNTRIES).sort((a, b) => a[1].localeCompare(b[1]));
const AUTOCAPS = new Set(["iban", "swift", "ifsc"]);
const TIDIED = new Set(["iban", "swift", "aba", "sort_code", "ifsc", "account_number", "crypto_address", "phone"]);
export function fieldControl(f, { value = "", error = "", prefix = "f_", message = (c) => c, disabled = false } = {}) {
  const id = `${prefix}${f.key}`, name = id, type = f.type || "text";
  const common = `id="${h(id)}" name="${h(name)}"${f.required ? " required" : ""}${disabled ? " disabled" : ""}${error ? ' class="bad" aria-invalid="true"' : ""} aria-describedby="${h(id)}_d"`;
  let control;
  if (type === "select") control = `<select ${common}><option value="">Choose…</option>${f.options.map((o) => `<option value="${h(o.value)}"${o.value === value ? " selected" : ""}>${h(o.label)}</option>`).join("")}</select>`;
  else if (type === "country") control = `<select ${common}><option value="">Choose a country…</option>${COUNTRY_OPTIONS.map(([c, n]) => `<option value="${c}"${c === value ? " selected" : ""}>${h(n)}</option>`).join("")}</select>`;
  else if (type === "currency") control = `<select ${common}><option value="">Choose…</option>${CURRENCIES.map((c) => `<option${c === value ? " selected" : ""}>${c}</option>`).join("")}</select>`;
  else if (type === "textarea") control = `<textarea ${common} rows="3" maxlength="${h(f.max)}">${h(value)}</textarea>`;
  else {
    const kind = type === "email" ? 'type="email" inputmode="email"' : type === "phone" ? 'type="tel" inputmode="tel"' : ["aba", "sort_code"].includes(type) ? 'type="text" inputmode="numeric"' : 'type="text"';
    control = `<input ${common} ${kind} maxlength="${h(TIDIED.has(type) ? Math.max(f.max + 16, 40) : f.max)}" value="${h(value)}"${f.placeholder ? ` placeholder="${h(f.placeholder)}"` : ""} autocomplete="off" spellcheck="false"${AUTOCAPS.has(type) ? ' autocapitalize="characters"' : ""} />`;
  }
  return `<div class="fld${type === "textarea" || type === "crypto_address" ? " wide" : ""}"><label for="${h(id)}">${h(f.label)}${f.required ? "" : ' <span class="opt">(optional)</span>'}</label>${control}<div class="pf-help" id="${h(id)}_d">${h(f.help || "")}</div>${error ? `<div class="pf-err" role="alert">${h(message(error))}</div>` : ""}</div>`;
}
/** The fields of a method, in sections by `group` (in the order the groups first appear). */
export function fieldGroups(fields, { values = {}, errors = {}, prefix = "f_", message, disabled = false } = {}) {
  const groups = []; const index = new Map();
  for (const f of fields) { const g = f.group || ""; if (!index.has(g)) { index.set(g, groups.length); groups.push({ title: g, items: [] }); } groups[index.get(g)].items.push(f); }
  return groups.map((g) => `<fieldset>${g.title ? `<legend>${h(g.title)}</legend>` : ""}<div class="row">${g.items.map((f) => fieldControl(f, { value: values[`${prefix}${f.key}`] ?? values[f.key] ?? "", error: errors[f.key], prefix, message, disabled })).join("")}</div></fieldset>`).join("");
}

/** Pending, available, requested and paid money as one bar with a legend. Amounts are micro-dollars; `fmtMoney` formats them. */
export function earningsBar(b, fmtMoney) {
  const parts = [["e-paid", "Paid", b.paid, "Sent to you"], ["e-flight", "Requested", b.in_payout, "In a payout"], ["e-avail", "Available", b.available, "Ready to request"], ["e-pend", "Pending", b.pending, "Held for review"]];
  const total = parts.reduce((s, p) => s + Math.max(0, Number(p[2]) || 0), 0);
  const bar = total > 0 ? parts.map(([c, l, v]) => (v > 0 ? `<span class="${c}" style="width:${((v / total) * 100).toFixed(2)}%" title="${h(l)}: ${h(fmtMoney(v))}"></span>` : "")).join("") : "";
  return `<div role="img" aria-label="Earnings by status: ${h(parts.map(([, l, v]) => `${l} ${fmtMoney(v)}`).join(", "))}"><div class="ebar">${bar}</div></div>
  <div class="elegend">${parts.map(([c, l, v, d]) => `<div><span><i class="${c}"></i>${h(l)}</span><b>${h(fmtMoney(v))}</b><span>${h(d)}</span></div>`).join("")}</div>`;
}
