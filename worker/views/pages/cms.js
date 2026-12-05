// =====================================================
// LUMMET CMS ADMIN SCREENS
// Generic list/create/edit screens for lummet.com's own
// content, driven by cms-resources.js and backed directly
// by this control plane's D1 (via cms.js) — no tenant HTTP
// call involved, unlike views/pages/crud.js.
// =====================================================

import { renderShell, escapeHtml } from "../layout.js";
import { renderRichTextField } from "./crud.js";
import {
  listCmsRecords,
  getCmsRecord,
  createCmsRecord,
  updateCmsRecord,
  deleteCmsRecord,
  getSiteSettings,
  setSiteSettings,
  SITE_SETTING_KEYS
} from "../../cms.js";
import { getCmsResourceConfig } from "../../cms-resources.js";
import { ruleOf, describeRule, GROUPS } from "../../geo-rules.js";
import { nonceToken } from "../../csp.js";
import * as publicSiteRepo from "../../repositories/public-site.js";
import * as marketImages from "../../aftermarket-images.js";
import { adSliderPanel } from "./ad-slider-panel.js";
import { adSlotsPanel, sectionBannersPanel, pageBannersPanel } from "./banner-slots-panels.js";
import { hasPageBanners } from "../../banner-slots.js";
import { railItemsPanel, sectionRailPanel } from "./rail-panels.js";
import { geoOverrideLinksPanel, geoCheckForm } from "./geo-panels.js";

// The two lists whose items can carry images (uploaded here by staff, or by the seller in the portal).
const IMAGE_KINDS = { listings: "listing", aftermarket_domains: "domain" };

/** Images card for a listing or domain: thumbnails with Make cover / Delete, and an upload form. Plain forms, no script. */
async function imagesPanel(env, resourceKey, id) {
  const kind = IMAGE_KINDS[resourceKey];
  if (!kind || !id) return "";
  const rows = await publicSiteRepo.listImages(env, kind, Number(id));
  const max = marketImages.MAX_IMAGES[kind];
  const base = `/cms/market-images/${kind}/${Number(id)}`;
  const items = rows.map((r, n) => {
    const i = marketImages.toPublic(r);
    return `<li style="display:flex;flex-direction:column;gap:6px;width:160px;">
      <a href="${escapeHtml(i.url)}" target="_blank" rel="noopener"><img src="${escapeHtml(i.url)}" alt="${escapeHtml(i.alt)}" style="width:160px;height:120px;object-fit:cover;border-radius:6px;"></a>
      <span class="muted">${n === 0 ? "Cover · " : ""}${r.status === "hidden" ? "Hidden" : "Published"}</span>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        ${n > 0 ? `<form method="POST" action="${base}/${Number(r.id)}/cover"><button class="btn btn-secondary" type="submit">Make cover</button></form>` : ""}
        <form method="POST" action="${base}/${Number(r.id)}/delete" data-confirm="Delete this image?"><button class="btn btn-danger" type="submit">Delete</button></form>
      </div></li>`;
  }).join("");
  const room = max === 1 || rows.length < max;
  return `<div class="card" style="margin-top:16px;"><h2>${max === 1 ? "Cover image" : "Images and screenshots"}</h2>
    ${rows.length ? `<ul style="list-style:none;margin:0 0 16px;padding:0;display:flex;flex-wrap:wrap;gap:12px;">${items}</ul>` : `<p class="muted">No images yet.</p>`}
    ${room ? `<form method="POST" action="${base}" enctype="multipart/form-data">
      <div class="form-group"><label for="mi-file">${max === 1 ? "Upload a cover image (replaces the current one)" : `Add an image (${rows.length} of ${max})`}</label><input type="file" id="mi-file" name="file" accept="image/png,image/jpeg,image/webp" required></div>
      <div class="form-group"><label for="mi-cap">Description of the image (optional)</label><input type="text" id="mi-cap" name="caption" maxlength="120"></div>
      <button class="btn btn-primary" type="submit">Upload</button> <span class="muted">PNG, JPEG or WebP, up to 5 MB.</span></form>` : `<p class="muted">The maximum of ${max} images is reached.</p>`}
  </div>`;
}

function activeKeyFor(resourceKey) {
  return `cms-${resourceKey}`;
}

function flashHtml(flash) {
  if (!flash) return "";
  return `<div class="flash flash-${flash.type === "error" ? "error" : "success"}">${escapeHtml(flash.message)}</div>`;
}

// -----------------------------------------------------
// LIST
// -----------------------------------------------------

export async function renderCmsList(env, admin, resourceKey, flash) {
  const config = getCmsResourceConfig(resourceKey);
  const activeKey = activeKeyFor(resourceKey);
  if (!config) return renderShell({ title: "Not found", activeKey, admin, bodyHtml: `<h1>Not found</h1>`, env });

  const result = await listCmsRecords(env, resourceKey);
  const rows = result.ok ? result.data : [];

  const headerCells = config.listColumns.map((c) => `<th>${escapeHtml(c.label)}</th>`).join("");
  const bodyRows = rows.length
    ? rows
        .map((row) => {
          const cells = config.listColumns
            .map((c) => `<td>${escapeHtml(String(row[c.key] ?? ""))}</td>`)
            .join("");
          return `<tr>
            ${cells}
            <td style="white-space:nowrap;">
              <a class="btn btn-secondary btn-small" href="/cms/${resourceKey}/${row.id}/edit">Edit</a>
              <button type="button" class="btn btn-secondary btn-small" data-cms-delete="${row.id}">Delete</button>
            </td>
          </tr>`;
        })
        .join("")
    : `<tr><td colspan="${config.listColumns.length + 1}" class="empty">No ${escapeHtml(config.label.toLowerCase())} yet.</td></tr>`;

  const body = `
    <h1>${escapeHtml(config.label)}</h1>
    <p class="subtitle">Lummet Site · ${escapeHtml(config.label)} — content shown on lummet.com itself.</p>
    ${flashHtml(flash)}
    ${resourceKey === "geo_overrides" ? geoCheckForm() : ""}
    <div class="card">
      ${config.supportsCreate === false ? "" : `<div style="display:flex;justify-content:flex-end;margin-bottom:12px;">
        <a class="btn btn-primary" href="/cms/${resourceKey}/new">+ New ${escapeHtml(config.label.replace(/s$/, ""))}</a>
      </div>`}
      <table>
        <thead><tr>${headerCells}<th></th></tr></thead>
        <tbody>${bodyRows}</tbody>
      </table>
    </div>
    <script nonce="${nonceToken()}">
      document.body.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-cms-delete]");
        if (!btn) return;
        if (!confirm("Delete this? This cannot be undone.")) return;
        fetch("/cms/${resourceKey}/" + btn.dataset.cmsDelete + "/delete", { method: "POST" })
          .then((r) => r.json())
          .then((data) => {
            if (data.success) location.reload();
            else alert("Could not delete: " + (data.error || "unknown error"));
          });
      });
    </script>`;

  return renderShell({ title: config.label, activeKey, admin, bodyHtml: body, env });
}

// -----------------------------------------------------
// FORM (create/edit)
// -----------------------------------------------------

async function loadOptionsFor(env, field) {
  if (field.type === "resource_select") {
    const result = await listCmsRecords(env, field.optionsResource);
    const idKey = "id";
    const labelKey = field.optionsResource === "authors" ? "name" : "title";
    return (result.ok ? result.data : []).map((r) => ({ value: r[idKey], label: r[labelKey] || `#${r[idKey]}` }));
  }
  if (field.type === "tenant_select") {
    const result = await env.LUMMET_DB.prepare(`SELECT id, name FROM tenants ORDER BY name`).all();
    return (result.results || []).map((t) => ({ value: t.id, label: t.name }));
  }
  return [];
}

function renderField(field, value, options) {
  const val = value === undefined || value === null ? "" : value;

  if (field.readOnly) {
    const rows = field.type === "textarea" ? Math.min(14, Math.max(4, String(val).split("\n").length + 1)) : 1;
    return `<label>${escapeHtml(field.label)}</label>` +
      (field.type === "textarea"
        ? `<textarea rows="${rows}" readonly>${escapeHtml(val)}</textarea>`
        : `<input type="text" value="${escapeHtml(val)}" readonly />`);
  }

  if (field.type === "textarea") {
    return `<label>${escapeHtml(field.label)}${field.hint ? ` <span style="color:var(--text-dim);font-weight:400;">— ${escapeHtml(field.hint)}</span>` : ""}</label>
      <textarea name="${field.name}" rows="4">${escapeHtml(val)}</textarea>`;
  }

  if (field.type === "richtext") {
    return renderRichTextField(field, val || "");
  }

  if (field.type === "countries") {
    // Bulk country codes: commas, spaces or new lines; groups such as @EU are expanded when saved.
    return `<label>${escapeHtml(field.label)}${field.hint ? ` <span style="color:var(--text-dim);font-weight:400;">— ${escapeHtml(field.hint)}</span>` : ""}</label>
      <textarea name="${field.name}" rows="2" placeholder="DE, AT, @EU" spellcheck="false" autocapitalize="characters">${escapeHtml(String(val).split(",").join(", "))}</textarea>`;
  }

  if (field.type === "select") {
    const current = val === "" && field.default !== undefined ? String(field.default) : String(val);
    const opts = (field.options || [])
      .map((o) => `<option value="${escapeHtml(o)}" ${current === o ? "selected" : ""}>${escapeHtml((field.optionLabels && field.optionLabels[o]) || o)}</option>`)
      .join("");
    return `<label>${escapeHtml(field.label)}${field.hint ? ` <span style="color:var(--text-dim);font-weight:400;">— ${escapeHtml(field.hint)}</span>` : ""}</label><select name="${field.name}">${opts}</select>`;
  }

  if (field.type === "number") {
    return `<label>${escapeHtml(field.label)}</label><input type="number" name="${field.name}" value="${escapeHtml(String(val))}" step="1" />`;
  }

  if (field.type === "resource_select" || field.type === "tenant_select") {
    const opts = [`<option value="">— none —</option>`]
      .concat(
        (options || []).map(
          (o) => `<option value="${escapeHtml(String(o.value))}" ${String(val) === String(o.value) ? "selected" : ""}>${escapeHtml(o.label)}</option>`
        )
      )
      .join("");
    return `<label>${escapeHtml(field.label)}</label><select name="${field.name}">${opts}</select>`;
  }

  // text (default)
  return `<label>${escapeHtml(field.label)}${field.hint ? ` <span style="color:var(--text-dim);font-weight:400;">— ${escapeHtml(field.hint)}</span>` : ""}</label>
    <input type="text" name="${field.name}" value="${escapeHtml(val)}" ${field.required ? "required" : ""} />`;
}

// New geo override: the replacement fields of every target are on the form from the start and the target choice shows the right ones
// (so a hero override can be created in one go). Without script every group stays visible; the server clears the other targets' fields.
const GEO_TARGET_SCRIPT = `(function(){var sel=document.querySelector('select[name="target"]');if(!sel)return;var boxes=document.querySelectorAll('[data-for-targets]');function apply(){var t=sel.value;boxes.forEach(function(b){b.style.display=(' '+b.getAttribute('data-for-targets')+' ').indexOf(' '+t+' ')<0?'none':'';});}sel.addEventListener('change',apply);apply();})();`;

/** `prefill` (geo overrides only): what the person typed, shown again after a refused save instead of an empty form. */
export async function renderCmsForm(env, admin, resourceKey, id, formError, flash = null, prefill = null) {
  const config = getCmsResourceConfig(resourceKey);
  const activeKey = activeKeyFor(resourceKey);
  if (!config) return renderShell({ title: "Not found", activeKey, admin, bodyHtml: `<h1>Not found</h1>`, env });

  let record = {};
  if (id) {
    const result = await getCmsRecord(env, resourceKey, id);
    if (!result.ok) {
      return renderShell({ title: config.label, activeKey, admin, bodyHtml: `<h1>${escapeHtml(config.label)}</h1><div class="flash flash-error">Not found.</div>`, env });
    }
    record = result.data;
  }
  if (resourceKey === "geo_overrides" && prefill && typeof prefill === "object") {
    record = { ...record };
    for (const f of config.fields) if (!(id && f.lockAfterCreate) && f.name in prefill) record[f.name] = prefill[f.name];
  }
  const geoNew = resourceKey === "geo_overrides" && !id;

  const optionFields = config.fields.filter((f) => f.type === "resource_select" || f.type === "tenant_select");
  const optionsByField = {};
  for (const f of optionFields) optionsByField[f.name] = await loadOptionsFor(env, f);

  // Fields that belong to one target (a geo override's hero / bar / footer text) show only for that target; a locked field (the target)
  // is shown as text after creation and sent along as a hidden value (the server keeps the stored one).
  const fieldsHtml = config.fields
    .filter((f) => !f.hidden && (!f.forTargets || geoNew || (record.target && f.forTargets.includes(record.target))))
    .map((f) => (f.lockAfterCreate && id
      ? `<div class="form-group">${renderField({ ...f, readOnly: true, type: "text" }, (f.optionLabels && f.optionLabels[record[f.name]]) || record[f.name], undefined)}<input type="hidden" name="${f.name}" value="${escapeHtml(String(record[f.name] ?? ""))}" /></div>`
      : `<div class="form-group"${geoNew && f.forTargets ? ` data-for-targets="${f.forTargets.join(" ")}"` : ""}>${renderField(f, record[f.name], optionsByField[f.name])}</div>`))
    .join("");

  const body = `
    <h1>${id ? "Edit" : "New"} ${escapeHtml(config.label.replace(/s$/, ""))}</h1>
    <p class="subtitle">Lummet Site · ${escapeHtml(config.label)}</p>
    ${flashHtml(flash)}
    ${formError ? `<div class="flash flash-error">${escapeHtml(formError)}</div>` : ""}
    <form method="POST" action="/cms/${resourceKey}/${id ? id + "/edit" : "new"}" class="card">
      ${fieldsHtml}
      <div style="display:flex;gap:8px;margin-top:16px;">
        <button type="submit" class="btn btn-primary">${id ? "Save changes" : "Create"}</button>
        <a class="btn btn-secondary" href="/cms/${resourceKey}">Cancel</a>
      </div>
    </form>
    ${id && resourceKey === "geo_overrides" ? await geoOverrideLinksPanel(env, record) : ""}
    ${geoNew ? `<script nonce="${nonceToken()}">${GEO_TARGET_SCRIPT}</script><p class="muted">Header and footer links are added after saving: open the override and use “Links shown instead of the default”.</p>` : ""}
    ${id && resourceKey === "advertisements" ? await adSliderPanel(env, record) : ""}
    ${id && resourceKey === "advertisements" ? await adSlotsPanel(env, record) : ""}
    ${id && resourceKey === "homepage_sections" ? await sectionBannersPanel(env, record) : ""}
    ${id && resourceKey === "homepage_sections" ? await sectionRailPanel(env, record) : ""}
    ${id && resourceKey === "homepage_rails" ? await railItemsPanel(env, record) : ""}
    ${id && hasPageBanners(resourceKey) ? await pageBannersPanel(env, resourceKey, record) : ""}
    ${id && resourceKey === "homepage_rails" ? await sectionBannersPanel(env, { id: record.id, section_key: record.rail_key }, { postBase: "/cms/homepage_rails", noun: "rail" }) : ""}
    ${id ? await imagesPanel(env, resourceKey, id) : `${IMAGE_KINDS[resourceKey] ? `<p class="muted">Save first, then open the item to add images.</p>` : resourceKey === "advertisements" ? `<p class="muted">Save first, then open the advertisement to build its slider.</p>` : resourceKey === "homepage_sections" ? `<p class="muted">Save first, then open the section to place banners above, below or behind it, or to put it in a horizontal rail.</p>` : resourceKey === "homepage_rails" ? `<p class="muted">Save first, then open the rail to choose its sections and place banners around it.</p>` : ""}`}`;

  return renderShell({ title: `${id ? "Edit" : "New"} ${config.label}`, activeKey, admin, bodyHtml: body, env });
}

export async function submitCmsCreate(env, resourceKey, form) {
  return createCmsRecord(env, resourceKey, form);
}

export async function submitCmsUpdate(env, resourceKey, id, form) {
  return updateCmsRecord(env, resourceKey, id, form);
}

export async function submitCmsDelete(env, resourceKey, id) {
  return deleteCmsRecord(env, resourceKey, id);
}

// -----------------------------------------------------
// SITE SETTINGS (homepage editable copy)
// -----------------------------------------------------

const SETTING_LABELS = {
  site_name: "Site name",
  site_title: "Homepage <title>",
  site_description: "Default meta description",
  canonical_url: "Canonical site URL",
  og_image: "Default social share image URL",
  brands_title: "/brands page title",
  brands_intro: "/brands page intro",
  updates_title: "/updates page title",
  updates_intro: "/updates page intro",
  insights_title: "/insights page title",
  insights_intro: "/insights page intro",
  inquiry_rate_limit_per_hour: "Form submissions allowed per visitor per hour",
  partners_title: "/partners page title",
  partners_intro: "/partners page intro",
  logo_url: "Logo image URL",
  accent_color: "Primary accent color",
  accent_color_secondary: "Secondary accent color",
  section_background: "Default section background",
  page_header_background: "Page header band",
  hero_background: "Homepage hero colour",
  hero_eyebrow: "Hero eyebrow text",
  hero_title: "Hero title",
  hero_subtitle: "Hero subtitle",
  hero_cta_primary_label: "Primary CTA label",
  hero_cta_primary_href: "Primary CTA link",
  hero_cta_secondary_label: "Secondary CTA label",
  hero_cta_secondary_href: "Secondary CTA link",
  hero_geo_allow: "Hero: only show in these countries",
  hero_geo_deny: "Hero: never show in these countries",
  announce_geo_allow: "Announcement bar: only show in these countries",
  announce_geo_deny: "Announcement bar: never show in these countries",
  announce_text: "Announcement bar text",
  announce_link_text: "Announcement bar link label",
  announce_url: "Announcement bar link URL",
  contact_email: "Contact email",
  footer_text: "Footer text",
  footer_copyright: "Footer copyright line",
  footer_note: "Footer legal / company note"
};

const SETTING_HINTS = {
  footer_copyright: "Bottom bar copyright line. Use {year} and {name} as placeholders, e.g. \"© {year} {name}. All rights reserved.\" Blank uses the default.",
  footer_note: "Optional extra line under the bottom bar, e.g. the registered company name, registration number and address. Plain text; blank hides it.",
  site_name: 'Shown next to the logo, e.g. "Lummet". Leave blank to keep "Lummet".',
  canonical_url: "Full origin used for canonical links, Open Graph URLs and the sitemap, e.g. https://lummet.com. Blank uses the address the visitor arrived on.",
  contact_email: "Shown in the footer and the Get in Touch section. If blank, the CONTACT_EMAIL Worker variable is used; if neither is set, contact blocks are hidden.",
  logo_url: "Shown in the header instead of the dot icon. Leave blank to use the default mark.",
  accent_color: "Hex color, e.g. #1a56db. Leave blank for the default blue.",
  accent_color_secondary: "Optional second accent colour. The standard theme does not use it yet.",
  section_background: "Used by homepage sections whose own Background is left on Default. Normally white; pick Blue band to make every such section blue.",
  page_header_background: "Colour behind the title on inner pages (brands, updates, insights, partners, pricing, forms) and on pages left on Default. Soft grey is the original look.",
  hero_background: "Colour behind the big title on the homepage. Default keeps the original look. Soft, Blue and Dark match the section bands; Indigo, Teal and Plum are hero-only. Text and buttons switch to light automatically on dark colours.",
  announce_text: "Solid blue bar above the header on every public page. Leave blank to hide it.",
  announce_url: "Optional. Shown as a link after the text when the link label is also filled in.",
  hero_geo_allow: "Blank = everyone. Only visitors from these countries see the hero. Two-letter codes or groups, in bulk (commas, spaces or new lines).",
  hero_geo_deny: "Always wins. With the box above blank this means “everyone except these”. To show different hero text to some countries instead of hiding it, use Geo overrides.",
  announce_geo_allow: "Blank = everyone. Only visitors from these countries see the bar above the header. Two-letter codes or groups, in bulk.",
  announce_geo_deny: "Always wins. With the box above blank this means “everyone except these”. To show a different bar to some countries instead of hiding it, use Geo overrides."
};

/** Country rule boxes of the hero and the bar above the header: same behaviour as the other country boxes, with a hint, examples, the
 *  list of groups and a plain-words summary of what the saved rule does today. */
const GEO_RULE_KEYS = new Set(["hero_geo_allow", "hero_geo_deny", "announce_geo_allow", "announce_geo_deny"]);
export const geoGroupsLegend = () => `Groups: ${Object.keys(GROUPS).map((g) => `@${g}`).join(" ")}. Use XX for visitors whose country is unknown.`;
export function geoRuleField(key, settings) {
  const prefix = key.startsWith("hero") ? "hero" : "announce";
  const isDeny = key.endsWith("_deny");
  const now = describeRule(ruleOf(settings[`${prefix}_geo_allow`], settings[`${prefix}_geo_deny`]));
  return `<div class="form-group">
    <label for="${key}">${escapeHtml(SETTING_LABELS[key] || key)} <span style="color:var(--text-dim);font-weight:400;">— ${escapeHtml(SETTING_HINTS[key] || "")}</span></label>
    <textarea id="${key}" name="${key}" rows="2" placeholder="${isDeny ? "RU, @GCC" : "DE, AT, @DACH"}" spellcheck="false" autocapitalize="characters" aria-describedby="${key}_help">${escapeHtml(String(settings[key] || "").split(",").filter(Boolean).join(", "))}</textarea>
    <small id="${key}_help" style="display:block;color:var(--text-dim);margin-top:4px;">${isDeny ? `Saved rule today: <strong>${escapeHtml(now)}</strong>. ` : ""}${escapeHtml(geoGroupsLegend())}${isDeny ? ` <a href="/cms/geo-check">Check a country</a> · <a href="/cms/geo_overrides">Geo overrides</a>` : ""}</small>
  </div>`;
}

const BAND_LABELS = { default: "White (no band)", soft: "Soft grey", blue: "Blue band", dark: "Dark band", indigo: "Indigo", teal: "Teal", plum: "Plum" };
const HERO_LABELS = { ...BAND_LABELS, default: "Default (original look)" };
const SETTING_SELECTS = {
  section_background: { options: ["default", "soft", "blue", "dark"], blank: "default" },
  page_header_background: { options: ["soft", "default", "blue", "dark"], blank: "soft" },
  hero_background: { options: ["default", "soft", "blue", "dark", "indigo", "teal", "plum"], blank: "default", labels: HERO_LABELS }
};

function settingInput(key, settings) {
  const sel = SETTING_SELECTS[key];
  const value = settings[key] || "";
  if (sel) {
    const current = value || sel.blank;
    const opts = sel.options.map((o) => `<option value="${o}" ${current === o ? "selected" : ""}>${escapeHtml((sel.labels || BAND_LABELS)[o])}</option>`).join("");
    return `<select name="${key}">${opts}</select>`;
  }
  return `<input type="text" name="${key}" value="${escapeHtml(value)}" />`;
}

export async function renderSiteSettingsPage(env, admin, flash) {
  const activeKey = "cms-site-settings";
  const settings = await getSiteSettings(env);

  const fieldsHtml = SITE_SETTING_KEYS.map((key) => {
    const isLong = ["hero_subtitle", "footer_text", "footer_note", "site_description", "brands_intro", "updates_intro", "insights_intro", "partners_intro"].includes(key);
    const hint = SETTING_HINTS[key];
    return `<div class="form-group">
      <label>${escapeHtml(SETTING_LABELS[key] || key)}${hint ? ` <span style="color:var(--text-dim);font-weight:400;">— ${escapeHtml(hint)}</span>` : ""}</label>
      ${isLong
        ? `<textarea name="${key}" rows="3">${escapeHtml(settings[key] || "")}</textarea>`
        : `<input type="text" name="${key}" value="${escapeHtml(settings[key] || "")}" />`}
    </div>`;
  }).join("");

  const body = `
    <h1>Homepage &amp; site settings</h1>
    <p class="subtitle">Lummet Site · Site settings — edits the branding and copy shown on lummet.com's public site. Leave a field blank to hide that piece of copy. Changes appear within about a minute (edge cache).</p>
    ${flashHtml(flash)}
    <form method="POST" action="/cms/settings" class="card">
      <h3 style="margin-top:0;">Branding</h3>
      ${["site_name", "logo_url", "accent_color", "accent_color_secondary", "section_background", "page_header_background", "hero_background"].map((key) => {
        const hint = SETTING_HINTS[key];
        return `<div class="form-group">
          <label>${escapeHtml(SETTING_LABELS[key] || key)}${hint ? ` <span style="color:var(--text-dim);font-weight:400;">— ${escapeHtml(hint)}</span>` : ""}</label>
          ${settingInput(key, settings)}
        </div>`;
      }).join("")}
      <h3>Homepage copy</h3>
      ${SITE_SETTING_KEYS.filter((k) => !["site_name", "logo_url", "accent_color", "accent_color_secondary", "section_background", "page_header_background", "hero_background"].includes(k))
        .map((key) => {
          if (GEO_RULE_KEYS.has(key)) return geoRuleField(key, settings);
          const isLong = ["hero_subtitle", "footer_text", "footer_note", "site_description", "brands_intro", "updates_intro", "insights_intro", "partners_intro"].includes(key);
          const hint = SETTING_HINTS[key];
          return `<div class="form-group">
            <label>${escapeHtml(SETTING_LABELS[key] || key)}${hint ? ` <span style="color:var(--text-dim);font-weight:400;">— ${escapeHtml(hint)}</span>` : ""}</label>
            ${isLong
              ? `<textarea name="${key}" rows="3">${escapeHtml(settings[key] || "")}</textarea>`
              : `<input type="text" name="${key}" value="${escapeHtml(settings[key] || "")}" />`}
          </div>`;
        }).join("")}
      <div style="display:flex;gap:8px;margin-top:16px;">
        <button type="submit" class="btn btn-primary">Save</button>
        <a class="btn btn-secondary" href="/" target="_blank" rel="noopener">Preview homepage</a>
      </div>
    </form>
    <div class="card">
      <h3 style="margin-top:0;">Want more homepage sections?</h3>
      <p style="font-size:13px;color:var(--text-dim);">Add, reorder, and publish extra homepage blocks (a text block, an image-and-text block, or a card row) from <a href="/cms/homepage_sections">Homepage sections</a> — no code changes needed. Each standalone page's own body content (from <a href="/cms/pages">Pages</a>) already supports full rich text/HTML for however that page needs to be laid out.</p>
    </div>`;

  return renderShell({ title: "Homepage settings", activeKey, admin, bodyHtml: body, env });
}

export async function submitSiteSettings(env, form) {
  return setSiteSettings(env, form);
}
