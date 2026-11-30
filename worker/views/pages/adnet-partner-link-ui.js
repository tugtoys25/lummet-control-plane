// Partner Ads: small shared pieces for showing a tracking link: a clickable address, a Copy button, a QR code, and sortable table
// headings. No imports from the page shells, so any partner page can use them. Everything from data goes through h().
import { nonceToken } from "../../csp.js";
import { qrSvg } from "../../adnet/qr.js";

const h = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const LINK_UI_CSS = `<style>
.lk{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.lk .lk-url{word-break:break-all;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px}
.btn-copy,.btn-small{padding:3px 10px;border:1px solid var(--border);border-radius:999px;background:transparent;color:inherit;font:inherit;font-size:12px;cursor:pointer;text-decoration:none;display:inline-block}
.btn-copy[data-done=true]{border-color:var(--ok,#1f9d55);color:var(--ok,#1f9d55)}
.lk-qr summary{cursor:pointer;font-size:13px;margin-top:4px}.lk-qr .qr-box{display:flex;gap:12px;align-items:center;flex-wrap:wrap;padding:8px 0}.lk-qr svg{width:160px;height:160px;border:1px solid var(--border);border-radius:8px}
.filters{display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;margin:8px 0 12px}.filters label{margin:0 0 2px;font-size:12px}.filters select{width:auto!important}
.pa th a.sort{color:inherit;text-decoration:none;white-space:nowrap}.pa th a.sort[aria-sort]{text-decoration:underline}
.banner{display:flex;gap:14px;flex-wrap:wrap;align-items:flex-start;margin:12px 0;padding:12px;border:1px solid var(--border);border-radius:var(--radius-md,12px)}
.banner img{max-width:100%;height:auto;border:1px solid var(--border);border-radius:6px}.banner .b-info{flex:1;min-width:220px}.banner .b-actions{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0}
</style>`;

/** One script for the whole page: any button with data-copy copies that text. Works without clipboard permission too. */
export const copyScript = () => `<script nonce="${nonceToken()}">(function(){
function done(b){var t=b.textContent;b.setAttribute('data-done','true');b.textContent='Copied';setTimeout(function(){b.removeAttribute('data-done');b.textContent=t;},1600);}
function fallback(text,b){var a=document.createElement('textarea');a.value=text;a.setAttribute('readonly','');a.style.position='fixed';a.style.opacity='0';document.body.appendChild(a);a.select();try{document.execCommand('copy');done(b);}catch(e){}document.body.removeChild(a);}
document.addEventListener('click',function(e){var b=e.target.closest&&e.target.closest('[data-copy]');if(!b)return;e.preventDefault();var text=b.getAttribute('data-copy');
if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(text).then(function(){done(b);},function(){fallback(text,b);});}else fallback(text,b);});
})();</script>`;

/** A tracking link as a clickable address with a Copy button. */
export const linkCell = (url) => `<div class="lk"><a class="lk-url" href="${h(url)}" target="_blank" rel="noopener noreferrer">${h(url)}</a><button type="button" class="btn-copy" data-copy="${h(url)}" aria-label="Copy link">Copy</button></div>`;

/** The QR code for a link, folded away, with a download. Nothing is shown when the address is too long to encode. */
export function qrBlock(url, linkId, label = "QR code") {
  const svg = qrSvg(url, { size: 160, label: `${label} for ${url}` });
  if (!svg) return "";
  return `<details class="lk-qr"><summary>QR code</summary><div class="qr-box">${svg}<a class="btn-small" href="/partner-ads/links/${h(linkId)}/qr.svg" download>Download QR (SVG)</a></div></details>`;
}

/** A column heading that sorts: the same page, with sort and dir swapped; the current column shows its direction. */
export function sortHead(label, key, state, params = {}) {
  const on = state.sort === key, next = on && state.dir === "asc" ? "desc" : "asc";
  const q = new URLSearchParams({ ...params, sort: key, dir: next });
  return `<th><a class="sort" href="?${h(q.toString())}"${on ? ` aria-sort="${state.dir === "asc" ? "ascending" : "descending"}"` : ""}>${h(label)}${on ? (state.dir === "asc" ? " ▲" : " ▼") : ""}</a></th>`;
}

/** Sorts a copy of the rows by the getter for `sort` (text or number), ties kept in the original order. */
export function sortRows(rows, state, getters, fallback) {
  const get = getters[state.sort] || getters[fallback];
  const dir = state.dir === "asc" ? 1 : -1;
  return rows.map((r, i) => [r, i]).sort(([a, i], [b, j]) => { const x = get(a), y = get(b); const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y)); return c ? c * dir : i - j; }).map(([r]) => r);
}
export const readSort = (params, allowed, defaults) => ({ sort: allowed.includes(params.get("sort")) ? params.get("sort") : defaults.sort, dir: params.get("dir") === "asc" ? "asc" : params.get("dir") === "desc" ? "desc" : defaults.dir });
