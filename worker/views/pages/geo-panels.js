// Staff screens of the geo-aware site: the links editor of an override (plain server-rendered forms, no script, so it stays inside the
// CSP), the "check a country" form and page. Reads go through repositories/geo-rules.js; saves through worker/geo-overrides.js.
import { renderShell, escapeHtml } from "../layout.js";
import * as repo from "../../repositories/geo-rules.js";
import { PLACEMENTS } from "../../geo-site.js";
import { PLACEMENT_LABELS, SHOW_WHEN, checkCountryCard } from "../../geo-overrides.js";

const BLANK_ROWS = 3;
const STATE_LABEL = { shown: "Shown", hidden: "Hidden", override: "Replaced by an override" };

function option(value, label, current) { return `<option value="${escapeHtml(value)}"${current === value ? " selected" : ""}>${escapeHtml(label)}</option>`; }

function linkRow(i, placement, l) {
  const v = l || {};
  const show = v.visible_when || "always";
  const whens = SHOW_WHEN.includes(show) ? SHOW_WHEN : [...SHOW_WHEN, show];
  return `<tr>
    <td><input type="hidden" name="l${i}_placement" value="${escapeHtml(placement)}" /><input type="text" name="l${i}_label" value="${escapeHtml(v.label || "")}" maxlength="80" aria-label="Label" /></td>
    <td><input type="text" name="l${i}_href" value="${escapeHtml(v.href || "")}" maxlength="2048" aria-label="Link" placeholder="/brands, /#faq, https://…" /></td>
    <td><select name="l${i}_show" aria-label="Show when">${whens.map((w) => option(w, w, show)).join("")}</select></td>
    <td><select name="l${i}_status" aria-label="Status">${option("published", "published", v.status || "published")}${option("draft", "draft", v.status || "published")}</select></td>
    <td><input type="number" name="l${i}_sort" value="${v.sort_order === undefined ? "" : escapeHtml(String(v.sort_order))}" step="1" style="width:5em" aria-label="Order" /></td>
    <td><input type="text" name="l${i}_allow" value="${escapeHtml(v.geo_allow || "")}" placeholder="all" style="width:8em" aria-label="Only show in" /></td>
    <td><input type="text" name="l${i}_deny" value="${escapeHtml(v.geo_deny || "")}" placeholder="none" style="width:8em" aria-label="Never show in" /></td>
  </tr>`;
}

/** The links of one header or footer override. Returns "" for targets without links. */
export async function geoOverrideLinksPanel(env, record) {
  const placements = PLACEMENTS[record.target];
  if (!placements) return "";
  const links = await repo.linksOfOverride(env, record.id);
  let i = 0; const sections = [];
  for (const placement of placements) {
    const mine = links.filter((l) => l.placement === placement);
    const rows = [...mine.map((l) => linkRow(i++, placement, l)), ...Array.from({ length: BLANK_ROWS }, () => linkRow(i++, placement, null))].join("");
    sections.push(`<h4 style="margin:16px 0 6px;">${escapeHtml(PLACEMENT_LABELS[placement] || placement)}${mine.length ? "" : ` <span style="font-weight:400;color:var(--text-dim);font-size:12px;">— no links here yet: visitors keep the default ${escapeHtml(PLACEMENT_LABELS[placement] || placement)}</span>`}</h4>
      <div style="overflow-x:auto;"><table><thead><tr><th>Label</th><th>Link</th><th>Show when</th><th>Status</th><th>Order</th><th>Only in</th><th>Never in</th></tr></thead><tbody>${rows}</tbody></table></div>`);
  }
  return `<div class="card">
    <h3 style="margin-top:0;">Links shown instead of the default</h3>
    <p style="font-size:13px;color:var(--text-dim);">Same format as <a href="/cms/nav_links">Navigation links</a>. A part that has at least one link here replaces the default links of that part for these countries; a part with none keeps the default. To remove a link, clear its label and link and save. Country boxes on a link are optional and take codes or groups such as @EU.</p>
    <form method="POST" action="/cms/geo_overrides/${Number(record.id)}/links/copy" style="margin-bottom:8px;">
      <button type="submit" class="btn btn-secondary">Copy current links</button>
      <span style="font-size:12px;color:var(--text-dim);">Fills every part that has no links yet with the links visitors see today; links you already added are kept.</span>
    </form>
    <form method="POST" action="/cms/geo_overrides/${Number(record.id)}/links">
      <input type="hidden" name="count" value="${i}" />
      ${sections.join("")}
      <div style="margin-top:16px;"><button type="submit" class="btn btn-primary">Save links</button></div>
    </form>
  </div>`;
}

/** The small "check a country" form shown above the overrides list. */
export function geoCheckForm(country = "") {
  return `<form method="GET" action="/cms/geo-check" class="card" style="display:flex;gap:8px;align-items:end;flex-wrap:wrap;">
    <div class="form-group" style="margin:0;"><label for="geoCheckCountry">Check a country</label><input id="geoCheckCountry" type="text" name="country" value="${escapeHtml(country)}" maxlength="3" placeholder="DE" style="width:6em" /></div>
    <button type="submit" class="btn btn-secondary">What do visitors from there see?</button>
  </form>`;
}

export async function renderGeoCheckPage(env, admin, country) {
  let result = null;
  if (String(country || "").trim()) { try { result = await checkCountryCard(env, country); } catch (err) { result = { ok: false, error: "The rules could not be read (has migration 0121 been applied?)." }; } }
  const table = result && result.ok
    ? (result.rows.length
      ? `<table><thead><tr><th>Part of the site</th><th>Name</th><th>Rule</th><th>For ${escapeHtml(result.country)}</th></tr></thead><tbody>${result.rows.map((r) => `<tr><td>${escapeHtml(r.group)}</td><td>${escapeHtml(r.name)}</td><td>${escapeHtml(r.rule)}</td><td><strong>${escapeHtml(STATE_LABEL[r.state] || r.state)}</strong></td></tr>`).join("")}</tbody></table>`
      : `<p class="muted">Nothing has a country rule yet, so visitors from ${escapeHtml(result.country)} see the whole site.</p>`)
    : result ? `<div class="flash flash-error">${escapeHtml(result.error)}</div>` : "";
  const body = `<h1>Check a country</h1>
    <p class="subtitle">Lummet Site · Geo overrides — lists every element that has a country rule and what a visitor from one country gets. Elements without a rule are shown to everyone and are not listed.</p>
    ${geoCheckForm(result && result.ok ? result.country : String(country || ""))}
    <div class="card">${table || `<p class="muted">Enter a two-letter country code, for example DE.</p>`}</div>
    <p><a href="/cms/geo_overrides">← Back to Geo overrides</a></p>`;
  return renderShell({ title: "Check a country", activeKey: "cms-geo_overrides", admin, bodyHtml: body, env });
}
