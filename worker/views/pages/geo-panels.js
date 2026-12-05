// Staff screens of the geo-aware site: the links editor of an override (plain server-rendered forms, no script, so it stays inside the
// CSP), the "check a country" form and page. Reads go through repositories/geo-rules.js; saves through worker/geo-overrides.js.
import { renderShell, escapeHtml } from "../layout.js";
import * as repo from "../../repositories/geo-rules.js";
import { PLACEMENTS } from "../../geo-site.js";
import { PLACEMENT_LABELS, SHOW_WHEN, checkCountryCard } from "../../geo-overrides.js";

const BLANK_ROWS = 3;
const STATE_LABEL = { shown: "Shown", hidden: "Hidden", override: "Replaced by an override" };

function option(value, label, current) { return `<option value="${escapeHtml(value)}"${current === value ? " selected" : ""}>${escapeHtml(label)}</option>`; }

// One link = one card (never a table: seven narrow columns are unusable on a phone). Fields wrap: one column on a phone, up to five on a
// wide screen; every field has a visible label. Same field names as before (l<i>_placement|label|href|show|status|sort|allow|deny).
const GL_STYLE = `.gl-list{display:grid;gap:10px}.gl-row{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:0 12px;padding:12px 12px 2px;border:1px solid var(--panel-border);border-radius:var(--radius-sm,8px);background:var(--panel,transparent)}.gl-new{border-style:dashed}.gl-head{grid-column:1/-1;font-size:12px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--text-dim);margin-bottom:8px}.gl-f{min-width:0}.gl-f label{margin-bottom:4px;font-size:12px}.gl-f input,.gl-f select{margin-bottom:12px}@media(min-width:760px){.gl-w2{grid-column:span 2}}.gl-add{margin-top:10px}.gl-add>summary{cursor:pointer;font-size:13px;color:var(--text-dim);padding:6px 0}.gl-wrap{overflow-x:auto}`;

function glField(id, label, control, cls = "") { return `<div class="gl-f${cls ? ` ${cls}` : ""}"><label for="${id}">${label}</label>${control}</div>`; }

function linkRow(i, placement, l, n) {
  const v = l || {};
  const show = v.visible_when || "always";
  const whens = SHOW_WHEN.includes(show) ? SHOW_WHEN : [...SHOW_WHEN, show];
  return `<div class="gl-row${l ? "" : " gl-new"}">
    <input type="hidden" name="l${i}_placement" value="${escapeHtml(placement)}" />
    <div class="gl-head">${l ? `Link ${n}` : "New link"}</div>
    ${glField(`l${i}_label`, "Label", `<input type="text" id="l${i}_label" name="l${i}_label" value="${escapeHtml(v.label || "")}" maxlength="80" />`, "gl-w2")}
    ${glField(`l${i}_href`, "Link", `<input type="text" id="l${i}_href" name="l${i}_href" value="${escapeHtml(v.href || "")}" maxlength="2048" placeholder="/brands, /#faq, https://…" autocapitalize="none" spellcheck="false" />`, "gl-w2")}
    ${glField(`l${i}_show`, "Show when", `<select id="l${i}_show" name="l${i}_show">${whens.map((w) => option(w, w, show)).join("")}</select>`)}
    ${glField(`l${i}_status`, "Status", `<select id="l${i}_status" name="l${i}_status">${option("published", "published", v.status || "published")}${option("draft", "draft", v.status || "published")}</select>`)}
    ${glField(`l${i}_sort`, "Order", `<input type="number" id="l${i}_sort" name="l${i}_sort" value="${v.sort_order === undefined ? "" : escapeHtml(String(v.sort_order))}" step="1" inputmode="numeric" placeholder="auto" />`)}
    ${glField(`l${i}_allow`, "Only show in", `<input type="text" id="l${i}_allow" name="l${i}_allow" value="${escapeHtml(v.geo_allow || "")}" placeholder="all countries" autocapitalize="characters" spellcheck="false" />`)}
    ${glField(`l${i}_deny`, "Never show in", `<input type="text" id="l${i}_deny" name="l${i}_deny" value="${escapeHtml(v.geo_deny || "")}" placeholder="none" autocapitalize="characters" spellcheck="false" />`)}
  </div>`;
}

/** The links of one header or footer override. Returns "" for targets without links. */
export async function geoOverrideLinksPanel(env, record) {
  const placements = PLACEMENTS[record.target];
  if (!placements) return "";
  const links = await repo.linksOfOverride(env, record.id);
  let i = 0; const sections = [];
  for (const placement of placements) {
    const mine = links.filter((l) => l.placement === placement);
    const label = PLACEMENT_LABELS[placement] || placement;
    const existing = mine.map((l, k) => linkRow(i++, placement, l, k + 1)).join("");
    const blanks = Array.from({ length: BLANK_ROWS }, () => linkRow(i++, placement, null)).join("");
    sections.push(`<h4 style="margin:18px 0 6px;">${escapeHtml(label)}${mine.length ? ` <span style="font-weight:400;color:var(--text-dim);font-size:12px;">— ${mine.length} link${mine.length === 1 ? "" : "s"}</span>` : ` <span style="font-weight:400;color:var(--text-dim);font-size:12px;">— no links here yet: visitors keep the default ${escapeHtml(label)}</span>`}</h4>
      <div class="gl-list">${existing}</div>
      <details class="gl-add"${mine.length ? "" : " open"}><summary>${mine.length ? "Add more links" : "Add links"}</summary><div class="gl-list" style="margin-top:6px;">${blanks}</div></details>`);
  }
  return `<div class="card">
    <style>${GL_STYLE}</style>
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
      ? `<div class="gl-wrap" style="overflow-x:auto;"><table><thead><tr><th>Part of the site</th><th>Name</th><th>Rule</th><th>For ${escapeHtml(result.country)}</th></tr></thead><tbody>${result.rows.map((r) => `<tr><td>${escapeHtml(r.group)}</td><td>${escapeHtml(r.name)}</td><td>${escapeHtml(r.rule)}</td><td><strong>${escapeHtml(STATE_LABEL[r.state] || r.state)}</strong></td></tr>`).join("")}</tbody></table></div>`
      : `<p class="muted">Nothing has a country rule yet, so visitors from ${escapeHtml(result.country)} see the whole site.</p>`)
    : result ? `<div class="flash flash-error">${escapeHtml(result.error)}</div>` : "";
  const body = `<h1>Check a country</h1>
    <p class="subtitle">Lummet Site · Geo overrides — lists every element that has a country rule and what a visitor from one country gets. Elements without a rule are shown to everyone and are not listed.</p>
    ${geoCheckForm(result && result.ok ? result.country : String(country || ""))}
    <div class="card">${table || `<p class="muted">Enter a two-letter country code, for example DE.</p>`}</div>
    <p><a href="/cms/geo_overrides">← Back to Geo overrides</a></p>`;
  return renderShell({ title: "Check a country", activeKey: "cms-geo_overrides", admin, bodyHtml: body, env });
}
