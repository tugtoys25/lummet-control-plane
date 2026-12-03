// Staff console: Platform host bindings (migration 0116). Server-rendered table plus a small script.
// Everything that comes from data is escaped with h() on the server or inserted with textContent in the browser.
import { renderShell, escapeHtml as h } from "../layout.js";
import { nonceToken, onClick, onSubmit } from "../../csp.js";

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

export async function renderPlatformHostBindingsPage(env, admin, { canManage, bindings, hasNext = false, page = 1, includeRemoved = false, sites = [] }) {
  const rows = bindings.map((b) => `<tr>
    <td><strong>${h(b.hostname)}</strong>${dim(b.zone_name || "")}</td>
    <td>${h(b.site_name || b.site_id)}${dim(b.site_id)}</td>
    <td>${badge(b.status)}${b.last_error ? dim(b.last_error) : ""}</td>
    <td>${b.made_primary ? "yes" : "no"}${b.made_primary && b.previous_primary ? dim(`was ${b.previous_primary}`) : ""}</td>
    <td>${h(b.created_at || "")}</td>
    <td>${canManage ? actionsCell(b) : ""}</td></tr>`);
  const q = (n, rm) => `/platform/host-bindings?${rm ? "removed=1&" : ""}page=${n}`;
  const nav = `<div style="display:flex;gap:8px;align-items:center;margin:8px 0">
    <a class="btn" href="/platform/host-bindings${includeRemoved ? "" : "?removed=1"}">${includeRemoved ? "Hide removed" : "Show removed"}</a>
    ${page > 1 ? `<a class="btn" href="${q(page - 1, includeRemoved)}">Previous</a>` : ""}
    <span style="color:var(--text-dim)">Page ${page}</span>
    ${hasNext ? `<a class="btn" href="${q(page + 1, includeRemoved)}">Next</a>` : ""}</div>`;
  const tableHtml = rows.length
    ? `<table><thead><tr><th>Host</th><th>Site</th><th>Status</th><th>Primary</th><th>Created</th><th>${canManage ? "Actions" : ""}</th></tr></thead><tbody>${rows.join("")}</tbody></table>`
    : `<p style="color:var(--text-dim)">No host bindings yet.</p>`;
  const form = canManage ? `
    <h2>Bind a host to a site</h2>
    <p style="color:var(--text-dim);max-width:720px">Preview first: it changes nothing and lists every blocker. Binding adds a Worker route and, if needed, a proxied DNS record. It never takes over an existing route or DNS record.</p>
    <form${onSubmit("hbPreview", ["$el"], { prevent: true })} style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
      <input name="siteId" list="hb-sites" placeholder="Pick or type a site id" required autocomplete="off" style="min-width:260px" />
      <datalist id="hb-sites">${sites.map((x) => `<option value="${h(x.id)}">${h(`${x.name} (${x.slug})${x.organization_name ? ` · ${x.organization_name}` : ""}`)}</option>`).join("")}</datalist>
      <input name="hostname" placeholder="shop.example.com or example.app" required autocomplete="off" />
      <label style="display:flex;align-items:center;gap:4px">Primary address
        <select name="makePrimary"><option value="auto">Automatic (default)</option><option value="1">Make it primary</option><option value="0">Leave unchanged</option></select></label>
      <button class="btn" type="submit">Preview</button>
    </form>
    <div id="hb-bind" style="margin-bottom:12px"></div>`
    : `<p style="color:var(--text-dim)">You have read-only access to host bindings.</p>`;
  const script = `<script nonce="${nonceToken()}">
var HB = '/api/platform/host-bindings';
var hbLast = null;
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
</script>`;
  return renderShell({
    title: "Platform host bindings", activeKey: "platform-host-bindings", admin, env,
    bodyHtml: `<h1>Platform host bindings</h1>
      <p style="color:var(--text-dim);max-width:760px">Serve a site from a name customers can never claim: the root of a platform domain (<code>lummet.app</code>, <code>www.lummet.app</code>) or a name in the portal's own zone (<code>shop.lummet.com</code>). The site keeps its platform address.</p>
      ${nav}
      ${tableHtml}
      ${form}${script}`
  });
}
