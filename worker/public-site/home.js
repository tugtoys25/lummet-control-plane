// =====================================================
// PUBLIC SITE — HOMEPAGE COMPOSITION
// The homepage is an ordered list of rows from
// lummet_homepage_sections. Each row's `kind` selects a component
// template. A section whose data source is empty is simply omitted
// (no placeholder copy, no invented numbers).
// =====================================================

import { loadHomePrimary, loadHomeSecondary, loadAdSlider, loadAdSliderOf, loadPublishedRails } from "./data.js";
import { applyRails } from "../home-rails.js";
import { renderAdSlider } from "../ad-slider.js";
import { brandModel, updateModel, publicationModel, partnerModel, featureModel, faqModel } from "./models.js";
import { sanitizeHtml } from "./sanitize.js";
import { safeUrl, isExternal, formatDate } from "./format.js";
import { heroGraphSvg } from "./hero-graph.js";
import { isLiveHref } from "./links.js";
import { plansTeaser } from "./plans-teaser.js";
import { sectionBg, heroBg } from "./backgrounds.js";
import { sectionStyleClasses } from "./section-style.js";
import { NO_GEO, filterSections, pickBanner } from "../geo-site.js";

const KINDS = new Set([
  "text", "features", "steps", "checklist", "panel", "brands", "stats",
  "updates", "insights", "partners", "faq", "cta", "contact"
]);

function groupBy(rows, key) {
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r[key])) map.set(r[key], []);
    map.get(r[key]).push(r);
  }
  return map;
}

function sectionShell(row, extra = {}) {
  const ctaHref = safeUrl(row.cta_href);
  return {
    key: row.section_key || `section-${row.id}`,
    kind: row.kind,
    [`is_${row.kind}`]: true,
    bg: row.__bg || sectionBg(row.background, null),
    style_classes: sectionStyleClasses(row),
    title: row.title,
    eyebrow: row.subtitle || "",
    body_html: sanitizeHtml(row.body || ""),
    cta_label: row.cta_label && ctaHref ? row.cta_label : "",
    cta_href: ctaHref,
    cta_external: isExternal(ctaHref),
    image_url: safeUrl(row.image_url),
    image_left: row.layout === "image_left" && Boolean(safeUrl(row.image_url)),
    image_right: row.layout === "image_right" && Boolean(safeUrl(row.image_url)),
    ...extra
  };
}

/** A secondary read (updates, insights, partners, banner, plans): if D1 hiccups it is logged and the section is left out, so the
 *  page itself still renders. The primary reads (sections, features, FAQs, brands) stay strict. */
const soft = (label, promise, fallback, ms = 4000) => {
  let timer;
  const budget = new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), ms); });
  return Promise.race([Promise.resolve(promise).catch((err) => { console.error(`homepage ${label} skipped:`, err?.message || err); return fallback; }), budget])
    .finally(() => clearTimeout(timer));
};

export async function buildHome(ctx) {
  const { env, siteCtx } = ctx;
  const { site, settings, counts, ui } = siteCtx;

  // Horizontal rails staff published start here, in parallel with the reads below (so they add no waiting). Fail-soft: if the rails
  // cannot be read the sections simply stay in the vertical list.
  const railsRead = soft("rails", loadPublishedRails(env, { includeId: ctx.previewRailId }), [], 1500);

  // Two D1 round trips in parallel (was nine separate reads). The primary rows are strict; the optional ones (latest updates,
  // insights, partners, banner) and the plans block are fail-soft: if they cannot be read the section is left out.
  const [primary, secondary, plans] = await Promise.all([
    loadHomePrimary(env, { brandLimit: 12 }),
    soft("secondary", loadHomeSecondary(env), { updates: [], publications: [], partners: [], banner: null }),
    soft("plans", plansTeaser(ctx), null, 2500)
  ]);
  const geo = siteCtx.geo || NO_GEO;
  const { features, faqs, brands } = primary;
  const rows = filterSections(geo, primary.rows); // geo-aware: sections restricted for this visitor's country are left out (their anchors and banners go with them)
  const { updates, publications, partners } = secondary;
  // The banner's slides and settings are a separate fail-soft read: without them the advertisement shows as one picture.
  // Geo-aware: if the first live banner (or every one of its slides) is hidden for this visitor's country, the next live banner takes its place.
  const noSlides = { slides: [], settings: {} };
  const bannerPick = await pickBanner(geo, secondary.banners || (secondary.banner ? [secondary.banner] : []), {
    load: (ad) => soft("ad-slider", geo.active ? loadAdSliderOf(env, ad.id) : loadAdSlider(env), noSlides, 2000),
    render: ({ ad, slides, settings }) => renderAdSlider({ ad, slides, settings, label: ad.name, country: geo.active ? geo.country : null })
  });

  const featuresByGroup = groupBy(features, "group_key");
  const faqsByGroup = groupBy(faqs, "group_key");
  const brandCards = brands.map(brandModel);
  const sections = [];

  for (const row of rows) {
    if (!KINDS.has(row.kind)) continue;
    row.__bg = sectionBg(row.background, settings.section_background);
    const group = row.feature_group || "";
    const items = (featuresByGroup.get(group) || []).map(featureModel);

    switch (row.kind) {
      case "features":
      case "steps":
      case "checklist":
        if (items.length) sections.push(sectionShell(row, { items: items.map((it, i) => ({ ...it, number: String(i + 1).padStart(2, "0") })) }));
        break;
      case "panel":
        if (row.body || items.length) sections.push(sectionShell(row, { items }));
        break;
      case "brands":
        if (brandCards.length) sections.push(sectionShell(row, { items: brandCards.slice(0, 6) }));
        break;
      case "updates":
        if (updates.length) sections.push(sectionShell(row, { items: updates.map(updateModel) }));
        break;
      case "insights":
        if (publications.length) sections.push(sectionShell(row, { items: publications.map((p) => publicationModel(p, ui)) }));
        break;
      case "partners":
        if (partners.length) sections.push(sectionShell(row, { items: partners.map(partnerModel) }));
        break;
      case "faq": {
        const list = (faqsByGroup.get(group || "general") || []).map(faqModel);
        if (list.length) sections.push(sectionShell(row, { items: list }));
        break;
      }
      case "stats": {
        const stats = [];
        const one = (n, a, b) => (n === 1 ? ui[a] : ui[b]);
        if (counts.brands) stats.push({ value: String(counts.brands), label: one(counts.brands, "stat_brand_one", "stat_brand_many") });
        if (counts.updates) stats.push({ value: String(counts.updates), label: one(counts.updates, "stat_update_one", "stat_update_many") });
        if (counts.publications) stats.push({ value: String(counts.publications), label: one(counts.publications, "stat_insight_one", "stat_insight_many") });
        const latest = formatDate(counts.latestUpdate);
        if (latest.label && ui.stat_latest) stats.push({ value: latest.label, label: ui.stat_latest, is_text: true });
        for (const st of stats) if (!st.label) st.label = "";
        if (stats.length) sections.push(sectionShell(row, { items: stats }));
        break;
      }
      case "cta":
      case "contact":
        sections.push(sectionShell(row)); // kept or dropped in the liveness pass below
        break;
      default: // text
        if (row.title || row.body) sections.push(sectionShell(row));
    }
  }

  // Liveness pass: a button whose destination has no published content (or is an
  // anchor to a section that is not on this page) is removed, not left dead.
  const present = new Set(sections.map((s) => s.key));
  for (const sec of sections) {
    if (sec.cta_label && !isLiveHref(sec.cta_href, { counts, anchors: present })) {
      sec.cta_label = "";
      sec.cta_href = "";
    }
  }
  for (let i = sections.length - 1; i >= 0; i--) {
    const sec = sections[i];
    if (sec.is_cta && !sec.cta_label) sections.splice(i, 1);
    else if (sec.is_contact && !sec.cta_label && !site.has_contact) sections.splice(i, 1);
    else if (sec.is_panel && !sec.cta_label && !sec.body_html && !(sec.items || []).length) sections.splice(i, 1);
  }
  // Plans block: built-in (not a DB row), shown only when there are plans to sell. It sits after the capabilities section,
  // otherwise before the FAQ, otherwise at the end, so the visitor meets the price right after learning what the product does.
  if (plans) {
    const block = { key: "plans", kind: "plans", is_plans: true, bg: "default", eyebrow: ui.home_plans_eyebrow || "", title: ui.home_plans_title || "", body_html: "", plans };
    let at = sections.findIndex((s) => s.key === "capabilities") + 1;
    if (at <= 0) at = sections.findIndex((s) => s.is_faq || s.is_cta);
    if (at < 0) at = sections.length;
    if (block.title) sections.splice(at, 0, block);
  }
  const liveKeys = new Set(sections.map((s) => s.key));
  // Horizontal rails (opt-in: with none, `blocks` is `sections` untouched).
  const rails = await railsRead;
  const blocks = applyRails(sections, rails, new Map(rows.map((r) => [r.section_key || `section-${r.id}`, Number(r.sort_order)])));

  const heroTitle = (settings.hero_title || "").trim();
  const hero = heroTitle
    ? {
        eyebrow: settings.hero_eyebrow || "",
        title: heroTitle,
        subtitle: settings.hero_subtitle || "",
        primary_label: settings.hero_cta_primary_label || "",
        primary_href: safeUrl(settings.hero_cta_primary_href),
        secondary_label: settings.hero_cta_secondary_label || "",
        secondary_href: safeUrl(settings.hero_cta_secondary_href),
        bg_class: heroBg(settings.hero_background) === "default" ? "" : ` bg-${heroBg(settings.hero_background)}`,
        graph_svg: heroGraphSvg(site.name, brandCards, ui),
        notes: plans ? [plans.from_note, plans.trial_note, ui.hero_note_cancel || ""].filter(Boolean) : []
      }
    : null;
  if (hero) {
    // "One platform. Many brands." -> lead "One platform." + accent "Many brands." (a single sentence has no accent).
    const parts = hero.title.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [hero.title];
    hero.title_accent = parts.length > 1 ? parts.pop().trim() : "";
    hero.title_lead = parts.join(" ").trim();
    hero.has_accent = Boolean(hero.title_accent);
    hero.has_notes = hero.notes.length > 0;
  }
  if (hero) {
    const live = (href) => isLiveHref(href, { counts, anchors: liveKeys });
    hero.has_primary = Boolean(hero.primary_label && hero.primary_href && live(hero.primary_href));
    hero.has_secondary = Boolean(hero.secondary_label && hero.secondary_href && live(hero.secondary_href));
  }

  const bannerAd = bannerPick ? { html: bannerPick.html } : null;

  const faqSection = sections.find((s) => s.is_faq);
  const previewed = ctx.previewRailId ? rails.find((r) => r.id === ctx.previewRailId) : null;
  const previewNotice = ctx.previewRailId ? (previewed ? `Staff preview: the rail “${previewed.title}” is shown as if published${previewed.keys.length ? "" : " (it has no sections yet)"}. Visitors do not see this.` : "Staff preview: that rail was not found.") : "";
  return { hero, sections: blocks, banner: bannerAd, faqItems: faqSection ? faqSection.items : [], preview_notice: previewNotice };
}
