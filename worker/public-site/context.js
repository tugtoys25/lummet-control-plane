// =====================================================
// PUBLIC SITE — SHARED CONTEXT
// Everything the shared layout (base/header/footer) needs on EVERY
// public page: branding, navigation, footer columns, canonical base
// URL. Loaded once per request from the database, so the header and
// footer are content, not markup.
// =====================================================

import { loadSiteData } from "./data.js";
import { safeUrl, safeCssColor, initials, isExternal } from "./format.js";
import { iconSvg } from "./icons.js";
import { isLiveHref } from "./links.js";
import { normalizeBg } from "./backgrounds.js";
import { cookieSettingsLabel } from "../cookie-consent.js";
import { brandStripModels } from "./models.js";
import { loadBranding, iconLinksHtml } from "../portal-branding.js";
import { NO_GEO, filterNav, filterAnchors, allowedSlugs, applyOverrideLinks, applySettings } from "../geo-site.js";

// Column titles come from lummet_ui_strings (footer_<name>_title).
const FOOTER_COLUMNS = [
  { placement: "footer_platform", titleKey: "footer_platform_title" },
  { placement: "footer_company", titleKey: "footer_company_title" },
  { placement: "footer_legal", titleKey: "footer_legal_title" }
];

/** Decide whether a nav link should show, based on whether its destination has content. */
export function isLinkVisible(rule, { counts, hasContact }) {
  const r = (rule || "always").trim();
  if (r === "always") return true;
  if (r === "has_brands") return counts.brands > 0;
  if (r === "has_updates") return counts.updates > 0;
  if (r === "has_publications") return counts.publications > 0;
  if (r === "has_partners") return counts.partners > 0;
  if (r === "has_faq") return counts.faqs > 0;
  if (r === "has_contact") return hasContact;
  if (r.startsWith("page:")) return counts.pageSlugs.has(r.slice(5));
  if (r.startsWith("form:")) return counts.formKeys.has(r.slice(5));
  return false; // unknown rule: hide rather than guess
}

function isActive(href, path) {
  if (!href || href.startsWith("#") || href.includes("#")) return false;
  if (href === "/") return path === "/";
  return path === href || path.startsWith(`${href}/`);
}

function baseUrlFor(settings, requestUrl) {
  const configured = safeUrl(settings.canonical_url);
  if (/^https?:\/\//i.test(configured)) return configured.replace(/\/+$/, "");
  return requestUrl.origin;
}

function accentCss(settings) {
  const a = safeCssColor(settings.accent_color);
  const b = safeCssColor(settings.accent_color_secondary);
  if (!a && !b) return "";
  const decls = [a ? `--accent:${a};` : "", b ? `--accent-2:${b};` : ""].join("");
  return `:root,:root[data-theme="light"],:root[data-theme="dark"]{${decls}}`;
}

/**
 * Anchor links ("/#brands", "#faq") are only shown when the homepage really
 * has that section. Contact-dependent sections (a contact block, or a CTA that
 * points at #contact) do not count when no contact email is configured, and a
 * data-driven section that would render empty is checked by its kind.
 */
export function liveAnchors(rows, counts, hasContact) {
  const keys = new Set();
  for (const r of rows) {
    if (r.kind === "contact" && !hasContact) continue;
    if (r.kind === "cta" && r.cta_href === "#contact" && !hasContact) continue;
    if (r.kind === "brands" && !counts.brands) continue;
    if (r.kind === "updates" && !counts.updates) continue;
    if (r.kind === "insights" && !counts.publications) continue;
    if (r.kind === "partners" && !counts.partners) continue;
    if (r.kind === "faq" && !counts.faqs) continue;
    keys.add(r.section_key);
  }
  return keys;
}

function anchorOf(href) {
  const m = /^\/?#([\w-]+)$/.exec(href || "");
  return m ? m[1] : null;
}

export async function loadSite(env, url, { geo = NO_GEO } = {}) {
  // One D1 round trip for everything the layout needs (was seven parallel reads: seven chances to hit a transient error).
  const loaded = await loadSiteData(env);
  const { ui, brandRows } = loaded;
  // Geo-aware site (migration 0121): with no rule these four lines return their input untouched. Otherwise the visitor's country
  // hides restricted links, sections (and the anchors to them), pages (and the links to them), and swaps in the matching overrides.
  const settings = applySettings(geo, loaded.settings);
  const counts = geo.active ? { ...loaded.counts, pageSlugs: allowedSlugs(geo, loaded.counts.pageSlugs) } : loaded.counts;
  const links = applyOverrideLinks(geo, filterNav(geo, loaded.links));
  const anchorRows = filterAnchors(geo, loaded.anchorRows);

  const contactEmail = (settings.contact_email && settings.contact_email.trim()) || env.CONTACT_EMAIL || "";
  const hasContact = Boolean(contactEmail);
  const visibility = { counts, hasContact };
  const path = url.pathname;

  const anchors = liveAnchors(anchorRows, counts, hasContact);
  const visible = links.filter((l) => {
    if (!isLinkVisible(l.visible_when, visibility)) return false;
    const anchor = anchorOf(l.href);
    if (anchor !== null && !anchors.has(anchor)) return false;
    return isLiveHref(l.href, { counts });
  });
  const byPlacement = (p) =>
    visible
      .filter((l) => l.placement === p)
      .map((l) => ({ label: l.label, href: safeUrl(l.href) }))
      .filter((l) => l.href);

  // Links that stay visible on the desktop bar (everything else lives in the menu). Matched by destination so renaming a label never breaks it.
  const onBar = (href) => { const p = String(href || "").split(/[?#]/)[0]; return p === "/pricing" || p === "/login" || p === "/app/signup"; };
  const navMain = byPlacement("header").map((l) => ({ ...l, active: isActive(l.href, path), on_bar: onBar(l.href) }));
  const navCta = byPlacement("header_cta").map((l, i, arr) => ({ ...l, is_primary: i === arr.length - 1, on_bar: onBar(l.href) }));
  // Link columns (Platform, Company). The Legal group is shown inline in the bottom bar, as on Stripe, Amazon and Apple.
  const footerColumns = FOOTER_COLUMNS.filter((c) => c.placement !== "footer_legal")
    .map((c) => {
      const links = byPlacement(c.placement);
      return { title: ui[c.titleKey] || "", links, wide: links.length > 6 };
    })
    .filter((c) => c.links.length);
  const footerLegal = byPlacement("footer_legal");

  const brandStrip = brandStripModels(brandRows);

  // Favicons, app icons, manifest and theme colour from portal branding (Platform settings). Empty = the template keeps its own favicon.
  const iconLinks = iconLinksHtml(await loadBranding(env));

  const name = (settings.site_name && settings.site_name.trim()) || "Lummet";
  const logo = safeUrl(settings.logo_url);

  // Where "talk to us" links should go: the contact form if one is published,
  // otherwise a mailto link if an address is configured, otherwise nowhere.
  const contactUrl = counts.formKeys.has("contact") ? "/contact" : hasContact ? `mailto:${contactEmail}` : "";

  // Closing call to action in the footer (every page). Text comes from lummet_ui_strings, so it is content, not markup;
  // it is omitted until those strings exist. The demo button only appears when the demo form is published.
  const hasDemo = counts.formKeys.has("demo");
  const copyTemplate = (settings.footer_copyright && settings.footer_copyright.trim()) || "";
  const footerCopyright = copyTemplate
    ? copyTemplate.replace(/\{year\}/g, String(new Date().getUTCFullYear())).replace(/\{name\}/g, name)
    : `\u00a9 ${new Date().getUTCFullYear()} ${name}. ${ui.rights || ""}`.trim();
  const footerCta = ui.footer_cta_title && ui.footer_cta_primary
    ? {
        title: ui.footer_cta_title,
        body: ui.footer_cta_body || "",
        primary_label: ui.footer_cta_primary,
        primary_href: "/pricing",
        has_secondary: Boolean(hasDemo && ui.footer_cta_secondary),
        secondary_label: ui.footer_cta_secondary || "",
        secondary_href: "/demo"
      }
    : null;

  // Optional announcement bar above the header (settings announce_text / announce_link_text / announce_url).
  const announceText = (settings.announce_text || "").trim();
  const announceUrl = safeUrl(settings.announce_url);
  const announceLink = (settings.announce_link_text || "").trim();
  const announce = announceText
    ? { text: announceText, has_link: Boolean(announceUrl && announceLink), link_text: announceLink, url: announceUrl, external: Boolean(announceUrl && isExternal(announceUrl)) }
    : null;

  return {
    geo,
    settings,
    counts,
    ui,
    site: {
      announce,
      page_header_bg: normalizeBg(settings.page_header_background, "soft"),
      contact_url: contactUrl,
      has_contact_url: Boolean(contactUrl),
      name,
      title: (settings.site_title && settings.site_title.trim()) || name,
      description: (settings.site_description && settings.site_description.trim()) || "",
      base_url: baseUrlFor(settings, url),
      og_image: safeUrl(settings.og_image),
      logo_url: logo,
      has_logo: Boolean(logo),
      icon_links_html: iconLinks,
      initials: initials(name),
      accent_css: accentCss(settings),
      footer_copyright: footerCopyright,
      footer_note: (settings.footer_note && settings.footer_note.trim()) || "",
      footer_text: (settings.footer_text && settings.footer_text.trim()) || "",
      contact_email: contactEmail,
      has_contact: hasContact,
      year: new Date().getUTCFullYear(),
      nav_main: navMain,
      nav_cta: navCta,
      nav_mobile_all: [...navMain, ...navCta],
      brand_strip: brandStrip.items,
      brand_strip_track: brandStrip.track,
      brand_strip_dup: brandStrip.dup,
      brand_strip_seconds: brandStrip.seconds,
      has_brand_strip: brandStrip.items.length > 0,
      brand_strip_label: ui.brand_strip_label || "Powered by Lummet",
      brand_strip_aria: ui.brand_strip_aria || "Brands powered by Lummet",
      brand_strip_all: ui.brand_strip_all || "All brands",
      brand_strip_pause: ui.brand_strip_pause || "Pause scrolling brands",
      footer_cta: footerCta,
      footer_columns: footerColumns,
      has_footer_columns: footerColumns.length > 0,
      footer_legal: footerLegal,
      footer_legal_title: ui.footer_legal_title || "Legal",
      footer_top_label: ui.footer_back_to_top || "Back to top",
      cookie_settings_label: cookieSettingsLabel(env, ui)
    },
    icons: {
      menu: iconSvg("menu", { size: 22 }),
      close: iconSvg("x", { size: 22 }),
      sun: iconSvg("sun", { size: 18 }),
      moon: iconSvg("moon", { size: 18 }),
      arrow: iconSvg("arrow-right", { size: 18 }),
      external: iconSvg("external", { size: 16 }),
      calendar: iconSvg("calendar", { size: 16 }),
      clock: iconSvg("clock", { size: 16 }),
      link: iconSvg("link", { size: 16 })
    }
  };
}
