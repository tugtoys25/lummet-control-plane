// =====================================================
// SITES AS THE HUB: site cards on the Sites page and the single-site page (/app/sites/:id).
// Additive: the Sites table, Contents & passwords, Domains, Deployments and Backups pages keep working exactly as before.
// A site page gathers what the customer needs for ONE site: open/visit it, its dashboard access, domains, releases and backups.
// =====================================================
import { escapeHtml as e } from "../customer-layout.js";
import { nonceToken, onClick } from "../../csp.js";
import { siteAccessCell, ACCESS_SCRIPT } from "./insights.js";

const LABEL = { active: "Live", pending: "Not started", provisioning: "Setting up", provisioned: "Setting up", configuring: "Setting up", deploying: "Setting up", suspended: "Suspended", maintenance: "Maintenance", failed: "Failed", deleting: "Deleting" };

export function statusLabel(site) {
  if (site.status === "suspended" && site.suspended_by === "customer_user") return "Paused";
  return LABEL[site.status] || site.status;
}
const pill = (site) => `<span class="badge badge-${e(site.status)}">${e(statusLabel(site))}</span>`;
const isLive = (s) => !!(s.tenant_id && s.status === "active" && s.primary_domain);
const billingPaused = (s) => s.status === "suspended" && /^billing/i.test(String(s.suspension_reason || ""));

/** Why a suspended site is not live, in plain words, with the way out. */
function suspendedNote(s) {
  if (s.status !== "suspended") return "";
  if (billingPaused(s)) return `<p class="subtitle" role="status">Paused because your free trial ended or a payment is due. <a href="/app/billing">Choose a plan or ask for more trial time</a>.</p>`;
  if (s.suspended_by === "customer_user") return `<p class="subtitle">You paused this site. Resume it any time.</p>`;
  return `<p class="subtitle">Suspended by Lummet. <a href="/app/support">Contact support</a> if you need help.</p>`;
}

function primaryButtons(s) {
  const base = isLive(s) ? `https://${s.primary_domain}` : null;
  if (!base) return "";
  const dash = s.template_line === "brokerage" ? `${base}/admin/login` : `${base}/en/dashboard`;
  const home = s.template_line === "brokerage" ? `${base}/` : `${base}/en/`;
  return `<a class="btn" href="${e(dash)}" target="_blank" rel="noopener">${s.template_line === "brokerage" ? "Open admin" : "Open dashboard"}</a> <a class="btn btn-secondary" href="${e(home)}" target="_blank" rel="noopener">View site</a>`;
}

/** Cards above the Sites table: one per site, with the things people do most. */
export function siteCardsHtml(sites) {
  if (!Array.isArray(sites) || !sites.length) return "";
  const cards = sites.map((s) => `
    <article class="card site-card" aria-label="${e(s.name)}" style="margin:0">
      <div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start">
        <h2 style="margin:0;font-size:1.05rem"><a href="/app/sites/${e(encodeURIComponent(s.id))}">${e(s.name)}</a></h2>${pill(s)}
      </div>
      <p class="subtitle mono" style="margin:4px 0">${e(s.primary_domain || "No address yet")}</p>
      <p class="subtitle" style="margin:0 0 8px">${e(s.product_name || "")}${s.app_version ? ` · v${e(s.app_version)}` : ""}</p>
      ${suspendedNote(s)}
      <p style="margin:8px 0 0">${primaryButtons(s)} <a class="btn btn-secondary" href="/app/sites/${e(encodeURIComponent(s.id))}">Manage</a></p>
    </article>`).join("");
  return `<div class="site-cards" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px;margin:12px 0" aria-label="Your sites">${cards}</div>`;
}

const when = (v) => e(v || "");
function list(items, empty) { return items.length ? `<ul style="margin:0;padding-left:1.1rem">${items.join("")}</ul>` : `<p class="subtitle">${empty}</p>`; }

export function renderSiteHubPage({ site, canManage, email, organizationId, domains = [], zones = [], subdomains = [], deployments = [], backups = [], backupsEnabled = false, latestVersion = null, customHosted = false }) {
  const sid = encodeURIComponent(site.id);
  const outdated = latestVersion && site.app_version && site.app_version !== latestVersion;
  const lifecycle = !canManage ? "" : site.status === "active"
    ? `<button class="btn btn-secondary"${onClick("lummetHubPause", [site.id, site.name])}>Pause site</button>`
    : site.status === "suspended" && site.suspended_by === "customer_user" ? `<button class="btn"${onClick("lummetHubResume", [site.id])}>Resume site</button>` : "";
  const hasPrimary = site.primary_domain && !domains.some((d) => d.hostname === site.primary_domain);
  const domainItems = (hasPrimary ? [`<li class="mono">${e(site.primary_domain)} <span class="badge">primary</span> <span class="subtitle">platform address</span></li>`] : []).concat(domains.map((d) => `<li class="mono">${e(d.hostname)}${d.is_primary ? " <span class=\"badge\">primary</span>" : ""} <span class="subtitle">${e(d.status || "")}</span></li>`));
  // Delegated zones (and the hostnames served through them) and CNAME-connected subdomains: the same three kinds the Domains page lists.
  const zoneItems = (zones || []).map((v) => `<li class="mono">${e((v.zone && v.zone.zone_name) || "")} <span class="subtitle">${e((v.progress && v.progress.phase) || "")}</span></li>`);
  const subItems = (subdomains || []).map((v) => `<li class="mono">${e((v.domain && v.domain.hostname) || "")} <span class="subtitle">${e((v.progress && v.progress.phase) || "")}</span></li>`);
  const allDomainItems = domainItems.concat(zoneItems, subItems);
  // Connect a custom domain to THIS site. A site that runs in the customer's own Cloudflare account manages its domain and DNS on the Cloud hosting page
  // (the Domains page refuses those sites); an ordinary site goes to the Domains form with this site already chosen.
  const connectDomain = customHosted
    ? `<p class="subtitle">This site runs in your own Cloudflare account, so its domain and DNS are managed on the Cloud hosting page.</p>${canManage ? `<p><a class="btn" id="connect-domain-link" href="/app/cloud-hosting">Manage domain and DNS</a></p>` : ""}`
    : !canManage
      ? `<p><a href="/app/domains">Manage domains</a></p>`
      : site.status === "active"
        ? `<p><a class="btn" id="connect-domain-link" href="/app/domains?site=${sid}#connect-domain">Connect domain</a> <a href="/app/domains">Manage domains</a></p>`
        : `<p class="subtitle">You can connect a domain once this site is active.</p><p><a href="/app/domains">Manage domains</a></p>`;
  const depItems = deployments.slice(0, 3).map((d) => `<li><span class="mono">${e(d.version)}</span>${d.is_current ? " <span class=\"badge\">current</span>" : ""} <span class="subtitle">${e(d.status || "")} · ${when(d.created_at)}</span></li>`);
  const bkItems = backups.slice(0, 3).map((b) => `<li>${when(b.created_at)} <span class="subtitle">${e(b.status || "")}</span></li>`);
  return `
    <p class="subtitle"><a href="/app/sites">&larr; All sites</a></p>
    <div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;align-items:flex-start">
      <div><h1 style="margin-bottom:4px">${e(site.name)} ${pill(site)}</h1>
      <p class="subtitle mono" style="margin:0">${e(site.primary_domain || "No address yet")}</p></div>
      <div>${primaryButtons(site)} ${lifecycle}</div>
    </div>
    ${suspendedNote(site)}
    <div class="card"><h2>Details</h2>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px">
        ${[["Product", e(site.product_name || "—")], ["Version", `${e(site.app_version || "—")}${outdated ? ` <span class="subtitle">(latest ${e(latestVersion)})</span>` : ""}`], ["Address", `<span class="mono">${e(site.primary_domain || "—")}</span>`], ["Created", when(String(site.created_at || "").slice(0, 10))]]
          .map(([k, v]) => `<div><div class="subtitle" style="margin:0">${k}</div><div style="font-weight:600">${v}</div></div>`).join("")}
      </div>
    </div>
    <div class="card" id="contents-passwords"><h2>Contents &amp; passwords</h2>
      <p class="subtitle">Pages, news, reviews, SEO, media and affiliate content are edited in this site's own dashboard.</p>
      <div>${siteAccessCell(site, canManage)}</div>
      ${canManage ? `<p class="subtitle">Sign in with <strong>${e(email || "your email address")}</strong> and the password you set here. Setting it again replaces it and signs you out of that dashboard.</p>` : `<p class="subtitle">Ask an organization admin to set up your dashboard access.</p>`}
    </div>
    <div class="card" id="site-domains"><h2>Domains</h2>${list(allDomainItems, "No custom domains yet.")}${connectDomain}</div>
    <div class="card" id="site-releases"><h2>Releases</h2>${list(depItems, "No releases recorded yet.")}<p><a href="/app/deployments">All deployments</a></p></div>
    ${backupsEnabled ? `<div class="card" id="site-backups"><h2>Backups</h2>${list(bkItems, "No backups yet.")}<p><a href="/app/backups">Manage backups</a></p></div>` : ""}
    <div class="card"><h2>Grow</h2><p><a href="/app/analytics">Analytics</a> · <a href="/app/reports">Reports</a> · <a href="/app/campaigns">Campaigns</a> · <a href="/app/alerts">Alerts</a></p></div>
    <script nonce="${nonceToken()}">${ACCESS_SCRIPT}
      var HUB_ORG = ${JSON.stringify(organizationId || "").replace(/</g, "\\u003c")};
      function lummetHubAction(siteId, action) {
        fetch('/api/organizations/' + (HUB_ORG || lummetOrg()) + '/sites/' + encodeURIComponent(siteId) + '/' + action, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
          .then(function (r) { return r.json(); }).then(function (d) { if (d.success) location.reload(); else alert('Could not complete that: ' + String(d.error || 'unknown error').replace(/_/g, ' ')); })
          .catch(function () { alert('Could not reach the server. Try again.'); });
      }
      function lummetHubPause(siteId, name) { if (confirm('Pause ' + name + '? Visitors will no longer see the site until you resume it. Nothing is deleted.')) lummetHubAction(siteId, 'pause'); }
      function lummetHubResume(siteId) { lummetHubAction(siteId, 'resume'); }
    </script>`;
}

export function renderSiteNotFound() {
  return `<p class="subtitle"><a href="/app/sites">&larr; All sites</a></p><h1>Site not found</h1><p>That site does not exist in this organization.</p>`;
}
