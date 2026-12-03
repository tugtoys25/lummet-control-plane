// Staff console: Platform host bindings (migration 0116). Server-rendered table plus a small script.
// Everything that comes from data is escaped with h() on the server or inserted with textContent in the browser.
import { renderShell, escapeHtml as h } from "../layout.js";
import { nonceToken, onClick, onSubmit, onInput, onChange } from "../../csp.js";
import { hasPermission } from "../../rbac.js";

const STATUS_HELP = {
  active: "Live: the host answers and routes to the site.",
  pending: "Route is in place but the host does not answer yet. DNS and the certificate can take minutes. Run Verify.",
  failed: "A step failed. See the error, fix it, then run Verify.",
  removed: "Removed."
};
const badge = (s) => `<span class="role-badge" title="${h(STATUS_HELP[s] || "")}">${h(s)}</span>`;
const dim = (t) => `<div style="color:var(--text-dim);font-size:12px">${h(t)}</div>`;

function actionsCell(b) {
  const btn = (label, fn, args) => `<button class="btn"${onClick(fn, args)}>${label}</button>`;
  const out = [];
  if (b.status === "pending" || b.status === "failed") out.push(btn("Verify", "hbVerify", [b.id]));
  if (b.status !== "removed") out.push(btn("Remove", "hbRemove", [b.id, b.hostname]));
  return `<div style="display:flex;gap:4px;flex-wrap:wrap">${out.join("")}</div>`;
}

// Re-check and History for everyone who can read; Transfer and the primary-address change for managers. Added next to actionsCell, which is unchanged.
function moreActionsCell(b, canManage) {
  if (b.status === "removed") return `<div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:4px"><button class="btn"${onClick("hbHistory", [b.id])}>History</button></div>`;
  const btn = (label, fn, args) => `<button class="btn"${onClick(fn, args)}>${label}</button>`;
  const out = [btn("Re-check", "hbCheck", [b.id]), btn("History", "hbHistory", [b.id]), btn("Platform address", "hbAddress", [b.site_id])];
  if (canManage) {
    out.push(btn("Transfer", "hbTransfer", [b.id, b.hostname]));
    const isPrimary = b.site_primary_domain === b.hostname;
    if (isPrimary && b.made_primary) out.push(btn("Revert primary", "hbPrimary", [b.id, b.hostname, false]));
    else if (!isPrimary && b.status === "active") out.push(btn("Make primary", "hbPrimary", [b.id, b.hostname, true]));
  }
  return `<div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:4px">${out.join("")}</div>`;
}

// ---- Page design (additive): stat tiles, searchable site picker, cards. Colours come from the shell's theme variables only.
const PAGE_STYLE = `
.hbx{max-width:1100px}
.hbx-hero{display:flex;gap:14px;align-items:flex-start;margin:0 0 18px}
.hbx-hero-ic{flex:none;width:44px;height:44px;border-radius:12px;background:var(--accent-soft);color:var(--accent);display:flex;align-items:center;justify-content:center}
.hbx-hero h1{margin:0 0 4px}
.hbx-hero p{margin:0;color:var(--text-dim);max-width:760px}
.hbx-pills{display:flex;gap:6px;flex-wrap:wrap;margin-top:10px}
.hbx-pill{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;padding:3px 9px;border-radius:999px;border:1px solid var(--panel-border);background:var(--panel-2);color:var(--text)}
.hbx-stats{margin:0 0 16px}
.hbx-stats .stat.warn::before{background:var(--warn)}
.hbx-stats .stat.ok::before{background:var(--ok)}
.hbx-toolbar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:0 0 10px}
.hbx-toolbar .grow{flex:1}
.hbx-card{background:var(--panel);border:1px solid var(--panel-border);border-radius:var(--radius);padding:18px;margin:0 0 18px;box-shadow:var(--shadow)}
.hbx-card h2{margin:0 0 4px;font-size:17px}
.hbx-card>p.sub{margin:0 0 14px;color:var(--text-dim);max-width:720px}
.hbx-scroll{overflow-x:auto;border:1px solid var(--panel-border);border-radius:var(--radius);background:var(--panel);margin:0 0 18px}
.hbx-scroll table{margin:0;min-width:640px}
.hbx-empty{display:flex;flex-direction:column;align-items:center;text-align:center;gap:6px;padding:34px 16px;border:1px dashed var(--panel-border);border-radius:var(--radius);background:var(--panel);margin:0 0 18px;color:var(--text-dim)}
.hbx-empty strong{color:var(--text);font-size:16px}
.hbx-empty p{margin:0;max-width:420px}
.hbx-empty svg{color:var(--accent);opacity:.9}
.hbx-step{display:flex;gap:12px;margin:0 0 16px}
.hbx-num{flex:none;width:26px;height:26px;border-radius:50%;background:var(--accent);color:var(--accent-ink);font-size:13px;font-weight:700;display:flex;align-items:center;justify-content:center;margin-top:1px}
.hbx-step-body{flex:1;min-width:0}
.hbx-step-body>label,.hbx-label{display:block;font-weight:600;margin:0 0 2px}
.hbx-hint{color:var(--text-dim);font-size:13px;margin:0 0 8px}
.hbx-search{width:100%;margin:0 0 8px}
.hbx-sites{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:8px;max-height:272px;overflow:auto;padding:2px}
.hbx-site{display:flex;gap:10px;align-items:center;text-align:left;width:100%;padding:10px 12px;border-radius:var(--radius-sm);border:1px solid var(--panel-border);background:var(--panel-2);color:var(--text);cursor:pointer;font:inherit}
.hbx-site:hover{border-color:var(--accent)}
.hbx-site.is-selected{border-color:var(--accent);background:var(--accent-soft);box-shadow:inset 0 0 0 1px var(--accent)}
.hbx-av{flex:none;width:34px;height:34px;border-radius:9px;background:var(--accent-soft);color:var(--accent);font-weight:700;display:flex;align-items:center;justify-content:center}
.hbx-site-t{min-width:0;display:flex;flex-direction:column}
.hbx-site-t strong,.hbx-site-t small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hbx-site-t small{color:var(--text-dim);font-size:12px}
.hbx-picked{display:none;margin:8px 0 0;padding:7px 10px;border-radius:var(--radius-sm);background:var(--accent-soft);border:1px solid var(--accent)}
.hbx-row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
.hbx-row>input,.hbx-row>select{flex:1;min-width:200px}
.hbx-actions{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:6px}
.hbx-none{display:none;color:var(--text-dim);padding:8px 2px}
.hbx-adv{margin-top:8px}
.hbx-adv summary{cursor:pointer;color:var(--text-dim);font-size:13px}
@media (max-width:640px){.hbx-sites{grid-template-columns:1fr}.hbx-hero-ic{display:none}}
`;
const GLOBE = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.6 2.7 3.9 5.7 3.9 9s-1.3 6.3-3.9 9c-2.6-2.7-3.9-5.7-3.9-9S9.4 5.7 12 3z"/></svg>`;

function statTiles(bindings) {
  const live = bindings.filter((b) => b.status === "active").length;
  const attention = bindings.filter((b) => b.status === "pending" || b.status === "failed").length;
  const primary = bindings.filter((b) => b.status !== "removed" && b.made_primary).length;
  const tile = (num, label, cls = "") => `<div class="stat ${cls}"><div class="num">${num}</div><div class="label">${h(label)}</div></div>`;
  return `<div class="grid hbx-stats">${tile(live, "Live", "ok")}${tile(attention, "Needs attention", attention ? "warn" : "")}${tile(primary, "Serving as primary")}${tile(bindings.length, "Shown on this page")}</div>`;
}

// A searchable list of sites that fills the site id field; the field itself stays, so an id can still be typed or pasted.
function sitePicker(sites) {
  if (!sites.length) return `<p class="hbx-hint">There are no active, provisioned sites to pick from yet. A site id can still be typed below.</p>`;
  const items = sites.map((x) => {
    const sub = `${x.slug || ""}${x.organization_name ? ` \u00b7 ${x.organization_name}` : ""}`;
    const q = `${x.name} ${x.slug || ""} ${x.organization_name || ""} ${x.id}`.toLowerCase();
    return `<button type="button" class="hbx-site" data-id="${h(x.id)}" data-q="${h(q)}"${onClick("hbPickSite", [x.id, x.name])}><span class="hbx-av">${h(String(x.name || "?").trim().charAt(0).toUpperCase() || "?")}</span><span class="hbx-site-t"><strong>${h(x.name)}</strong><small>${h(sub)}</small></span></button>`;
  }).join("");
  return `<input class="hbx-search" type="search" placeholder="Search ${sites.length} site${sites.length === 1 ? "" : "s"} by name, slug or organization" autocomplete="off"${onInput("hbPickFilter", ["$el"])} />
      <div class="hbx-sites">${items}</div>
      <div class="hbx-none" id="hb-pick-empty">No site matches that search.</div>
      <div class="hbx-picked" id="hb-picked"></div>`;
}

// Shortcut to the other Platform page, shown only to staff who may open it.
async function relatedLinks(env, admin) {
  const ok = await hasPermission(env, admin, "platform", "customer_sites", "read").catch(() => false);
  return ok ? `<p class="hbx-hint" style="margin:0 0 12px">Related: <a href="/platform/customer-sites">Customer sites</a> - create a site for a customer or move a site to another customer.</p>` : "";
}

export async function renderPlatformHostBindingsPage(env, admin, { canManage, bindings, hasNext = false, page = 1, includeRemoved = false, sites = [] }) {
  const rows = bindings.map((b) => `<tr>
    <td><strong>${h(b.hostname)}</strong>${dim(b.zone_name || "")}</td>
    <td>${h(b.site_name || b.site_id)}${dim(b.site_id)}</td>
    <td>${badge(b.status)}${b.last_error ? dim(b.last_error) : ""}</td>
    <td>${b.made_primary ? "yes" : "no"}${b.made_primary && b.previous_primary ? dim(`was ${b.previous_primary}`) : ""}</td>
    <td>${h(b.created_at || "")}</td>
    <td>${canManage ? actionsCell(b) : ""}${moreActionsCell(b, canManage)}</td></tr>`);
  const q = (n, rm) => `/platform/host-bindings?${rm ? "removed=1&" : ""}page=${n}`;
  const nav = `<div style="display:flex;gap:8px;align-items:center;margin:8px 0">
    <a class="btn" href="/platform/host-bindings${includeRemoved ? "" : "?removed=1"}">${includeRemoved ? "Hide removed" : "Show removed"}</a>
    ${page > 1 ? `<a class="btn" href="${q(page - 1, includeRemoved)}">Previous</a>` : ""}
    <span style="color:var(--text-dim)">Page ${page}</span>
    ${hasNext ? `<a class="btn" href="${q(page + 1, includeRemoved)}">Next</a>` : ""}
    <button class="btn"${onClick("hbCheckAll", [])}>Re-check all</button></div>`;
  const tableHtml = rows.length
    ? `<div class="hbx-scroll"><table><thead><tr><th>Host</th><th>Site</th><th>Status</th><th>Primary</th><th>Created</th><th>${canManage ? "Actions" : ""}</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>`
    : `<div class="hbx-empty">${GLOBE}<strong>No host bindings yet</strong><p>${canManage ? "Bind your first host below: pick a site, type the name it should answer on, then preview before anything is created." : "Nothing has been bound yet."}</p></div>`;
  const form = canManage ? `
    <div class="hbx-card">
    <h2>Bind a host to a site</h2>
    <p class="sub">Preview first: it changes nothing and lists every blocker. Binding adds a Worker route and, if needed, a proxied DNS record. It never takes over an existing route or DNS record.</p>
    <form id="hb-bind-form"${onSubmit("hbPreview", ["$el"], { prevent: true })}>
      <div class="hbx-step"><span class="hbx-num">1</span><div class="hbx-step-body">
        <label class="hbx-label">Choose the site</label>
        <p class="hbx-hint">Only active sites that have finished provisioning are listed.</p>
        ${sitePicker(sites)}
        <details class="hbx-adv"${sites.length ? "" : " open"}><summary>Site id</summary>
          <input name="siteId" list="hb-sites" placeholder="Pick a site above, or type a site id" required autocomplete="off" style="width:100%;margin-top:6px"${onInput("hbSiteTyped", ["$el"])} />
        </details>
        <datalist id="hb-sites">${sites.map((x) => `<option value="${h(x.id)}">${h(`${x.name} (${x.slug})${x.organization_name ? ` \u00b7 ${x.organization_name}` : ""}`)}</option>`).join("")}</datalist>
      </div></div>
      <div class="hbx-step"><span class="hbx-num">2</span><div class="hbx-step-body">
        <label class="hbx-label">Host name</label>
        <p class="hbx-hint">The root of a platform domain, or a name in the portal's own zone.</p>
        <input name="hostname" placeholder="shop.example.com or example.app" required autocomplete="off" style="width:100%" />
      </div></div>
      <div class="hbx-step"><span class="hbx-num">3</span><div class="hbx-step-body">
        <label class="hbx-label">Primary address</label>
        <p class="hbx-hint">Whether the site should announce this host as its main address.</p>
        <select name="makePrimary"><option value="auto">Automatic (default)</option><option value="1">Make it primary</option><option value="0">Leave unchanged</option></select>
      </div></div>
      <div class="hbx-actions"><button class="btn" type="submit">Preview</button><span class="hbx-hint" style="margin:0">Nothing is created until you confirm.</span></div>
    </form>
    <div id="hb-bind" style="margin-top:12px"></div>
    </div>`
    : `<div class="hbx-card"><p class="sub" style="margin:0">You have read-only access to host bindings.</p></div>`;
  const bulk = canManage ? `
    <div class="hbx-card">
    <h2>Bulk bind or remove</h2>
    <p class="sub">Several hosts at once, for example the apex and <code>www</code>. Preview first: nothing is created unless every host passes. At most one host can become the primary address (the optional field). Up to 10 hosts, one per line.</p>
    <form${onSubmit("hbBulkPreview", ["$el"], { prevent: true })} style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-start;margin-bottom:12px">
      <select name="action"><option value="bind">Bind to a site</option><option value="remove">Remove bindings</option></select>
      ${sites.length ? `<select${onChange("hbBulkSite", ["$el"])} aria-label="Pick a site"><option value="">Pick a site (bind only)</option>${sites.map((x) => `<option value="${h(x.id)}">${h(`${x.name} (${x.slug})`)}</option>`).join("")}</select>` : ""}
      <input name="siteId" list="hb-sites" placeholder="Site id (bind only)" autocomplete="off" style="min-width:220px" />
      <textarea name="hostnames" rows="3" placeholder="example.app&#10;www.example.app" required style="min-width:240px"></textarea>
      <input name="primaryHost" placeholder="Primary host (optional, bind only)" autocomplete="off" />
      <button class="btn" type="submit">Preview</button>
    </form>
    <div id="hb-bulk" style="margin-top:12px"></div>
    </div>` : "";
  const script = `<script nonce="${nonceToken()}">
var HB = '/api/platform/host-bindings';
var hbLast = null;
var HB_CAN = ${canManage ? "true" : "false"};
function hbCall(method, url, body) {
  return fetch(url, { method: method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    .then(function (r) { return r.json(); });
}
function hbText(parent, tag, text, style) { var e = document.createElement(tag); e.textContent = text; if (style) e.style.cssText = style; parent.appendChild(e); return e; }
function hbFail(d) {
  var msg = d.detail || d.error || 'unknown';
  if (d.step) msg += ' (step: ' + d.step + ')';
  if (d.blockers && d.blockers.length) msg += '\\n' + d.blockers.map(function (b) { return '- ' + b.message; }).join('\\n');
  alert('Failed: ' + msg);
}
function hbDone(d) {
  if (!d.success) return hbFail(d);
  if (d.warnings && d.warnings.length) alert(d.warnings.join('\\n'));
  location.reload();
}
function hbList(box, title, items, colour) {
  if (!items || !items.length) return;
  hbText(box, 'strong', title, 'color:' + colour);
  items.forEach(function (i) { hbText(box, 'div', '- ' + (typeof i === 'string' ? i : (i.message || i.code))); });
}
function hbPreview(f) {
  var box = document.getElementById('hb-bind'); box.textContent = 'Checking\\u2026';
  var host = f.hostname.value.trim(), siteId = f.siteId.value.trim(), mp = f.makePrimary.value;
  hbCall('GET', HB + '/preview?siteId=' + encodeURIComponent(siteId) + '&hostname=' + encodeURIComponent(host) + (mp === 'auto' ? '' : '&makePrimary=' + mp)).then(function (d) {
    box.textContent = '';
    if (!d.success) return hbFail(d);
    var p = d.data; hbLast = { siteId: siteId, hostname: p.hostname, makePrimary: mp };
    var card = document.createElement('div'); card.className = 'card'; box.appendChild(card);
    hbText(card, 'h3', 'Preview: ' + p.hostname + ' \\u2192 ' + (p.siteName || p.siteId));
    hbList(card, 'Will happen', p.effects, '#2e9e5b');
    hbList(card, 'Warnings', p.warnings, '#d98e04');
    hbList(card, 'Blocked by', p.blockers, '#e5484d');
    if (p.blockers && p.blockers.length) return;
    var b = hbText(card, 'button', 'Bind ' + p.hostname); b.className = 'btn'; b.style.marginTop = '8px';
    b.addEventListener('click', hbBind);
  }).catch(function () { box.textContent = 'Could not reach the server.'; });
}
function hbBind() {
  if (!hbLast) return;
  var v = prompt('Type ' + hbLast.hostname + ' to confirm binding it to the site.');
  if (!v) return;
  hbCall('POST', HB, { siteId: hbLast.siteId, hostname: hbLast.hostname, makePrimary: hbLast.makePrimary === 'auto' ? undefined : hbLast.makePrimary === '1', confirmHostname: v }).then(hbDone);
}
function hbVerify(id) { hbCall('POST', HB + '/' + encodeURIComponent(id) + '/verify').then(hbDone); }
function hbRemove(id, host) {
  var v = prompt('Type ' + host + ' to remove the binding. The earlier primary address is restored and the site redeployed.');
  if (v) hbCall('DELETE', HB + '/' + encodeURIComponent(id), { confirmHostname: v }).then(hbDone);
}
function hbDoneN(d) { if (d.success && d.detail) alert(d.detail); hbDone(d); }
function hbDetail(title) {
  var box = document.getElementById('hb-detail'); box.textContent = '';
  var card = document.createElement('div'); card.className = 'card'; card.style.marginBottom = '12px'; box.appendChild(card);
  hbText(card, 'h3', title);
  if (card.scrollIntoView) card.scrollIntoView({ block: 'nearest' });
  return card;
}
function hbShowCheck(list, card) {
  list.forEach(function (r) {
    var row = hbText(card, 'div', '', 'margin:6px 0');
    hbText(row, 'strong', (r.healthy ? 'OK: ' : 'PROBLEM: ') + r.hostname, 'color:' + (r.healthy ? '#2e9e5b' : '#e5484d'));
    hbText(row, 'span', ' (' + r.status + (r.siteName ? ', ' + r.siteName : '') + ')', 'color:var(--text-dim)');
    r.findings.forEach(function (f) { hbText(row, 'div', '- [' + f.severity + '] ' + f.message, 'margin-left:12px;color:' + (f.severity === 'error' ? '#e5484d' : '#d98e04')); });
    if (!r.findings.length) hbText(row, 'div', 'Route, DNS and the host all look right.', 'margin-left:12px;color:var(--text-dim)');
  });
}
function hbCheck(id) {
  var card = hbDetail('Re-check'); var msg = hbText(card, 'div', 'Checking...');
  hbCall('GET', HB + '/' + encodeURIComponent(id) + '/check').then(function (d) {
    card.removeChild(msg);
    if (!d.success) return hbFail(d);
    hbShowCheck(d.results, card);
    hbText(card, 'div', 'Nothing was changed. Run Verify on a binding to recreate a missing route or DNS record.', 'color:var(--text-dim);font-size:12px');
  }).catch(function () { msg.textContent = 'Could not reach the server.'; });
}
function hbCheckAll() {
  var card = hbDetail('Re-check all live bindings'); var msg = hbText(card, 'div', 'Checking...');
  var total = 0, bad = 0;
  function page(offset) {
    hbCall('GET', HB + '/check?offset=' + offset).then(function (d) {
      if (!d.success) { msg.textContent = ''; return hbFail(d); }
      total += d.summary.checked; bad += d.summary.unhealthy;
      hbShowCheck(d.results.filter(function (r) { return !r.healthy; }), card);
      if (d.hasMore) { msg.textContent = 'Checked ' + total + '...'; page(d.nextOffset); }
      else msg.textContent = 'Checked ' + total + ' binding(s); ' + bad + ' with problems (only those are listed). Nothing was changed.';
    }).catch(function () { msg.textContent = 'Could not reach the server.'; });
  }
  page(0);
}
function hbHistory(id) {
  var card = hbDetail('History'); var msg = hbText(card, 'div', 'Loading...');
  hbCall('GET', HB + '/' + encodeURIComponent(id) + '/history').then(function (d) {
    card.removeChild(msg);
    if (!d.success) return hbFail(d);
    hbText(card, 'div', d.binding.hostname + ' (' + d.binding.status + ')', 'color:var(--text-dim)');
    if (!d.events.length) hbText(card, 'div', 'No recorded actions.');
    d.events.forEach(function (e) {
      hbText(card, 'div', e.at + '  ' + e.label + ' by ' + e.by + (e.success ? '' : ' (failed' + (e.error ? ': ' + e.error : '') + ')') + (e.note ? ' - ' + e.note : ''), 'margin:3px 0');
    });
  }).catch(function () { msg.textContent = 'Could not reach the server.'; });
}
function hbTransfer(id, host) {
  var card = hbDetail('Transfer ' + host + ' to another site');
  var f = document.createElement('div'); f.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px'; card.appendChild(f);
  var site = document.createElement('input'); site.setAttribute('list', 'hb-sites'); site.placeholder = 'Pick or type the new site id'; site.style.minWidth = '260px'; f.appendChild(site);
  var mp = document.createElement('select');
  [['auto', 'Primary address: automatic'], ['1', 'Make it primary'], ['0', 'Leave unchanged']].forEach(function (o) { var op = document.createElement('option'); op.value = o[0]; op.textContent = o[1]; mp.appendChild(op); });
  f.appendChild(mp);
  var go = hbText(f, 'button', 'Preview'); go.className = 'btn';
  var out = hbText(card, 'div', '');
  go.addEventListener('click', function () {
    var to = site.value.trim(); if (!to) return;
    out.textContent = 'Checking...';
    hbCall('GET', HB + '/' + encodeURIComponent(id) + '/transfer/preview?toSiteId=' + encodeURIComponent(to) + (mp.value === 'auto' ? '' : '&makePrimary=' + mp.value)).then(function (d) {
      out.textContent = '';
      if (!d.success) return hbFail(d);
      var p = d.data;
      hbText(out, 'h4', 'Preview: ' + p.hostname + ' from ' + (p.fromSiteName || p.fromSiteId) + ' to ' + (p.toSiteName || p.toSiteId));
      hbList(out, 'Will happen', p.effects, '#2e9e5b');
      hbList(out, 'Warnings', p.warnings, '#d98e04');
      hbList(out, 'Blocked by', p.blockers, '#e5484d');
      if (p.blockers && p.blockers.length) return;
      var b = hbText(out, 'button', 'Transfer ' + p.hostname); b.className = 'btn'; b.style.marginTop = '8px';
      b.addEventListener('click', function () {
        var v = prompt('Type ' + p.hostname + ' to confirm moving it to ' + (p.toSiteName || p.toSiteId) + '.'); if (!v) return;
        hbCall('POST', HB + '/' + encodeURIComponent(id) + '/transfer', { toSiteId: to, makePrimary: mp.value === 'auto' ? undefined : mp.value === '1', confirmHostname: v }).then(hbDoneN);
      });
    }).catch(function () { out.textContent = 'Could not reach the server.'; });
  });
}
function hbPrimary(id, host, make) {
  var card = hbDetail((make ? 'Make ' + host + ' the primary address' : 'Give the platform address back (' + host + ' stays bound)'));
  var out = hbText(card, 'div', 'Checking...');
  hbCall('GET', HB + '/' + encodeURIComponent(id) + '/primary/preview?primary=' + (make ? '1' : '0')).then(function (d) {
    out.textContent = '';
    if (!d.success) return hbFail(d);
    var p = d.data;
    hbList(out, 'Will happen', p.effects, '#2e9e5b');
    hbList(out, 'Warnings', p.warnings, '#d98e04');
    hbList(out, 'Blocked by', p.blockers, '#e5484d');
    if (p.unchanged || (p.blockers && p.blockers.length)) return;
    var b = hbText(out, 'button', make ? 'Make primary' : 'Revert primary'); b.className = 'btn'; b.style.marginTop = '8px';
    b.addEventListener('click', function () {
      var v = prompt('Type ' + host + ' to confirm.'); if (!v) return;
      hbCall('POST', HB + '/' + encodeURIComponent(id) + '/primary', { primary: make, confirmHostname: v }).then(hbDone);
    });
  }).catch(function () { out.textContent = 'Could not reach the server.'; });
}
function hbBulkPreview(f) {
  var box = document.getElementById('hb-bulk'); box.textContent = 'Checking...';
  var action = f.action.value, siteId = f.siteId.value.trim(), hosts = f.hostnames.value, primary = f.primaryHost.value.trim();
  hbCall('GET', HB + '/bulk/preview?action=' + action + '&siteId=' + encodeURIComponent(siteId) + '&hostnames=' + encodeURIComponent(hosts) + (primary ? '&primaryHost=' + encodeURIComponent(primary) : '')).then(function (d) {
    box.textContent = '';
    if (!d.success) return hbFail(d);
    var p = d.data;
    var card = document.createElement('div'); card.className = 'card'; box.appendChild(card);
    hbText(card, 'h3', (action === 'remove' ? 'Remove ' : 'Bind ') + p.items.length + ' host(s)' + (p.siteName ? ' to ' + p.siteName : ''));
    p.items.forEach(function (i) {
      hbText(card, 'strong', i.hostname, 'display:block;margin-top:8px');
      hbList(card, 'Will happen', i.effects, '#2e9e5b');
      hbList(card, 'Warnings', i.warnings, '#d98e04');
      hbList(card, 'Blocked by', i.blockers, '#e5484d');
    });
    if (!p.canProceed) { hbText(card, 'div', 'Nothing will be changed until every host passes.', 'margin-top:8px;color:#e5484d'); return; }
    var b = hbText(card, 'button', (action === 'remove' ? 'Remove ' : 'Bind ') + p.items.length + ' host(s)'); b.className = 'btn'; b.style.marginTop = '8px';
    b.addEventListener('click', function () {
      var v = prompt('Type ' + p.confirmPhrase + ' to confirm.'); if (!v) return;
      var body = action === 'remove' ? { hostnames: hosts, confirmPhrase: v } : { siteId: siteId, hostnames: hosts, primaryHost: primary || undefined, confirmPhrase: v };
      hbCall('POST', HB + '/bulk/' + action, body).then(function (r) {
        box.textContent = '';
        if (!r.success && !r.results) return hbFail(r);
        var res = document.createElement('div'); res.className = 'card'; box.appendChild(res);
        hbText(res, 'h3', r.partial || !r.success ? 'Done, with problems' : 'Done');
        (r.results || []).forEach(function (x) {
          hbText(res, 'div', (x.ok ? 'OK: ' : 'FAILED: ') + x.hostname + (x.state ? ' (' + x.state + ')' : '') + (x.ok ? '' : ' - ' + (x.detail || x.error)), 'color:' + (x.ok ? '#2e9e5b' : '#e5484d'));
          (x.warnings || []).forEach(function (w) { hbText(res, 'div', w, 'margin-left:12px;color:#d98e04'); });
        });
        var rl = hbText(res, 'button', 'Refresh the list'); rl.className = 'btn'; rl.style.marginTop = '8px';
        rl.addEventListener('click', function () { location.reload(); });
      });
    });
  }).catch(function () { box.textContent = 'Could not reach the server.'; });
}
var HB_ADDR_LABEL = { on: 'ON: the address serves the site', redirect: 'OFF: redirects visitors to the primary host', gone: 'OFF: answers 410 Gone', removed: 'REMOVED: its route is deleted, nothing answers there' };
function hbAddress(siteId) {
  var card = hbDetail('Platform address'); var out = hbText(card, 'div', 'Loading...');
  hbCall('GET', HB + '/address/' + encodeURIComponent(siteId)).then(function (d) {
    out.textContent = '';
    if (!d.success) return hbFail(d);
    var s = d.data;
    hbText(out, 'div', (s.siteName || siteId) + ': ' + (s.platformHost || 'no platform address'), 'font-weight:600');
    hbText(out, 'div', (HB_ADDR_LABEL[s.state] || s.state) + (s.redirectTo ? ' (to ' + s.redirectTo + ')' : ''), 'margin:4px 0');
    hbText(out, 'div', 'Primary address: ' + (s.primaryHost || 'none') + '. The control plane keeps managing the site through the platform address; only public visitors are switched.', 'color:var(--text-dim);font-size:12px;margin-bottom:8px');
    if (!HB_CAN) return;
    var row = hbText(out, 'div', '', 'display:flex;gap:6px;flex-wrap:wrap');
    var modes = s.state === 'on' ? [['redirect', 'Turn off (redirect)'], ['gone', 'Turn off (410 Gone)'], ['removed', 'Remove route']]
      : [['on', 'Turn on'], ['redirect', 'Redirect'], ['gone', '410 Gone'], ['removed', 'Remove route']].filter(function (m) { return m[0] !== s.state; });
    modes.forEach(function (m) {
      var b = hbText(row, 'button', m[1]); b.className = 'btn';
      b.addEventListener('click', function () { hbAddressPreview(siteId, m[0], s.platformHost, out); });
    });
    hbText(out, 'div', '', 'margin-top:8px').id = 'hb-addr-out';
  }).catch(function () { out.textContent = 'Could not reach the server.'; });
}
function hbAddressPreview(siteId, mode, host, scope) {
  var box = document.getElementById('hb-addr-out'); box.textContent = 'Checking...';
  hbCall('GET', HB + '/address/' + encodeURIComponent(siteId) + '/preview?mode=' + mode).then(function (d) {
    box.textContent = '';
    if (!d.success) return hbFail(d);
    var p = d.data;
    hbList(box, 'Will happen', p.effects, '#2e9e5b');
    hbList(box, 'Warnings', p.warnings, '#d98e04');
    hbList(box, 'Blocked by', p.blockers, '#e5484d');
    if (p.unchanged || (p.blockers && p.blockers.length)) return;
    var b = hbText(box, 'button', mode === 'on' ? 'Turn on ' + host : 'Confirm: ' + mode); b.className = 'btn'; b.style.marginTop = '8px';
    b.addEventListener('click', function () {
      var v = '';
      if (mode !== 'on') { v = prompt('Type ' + host + ' to confirm.'); if (!v) return; }
      hbCall('POST', HB + '/address/' + encodeURIComponent(siteId), { mode: mode, confirmHostname: v }).then(hbDone);
    });
  }).catch(function () { box.textContent = 'Could not reach the server.'; });
}
function hbPickFilter(el) {
  var t = (el.value || '').toLowerCase().trim();
  var items = document.querySelectorAll('.hbx-site'), shown = 0;
  for (var i = 0; i < items.length; i++) {
    var ok = !t || (items[i].getAttribute('data-q') || '').indexOf(t) !== -1;
    items[i].style.display = ok ? '' : 'none';
    if (ok) shown++;
  }
  var none = document.getElementById('hb-pick-empty'); if (none) none.style.display = shown ? 'none' : 'block';
}
function hbMarkSite(id) {
  var items = document.querySelectorAll('.hbx-site'), hit = null;
  for (var i = 0; i < items.length; i++) {
    var on = items[i].getAttribute('data-id') === id;
    items[i].classList.toggle('is-selected', on);
    if (on) hit = items[i];
  }
  var chip = document.getElementById('hb-picked'); if (!chip) return;
  chip.textContent = '';
  if (!hit) { chip.style.display = 'none'; return; }
  hbText(chip, 'strong', 'Selected: ' + hit.querySelector('strong').textContent);
  hbText(chip, 'span', '  ' + id, 'color:var(--text-dim);font-size:12px');
  chip.style.display = 'block';
}
function hbPickSite(id) {
  var f = document.getElementById('hb-bind-form'); if (!f) return;
  f.siteId.value = id; hbMarkSite(id);
  if (f.hostname) f.hostname.focus();
}
function hbSiteTyped(el) { hbMarkSite((el.value || '').trim()); }
function hbBulkSite(el) { if (el.form && el.form.siteId) el.form.siteId.value = el.value; }
</script>`;
  return renderShell({
    title: "Platform host bindings", activeKey: "platform-host-bindings", admin, env,
    bodyHtml: `<style>${PAGE_STYLE}</style><div class="hbx">
      <div class="hbx-hero"><div class="hbx-hero-ic">${GLOBE}</div><div><h1>Platform host bindings</h1>
      <p>Serve a site from a name customers can never claim: the root of a platform domain (<code>lummet.app</code>, <code>www.lummet.app</code>) or a name in the portal's own zone (<code>shop.lummet.com</code>). The site keeps its platform address.</p>
      <div class="hbx-pills"><span class="hbx-pill">lummet.app</span><span class="hbx-pill">www.lummet.app</span><span class="hbx-pill">shop.lummet.com</span></div></div></div>
      ${await relatedLinks(env, admin)}
      ${statTiles(bindings)}
      ${nav}
      ${tableHtml}
      <div id="hb-detail"></div>
      ${form}${bulk}</div>${script}`
  });
}
