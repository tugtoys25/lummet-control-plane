// =====================================================
// LUMMET CMS RESOURCE CONTRACT
//
// Drives the generic /cms/:resource screens in
// views/pages/cms.js. Unlike resources.js (which proxies
// a tenant's Super API over HTTPS), every one of these
// reads/writes this control plane's OWN D1 directly via
// cms.js — there is no remote call involved.
//
// Field types understood by cms.js's form renderer:
//   text / textarea   plain string, or null if empty
//   richtext           HTML string via the same rich text
//                       editor used by the tenant CRUD screens
//   select             one of `options`
//   number             real number, or null if empty
//   resource_select    numeric id, options pulled from another
//                       CMS resource (e.g. author_id -> authors)
//   tenant_select       numeric/text id, options pulled from the
//                       tenant registry (brands.tenant_id)
// =====================================================

export const CMS_RESOURCES = {
  pages: {
    label: "Pages",
    table: "lummet_pages",
    listColumns: [
      { key: "title", label: "Title" },
      { key: "slug", label: "Slug" },
      { key: "status", label: "Status" },
      { key: "usage", label: "Banners" }
    ],
    orderBy: "title",
    fields: [
      { name: "slug", label: "Slug", type: "text", required: true, hint: "lummet.com/p/<slug>; about, security, privacy and terms are served at /<slug>" },
      { name: "title", label: "Title", type: "text", required: true },
      { name: "excerpt", label: "Excerpt", type: "textarea" },
      { name: "content", label: "Content", type: "richtext" },
      { name: "author_id", label: "Author", type: "resource_select", optionsResource: "authors" },
      { name: "header_background", label: "Header band colour", type: "select", options: ["default", "soft", "blue", "dark"], optionLabels: { default: "Default (follows the site setting)", soft: "Soft grey", blue: "Blue band", dark: "Dark band" }, default: "blue", hint: "Colour behind the page title. Blue band is pre-selected for new pages." },
      { name: "geo_allow", label: "Only show in these countries", type: "countries", hint: "Blank = everyone. Two-letter codes or groups, in bulk: DE, AT, CH or @EU @EEA @NORDIC @GCC @DACH @BENELUX. Use XX for visitors whose country is unknown." },
      { name: "geo_deny", label: "Never show in these countries", type: "countries", hint: "Always wins. With the box above blank this means “everyone except these”." },
      { name: "status", label: "Status", type: "select", options: ["draft", "published"] },
      { name: "seo_title", label: "SEO title", type: "text" },
      { name: "seo_description", label: "SEO description", type: "textarea" },
      { name: "og_image", label: "Social share image URL", type: "text", hint: "1200x630 recommended" }
    ]
  },

  authors: {
    label: "Authors",
    table: "lummet_authors",
    listColumns: [
      { key: "name", label: "Name" },
      { key: "slug", label: "Slug" },
      { key: "title", label: "Title" },
      { key: "usage", label: "Banners" }
    ],
    orderBy: "name",
    fields: [
      { name: "name", label: "Name", type: "text", required: true },
      { name: "slug", label: "Slug", type: "text", required: true },
      { name: "title", label: "Title", type: "text", hint: "e.g. Editor, Head of Partnerships" },
      { name: "bio", label: "Bio", type: "textarea" },
      { name: "avatar_url", label: "Avatar URL", type: "text" },
      { name: "social_links", label: "Social links (raw JSON)", type: "textarea", hint: '{"twitter":"https://..."}' }
    ]
  },

  brands: {
    label: "Brand profiles",
    table: "lummet_brands",
    listColumns: [
      { key: "name", label: "Name" },
      { key: "slug", label: "Slug" },
      { key: "status", label: "Status" },
      { key: "usage", label: "Banners" }
    ],
    orderBy: "sort_order, name",
    fields: [
      { name: "name", label: "Name", type: "text", required: true },
      { name: "slug", label: "Slug", type: "text", required: true },
      { name: "category", label: "Category", type: "text", hint: "e.g. iGaming & Casino Intelligence. Used for the filter on /brands" },
      { name: "tagline", label: "Tagline", type: "text" },
      { name: "description", label: "Description", type: "richtext" },
      { name: "logo_url", label: "Logo URL", type: "text" },
      { name: "website_url", label: "Website URL", type: "text" },
      { name: "tenant_id", label: "Linked tenant (optional)", type: "tenant_select" },
      { name: "status", label: "Status", type: "select", options: ["draft", "published"] },
      { name: "show_in_strip", label: "Show in the dashboard brand strip", type: "select", options: ["1", "0"], default: "1", hint: "1 = shown to customers under the header, 0 = only on /brands (staff still see it, marked Hidden)" },
      { name: "accent_color", label: "Accent colour", type: "text", hint: "#RRGGBB, e.g. #1a56db. Leave empty for an automatic colour" },
      { name: "sort_order", label: "Sort order", type: "number", default: 0 },
      { name: "seo_title", label: "SEO title", type: "text" },
      { name: "seo_description", label: "SEO description", type: "textarea" },
      { name: "og_image", label: "Social share image URL", type: "text", hint: "1200x630 recommended" }
    ]
  },

  partners: {
    label: "Partners",
    table: "lummet_partners",
    listColumns: [
      { key: "name", label: "Name" },
      { key: "partner_type", label: "Type" },
      { key: "status", label: "Status" }
    ],
    orderBy: "sort_order, name",
    fields: [
      { name: "name", label: "Name", type: "text", required: true },
      { name: "slug", label: "Slug", type: "text", required: true },
      { name: "partner_type", label: "Type", type: "select", options: ["technology", "payments", "affiliate", "media", "other"] },
      { name: "logo_url", label: "Logo URL", type: "text" },
      { name: "website_url", label: "Website URL", type: "text" },
      { name: "description", label: "Description", type: "textarea" },
      { name: "status", label: "Status", type: "select", options: ["draft", "published"] },
      { name: "sort_order", label: "Sort order", type: "number", default: 0 }
    ]
  },

  updates: {
    label: "Lummet updates",
    table: "lummet_updates",
    listColumns: [
      { key: "title", label: "Title" },
      { key: "status", label: "Status" },
      { key: "published_at", label: "Published at" },
      { key: "usage", label: "Banners" }
    ],
    orderBy: "created_at DESC",
    fields: [
      { name: "slug", label: "Slug", type: "text", required: true },
      { name: "title", label: "Title", type: "text", required: true },
      { name: "excerpt", label: "Excerpt", type: "textarea" },
      { name: "content", label: "Content", type: "richtext" },
      { name: "author_id", label: "Author", type: "resource_select", optionsResource: "authors" },
      { name: "featured_image", label: "Featured image URL", type: "text" },
      { name: "status", label: "Status", type: "select", options: ["draft", "published"] },
      { name: "published_at", label: "Published at", type: "text", hint: "ISO date, optional" },
      { name: "seo_title", label: "SEO title", type: "text" },
      { name: "seo_description", label: "SEO description", type: "textarea" },
      { name: "og_image", label: "Social share image URL", type: "text", hint: "1200x630 recommended" }
    ]
  },

  publications: {
    label: "Publications",
    table: "lummet_publications",
    listColumns: [
      { key: "title", label: "Title" },
      { key: "publication_type", label: "Type" },
      { key: "status", label: "Status" },
      { key: "usage", label: "Banners" }
    ],
    orderBy: "created_at DESC",
    fields: [
      { name: "slug", label: "Slug", type: "text", required: true },
      { name: "title", label: "Title", type: "text", required: true },
      { name: "publication_type", label: "Type", type: "select", options: ["blog", "press", "report"] },
      { name: "excerpt", label: "Excerpt", type: "textarea" },
      { name: "content", label: "Content", type: "richtext" },
      { name: "source_name", label: "Source name", type: "text", hint: "if this is a press mention" },
      { name: "source_url", label: "Source URL", type: "text" },
      { name: "author_id", label: "Author", type: "resource_select", optionsResource: "authors" },
      { name: "featured_image", label: "Featured image URL", type: "text" },
      { name: "status", label: "Status", type: "select", options: ["draft", "published"] },
      { name: "published_at", label: "Published at", type: "text", hint: "ISO date, optional" },
      { name: "seo_title", label: "SEO title", type: "text" },
      { name: "seo_description", label: "SEO description", type: "textarea" },
      { name: "og_image", label: "Social share image URL", type: "text", hint: "1200x630 recommended" }
    ]
  },

  advertisements: {
    label: "Advertisements",
    table: "lummet_advertisements",
    listColumns: [
      { key: "name", label: "Name" },
      { key: "placement", label: "Placement" },
      { key: "status", label: "Status" },
      { key: "usage", label: "Shown at" }
    ],
    orderBy: "sort_order, name",
    fields: [
      { name: "name", label: "Name", type: "text", required: true },
      { name: "placement", label: "Placement", type: "select", options: ["slots", "homepage_banner"], optionLabels: { slots: "Wherever I place it (see “Where it shows” below)", homepage_banner: "Classic: homepage, under the hero" }, hint: "Use “Wherever I place it” for a reusable banner: it can be shown above or below the header, behind the hero, around homepage sections, or on any page." },
      { name: "image_url", label: "Image URL", type: "text" },
      { name: "link_url", label: "Link URL", type: "text" },
      { name: "alt_text", label: "Alt text", type: "text" },
      { name: "status", label: "Status", type: "select", options: ["draft", "active", "paused"] },
      { name: "geo_allow", label: "Only show in these countries", type: "countries", hint: "Whole banner. Blank = everyone (each slide can have its own countries in the slider below). Two-letter codes or groups, in bulk: DE, AT, CH or @EU @EEA @NORDIC @GCC @DACH @BENELUX. Use XX for visitors whose country is unknown." },
      { name: "geo_deny", label: "Never show in these countries", type: "countries", hint: "Always wins. With the box above blank this means “everyone except these”." },
      { name: "start_date", label: "Start date", type: "text", hint: "ISO date, optional" },
      { name: "end_date", label: "End date", type: "text", hint: "ISO date, optional" },
      { name: "sort_order", label: "Sort order", type: "number", default: 0 }
    ]
  },

  homepage_sections: {
    label: "Homepage sections",
    table: "lummet_homepage_sections",
    listColumns: [
      { key: "title", label: "Title" },
      { key: "layout", label: "Layout" },
      { key: "status", label: "Status" },
      { key: "usage", label: "Rail / banners" }
    ],
    orderBy: "sort_order, title",
    fields: [
      { name: "section_key", label: "Section key", type: "text", required: true, hint: "Anchor id, e.g. brands -> /#brands. Lowercase letters, numbers, dashes" },
      { name: "kind", label: "Kind", type: "select", options: ["text", "features", "steps", "checklist", "panel", "brands", "stats", "updates", "insights", "partners", "faq", "cta", "contact"], hint: "Which component renders this section. Data-driven kinds (brands, updates, insights, partners, stats) hide themselves when there is nothing published" },
      { name: "feature_group", label: "Feature group", type: "text", hint: "For features / steps / checklist / panel: which Features group to show. For faq: which FAQ group" },
      { name: "geo_allow", label: "Only show in these countries", type: "countries", hint: "Blank = everyone. Two-letter codes or groups, in bulk: DE, AT, CH or @EU @EEA @NORDIC @GCC @DACH @BENELUX. Use XX for visitors whose country is unknown." },
      { name: "geo_deny", label: "Never show in these countries", type: "countries", hint: "Always wins. With the box above blank this means “everyone except these”." },
      { name: "background", label: "Background colour", type: "select", options: ["default", "soft", "blue", "dark"], optionLabels: { default: "Default (site setting, normally white)", soft: "Soft grey", blue: "Blue band", dark: "Dark band" }, default: "blue", hint: "Blue band is pre-selected for new sections. Existing sections keep what they have." },
      { name: "title", label: "Title", type: "text", required: true },
      { name: "subtitle", label: "Subtitle / eyebrow", type: "text" },
      { name: "body", label: "Body", type: "richtext" },
      { name: "image_url", label: "Image URL", type: "text", hint: "used when layout is image_left or image_right" },
      { name: "layout", label: "Layout", type: "select", options: ["text_only", "image_left", "image_right"] },
      { name: "heading_font", label: "Heading font", type: "select", options: ["default", "serif", "mono"], optionLabels: { default: "Default (Instrument Sans)", serif: "Serif (system serif)", mono: "Monospace (system mono)" }, default: "default", hint: "Style options below apply to this section only. Leave on Default to keep the site look." },
      { name: "body_font", label: "Body text font", type: "select", options: ["default", "serif", "mono"], optionLabels: { default: "Default (Instrument Sans)", serif: "Serif (system serif)", mono: "Monospace (system mono)" }, default: "default" },
      { name: "text_align", label: "Text alignment", type: "select", options: ["default", "center"], optionLabels: { default: "Left (default)", center: "Centred heading and intro" }, default: "default" },
      { name: "content_width", label: "Content width", type: "select", options: ["default", "narrow", "wide"], optionLabels: { default: "Standard", narrow: "Narrow (reading width)", wide: "Wide" }, default: "default" },
      { name: "spacing", label: "Vertical spacing", type: "select", options: ["default", "compact", "spacious"], optionLabels: { default: "Standard", compact: "Compact", spacious: "Spacious" }, default: "default" },
      { name: "grid_columns", label: "Cards per row (wide screens)", type: "select", options: ["default", "1", "2", "3", "4"], optionLabels: { default: "Automatic", "1": "1", "2": "2", "3": "3", "4": "4" }, default: "default", hint: "For card, step, brand, update, insight and partner sections and checklists. Phones always show one or two." },
      { name: "cta_label", label: "Button label", type: "text" },
      { name: "cta_href", label: "Button link", type: "text" },
      { name: "status", label: "Status", type: "select", options: ["draft", "published"] },
      { name: "sort_order", label: "Sort order", type: "number", hint: "lower shows first" }
    ]
  },
  geo_overrides: {
    label: "Geo overrides",
    table: "lummet_geo_overrides",
    listColumns: [
      { key: "name", label: "Name" },
      { key: "target", label: "Replaces" },
      { key: "geo_allow", label: "Shown in" },
      { key: "geo_deny", label: "Except" },
      { key: "status", label: "Status" }
    ],
    orderBy: "target, sort_order, name",
    beforeSave: "geo_override",
    fields: [
      { name: "name", label: "Name", type: "text", required: true, hint: "For staff only, e.g. “German-speaking header”" },
      { name: "target", label: "What it replaces", type: "select", options: ["header", "announce", "hero", "footer"], optionLabels: { header: "Header links (menu and buttons)", announce: "Bar above the header", hero: "Homepage hero", footer: "Footer (links and text)" }, required: true, lockAfterCreate: true, hint: "Cannot be changed after saving. One override replaces one part of the page." },
      { name: "geo_allow", label: "Show this version in", type: "countries", hint: "Required. Two-letter codes or groups, in bulk: DE, AT, CH or @EU @DACH. The first published override (lowest order) that matches the visitor wins." },
      { name: "geo_deny", label: "Except in", type: "countries", hint: "Optional. Always wins." },
      { name: "status", label: "Status", type: "select", options: ["draft", "published"], default: "draft" },
      { name: "sort_order", label: "Order", type: "number", default: 0, hint: "Lower is checked first" },
      { name: "hero_eyebrow", label: "Hero eyebrow", type: "text", forTargets: ["hero"], hint: "Blank keeps the default" },
      { name: "hero_title", label: "Hero title", type: "text", forTargets: ["hero"], hint: "Blank keeps the default" },
      { name: "hero_subtitle", label: "Hero subtitle", type: "textarea", forTargets: ["hero"] },
      { name: "hero_cta_primary_label", label: "Primary button label", type: "text", forTargets: ["hero"] },
      { name: "hero_cta_primary_href", label: "Primary button link", type: "text", forTargets: ["hero"] },
      { name: "hero_cta_secondary_label", label: "Secondary button label", type: "text", forTargets: ["hero"] },
      { name: "hero_cta_secondary_href", label: "Secondary button link", type: "text", forTargets: ["hero"] },
      { name: "hero_background", label: "Hero colour", type: "select", options: ["", "default", "soft", "blue", "dark", "indigo", "teal", "plum"], optionLabels: { "": "Keep the default", default: "Default (original look)", soft: "Soft grey", blue: "Blue band", dark: "Dark band", indigo: "Indigo", teal: "Teal", plum: "Plum" }, forTargets: ["hero"] },
      { name: "announce_text", label: "Bar text", type: "text", forTargets: ["announce"], hint: "Blank keeps the default" },
      { name: "announce_link_text", label: "Bar link label", type: "text", forTargets: ["announce"] },
      { name: "announce_url", label: "Bar link URL", type: "text", forTargets: ["announce"] },
      { name: "footer_text", label: "Footer text", type: "textarea", forTargets: ["footer"], hint: "Blank keeps the default" },
      { name: "footer_copyright", label: "Footer copyright line", type: "text", forTargets: ["footer"], hint: "Use {year} and {name}. Blank keeps the default" },
      { name: "footer_note", label: "Footer legal / company note", type: "textarea", forTargets: ["footer"] }
    ]
  },

  homepage_rails: {
    label: "Homepage rails",
    table: "lummet_homepage_rails",
    listColumns: [
      { key: "title", label: "Title" },
      { key: "panel_width", label: "Panel width" },
      { key: "status", label: "Status" },
      { key: "usage", label: "Sections" }
    ],
    orderBy: "sort_order, title",
    beforeSave: "rail",
    fields: [
      { name: "rail_key", label: "Rail key", type: "text", hidden: true },
      { name: "title", label: "Title", type: "text", required: true, hint: "Shown above the strip. The page anchor (for example /#more-to-read) is made from it automatically." },
      { name: "subtitle", label: "Subtitle / eyebrow", type: "text" },
      { name: "status", label: "Status", type: "select", options: ["draft", "published"], optionLabels: { draft: "Draft (nothing changes on the homepage)", published: "Published (its sections move into the strip)" }, default: "draft" },
      { name: "panel_width", label: "Panel width", type: "select", options: ["wide", "full", "half", "third"], optionLabels: { wide: "Wide (the next one peeks in)", full: "Full width (one section at a time)", half: "Half (two side by side on large screens)", third: "Third (three side by side on large screens)" }, default: "wide" },
      { name: "show_arrows", label: "Arrow buttons", type: "select", options: ["yes", "no"], optionLabels: { yes: "Show", no: "Hide" }, default: "yes" },
      { name: "show_chips", label: "Jump buttons (one per section)", type: "select", options: ["yes", "no"], optionLabels: { yes: "Show", no: "Hide" }, default: "yes" },
      { name: "position", label: "Where the strip sits on the page", type: "select", options: ["first_member", "by_order"], optionLabels: { first_member: "Where its first section was", by_order: "By the sort order number below" }, default: "first_member" },
      { name: "sort_order", label: "Sort order", type: "number", default: 0, hint: "Only used when the strip is placed by sort order. Sections use the same numbers: lower shows first." }
    ]
  },
  features: {
    label: "Features",
    table: "lummet_features",
    listColumns: [
      { key: "title", label: "Title" },
      { key: "group_key", label: "Group" },
      { key: "status", label: "Status" }
    ],
    orderBy: "group_key, sort_order, title",
    fields: [
      { name: "feature_key", label: "Key", type: "text", required: true, hint: "Unique, e.g. cap-monitoring" },
      { name: "group_key", label: "Group", type: "text", required: true, hint: "platform, how_it_works, capabilities, why, ai, or your own; referenced by a homepage section's Feature group" },
      { name: "icon", label: "Icon", type: "select", options: ["", "check", "plug", "sliders", "trending", "layers", "sparkles", "file-text", "search", "map-pin", "share", "activity", "eye", "message", "lock", "shield", "key", "database", "globe", "cpu", "zap", "clock", "users"] },
      { name: "title", label: "Title", type: "text", required: true },
      { name: "body", label: "Body", type: "textarea" },
      { name: "status", label: "Status", type: "select", options: ["draft", "published"] },
      { name: "sort_order", label: "Sort order", type: "number", default: 0 }
    ]
  },

  nav_links: {
    label: "Navigation links",
    table: "lummet_nav_links",
    listColumns: [
      { key: "label", label: "Label" },
      { key: "placement", label: "Placement" },
      { key: "status", label: "Status" }
    ],
    orderBy: "placement, sort_order, label",
    fields: [
      { name: "placement", label: "Placement", type: "select", options: ["header", "header_cta", "footer_platform", "footer_company", "footer_legal"], required: true },
      { name: "label", label: "Label", type: "text", required: true },
      { name: "href", label: "Link", type: "text", required: true, hint: "/brands, /#faq, https://..., mailto:..." },
      { name: "visible_when", label: "Show when", type: "select", options: ["always", "has_brands", "has_updates", "has_publications", "has_partners", "has_faq", "has_contact"], hint: "Hides the link until its destination has published content. For a page link use always and only publish the page" },
      { name: "geo_allow", label: "Only show in these countries", type: "countries", hint: "Blank = everyone. Two-letter codes or groups, in bulk: DE, AT, CH or @EU @EEA @NORDIC @GCC @DACH @BENELUX. Use XX for visitors whose country is unknown." },
      { name: "geo_deny", label: "Never show in these countries", type: "countries", hint: "Always wins. With the box above blank this means “everyone except these”." },
      { name: "status", label: "Status", type: "select", options: ["draft", "published"] },
      { name: "sort_order", label: "Sort order", type: "number", default: 0 }
    ]
  },

  faqs: {
    label: "FAQs",
    table: "lummet_faqs",
    listColumns: [
      { key: "question", label: "Question" },
      { key: "group_key", label: "Group" },
      { key: "status", label: "Status" }
    ],
    orderBy: "group_key, sort_order, id",
    fields: [
      { name: "group_key", label: "Group", type: "text", required: true, hint: "general" },
      { name: "question", label: "Question", type: "text", required: true },
      { name: "answer", label: "Answer", type: "richtext", required: true },
      { name: "status", label: "Status", type: "select", options: ["draft", "published"] },
      { name: "sort_order", label: "Sort order", type: "number", default: 0 }
    ]
  },

  forms: {
    label: "Forms",
    table: "lummet_forms",
    listColumns: [
      { key: "form_key", label: "Key" },
      { key: "title", label: "Title" },
      { key: "status", label: "Status" }
    ],
    orderBy: "form_key",
    fields: [
      { name: "form_key", label: "Key", type: "text", required: true, hint: "contact -> /contact, demo -> /demo, anything else -> /forms/<key>" },
      { name: "eyebrow", label: "Eyebrow", type: "text" },
      { name: "title", label: "Title", type: "text", required: true },
      { name: "intro", label: "Intro", type: "richtext" },
      { name: "submit_label", label: "Button label", type: "text", required: true },
      { name: "success_title", label: "Success title", type: "text", required: true },
      { name: "success_message", label: "Success message", type: "richtext", required: true },
      { name: "side_title", label: "Side panel title", type: "text", hint: "Leave side title and body empty to hide the side panel" },
      { name: "side_body", label: "Side panel body", type: "richtext" },
      { name: "status", label: "Status", type: "select", options: ["draft", "published"] },
      { name: "seo_title", label: "SEO title", type: "text" },
      { name: "seo_description", label: "SEO description", type: "textarea" },
      { name: "og_image", label: "Social share image URL", type: "text" }
    ]
  },

  form_fields: {
    label: "Form fields",
    table: "lummet_form_fields",
    listColumns: [
      { key: "form_key", label: "Form" },
      { key: "label", label: "Label" },
      { key: "type", label: "Type" },
      { key: "required", label: "Required" },
      { key: "status", label: "Status" }
    ],
    orderBy: "form_key, sort_order, id",
    fields: [
      { name: "form_key", label: "Form key", type: "text", required: true },
      { name: "field_key", label: "Field key", type: "text", required: true, hint: "Letters, numbers and underscores. name, email and message get special treatment in the Inquiries list" },
      { name: "label", label: "Label", type: "text", required: true },
      { name: "type", label: "Type", type: "select", options: ["text", "email", "tel", "url", "textarea", "select"] },
      { name: "required", label: "Required (1 = yes, 0 = no)", type: "number", default: 0 },
      { name: "placeholder", label: "Placeholder", type: "text" },
      { name: "help_text", label: "Help text", type: "text" },
      { name: "options", label: "Options (select only, one per line)", type: "textarea" },
      { name: "max_length", label: "Max length", type: "number", default: 2000 },
      { name: "status", label: "Status", type: "select", options: ["draft", "published"] },
      { name: "sort_order", label: "Sort order", type: "number", default: 0 }
    ]
  },

  aftermarket_domains: {
    label: "Domains for sale",
    table: "lummet_aftermarket_domains",
    listColumns: [
      { key: "domain", label: "Domain" },
      { key: "status", label: "Status" },
      { key: "asking_price", label: "Price" },
      { key: "source", label: "Added by" },
      { key: "verified_method", label: "Verified by" }
    ],
    orderBy: "id DESC",
    fields: [
      { name: "domain", label: "Domain", type: "text", required: true, hint: "Bare name in lower case, e.g. example.com (no https://, no www)" },
      { name: "status", label: "Status", type: "select", options: ["draft", "pending", "listed", "unlisted", "sold"], hint: "Only listed domains are public. Pending = a seller has not verified yet." },
      { name: "asking_price", label: "Asking price", type: "text", hint: "Free text, e.g. 2500 USD. Empty shows Make an offer" },
      { name: "buy_url", label: "Marketplace link (Buy now)", type: "text", hint: "https:// page of this domain at Afternic, Dan, Sedo... Empty hides the Buy now button" },
      { name: "headline", label: "Headline", type: "text" },
      { name: "description", label: "Description", type: "textarea" },
      { name: "hosted", label: "Show the for-sale page at the domain itself (1 = yes)", type: "number", default: 0, hint: "Only once the domain's DNS points at this site" },
      { name: "sort_order", label: "Sort order", type: "number", default: 0 },
      { name: "source", label: "Added by", type: "text", readOnly: true },
      { name: "owner_email", label: "Seller email (private)", type: "text", readOnly: true },
      { name: "verified_method", label: "Verified by", type: "text", readOnly: true },
      { name: "verified_at", label: "Verified at (UTC)", type: "text", readOnly: true }
    ]
  },

  listing_categories: {
    label: "Listing categories",
    table: "lummet_listing_categories",
    listColumns: [
      { key: "name", label: "Category" },
      { key: "slug", label: "Slug" },
      { key: "status", label: "Status" },
      { key: "sort_order", label: "Order" }
    ],
    orderBy: "sort_order, name",
    fields: [
      { name: "name", label: "Name", type: "text", required: true },
      { name: "slug", label: "Slug", type: "text", required: true, hint: "Lower case, letters, numbers and dashes. It is part of the address: /aftermarket/businesses/<slug>" },
      { name: "description", label: "Description", type: "textarea", hint: "Shown at the top of the category page" },
      { name: "status", label: "Status", type: "select", options: ["published", "draft"] },
      { name: "sort_order", label: "Sort order", type: "number", default: 0 }
    ]
  },

  listings: {
    label: "Businesses for sale",
    table: "lummet_listings",
    listColumns: [
      { key: "title", label: "Listing" },
      { key: "category_slug", label: "Category" },
      { key: "status", label: "Status" },
      { key: "asking_price", label: "Price" },
      { key: "source", label: "Added by" }
    ],
    orderBy: "id DESC",
    fields: [
      { name: "title", label: "Title", type: "text", required: true },
      { name: "slug", label: "Slug", type: "text", required: true, hint: "Lower case, letters, numbers and dashes. Address: /aftermarket/listings/<slug>" },
      { name: "category_slug", label: "Category slug", type: "text", hint: "One of the slugs in Listing categories" },
      { name: "status", label: "Status", type: "select", options: ["draft", "pending", "listed", "unlisted", "sold"], hint: "Only listed is public. A seller's new or edited listing waits here as pending until you set it to listed." },
      { name: "summary", label: "Summary", type: "textarea", hint: "One or two sentences, shown in lists and at the top of the page" },
      { name: "description", label: "Description", type: "textarea" },
      { name: "location", label: "Location", type: "text" },
      { name: "website_url", label: "Website", type: "text", hint: "https address of the business website. Shown under the location and clickable." },
      { name: "asking_price", label: "Asking price", type: "text", hint: "Free text, e.g. 120000 USD. Empty shows Make an offer" },
      { name: "revenue", label: "Revenue", type: "text", hint: "Free text, e.g. 40000 USD / year" },
      { name: "profit", label: "Profit", type: "text" },
      { name: "review_note", label: "Note to the seller", type: "textarea", hint: "If you decline a seller's listing (set it to unlisted or draft), write why here. It is emailed to the seller and shown in their dashboard." },
      { name: "sort_order", label: "Sort order", type: "number", default: 0 },
      { name: "source", label: "Added by", type: "text", readOnly: true },
      { name: "owner_email", label: "Seller email (private)", type: "text", readOnly: true }
    ]
  },

  listing_images: {
    label: "Listing images",
    table: "lummet_listing_images",
    supportsCreate: false,
    listColumns: [
      { key: "created_at", label: "Added (UTC)" },
      { key: "subject_kind", label: "Kind" },
      { key: "subject_id", label: "Item id" },
      { key: "caption", label: "Caption" },
      { key: "status", label: "Status" }
    ],
    orderBy: "id DESC",
    fields: [
      { name: "subject_kind", label: "Kind (domain or listing)", type: "text", readOnly: true },
      { name: "subject_id", label: "Item id", type: "text", readOnly: true },
      { name: "media_id", label: "File in the media library", type: "text", readOnly: true },
      { name: "caption", label: "Caption", type: "text" },
      { name: "status", label: "Status", type: "select", options: ["published", "hidden"], hint: "Hidden removes the image from the public page without deleting it." }
    ]
  },

  inquiries: {
    label: "Inquiries",
    table: "lummet_inquiries",
    supportsCreate: false,
    listColumns: [
      { key: "created_at", label: "Received (UTC)" },
      { key: "form_key", label: "Form" },
      { key: "subject_ref", label: "About" },
      { key: "name", label: "Name" },
      { key: "email", label: "Email" },
      { key: "summary", label: "Summary" },
      { key: "status", label: "Status" }
    ],
    orderBy: "id DESC",
    fields: [
      { name: "created_at", label: "Received (UTC)", type: "text", readOnly: true },
      { name: "form_key", label: "Form", type: "text", readOnly: true },
      { name: "subject_ref", label: "Asked about (domain or listing:slug)", type: "text", readOnly: true },
      { name: "source", label: "Came from (redirect, host, landing, form)", type: "text", readOnly: true },
      { name: "name", label: "Name", type: "text", readOnly: true },
      { name: "email", label: "Email", type: "text", readOnly: true },
      { name: "details", label: "Submission", type: "textarea", readOnly: true },
      { name: "status", label: "Status", type: "select", options: ["new", "read", "replied", "spam", "archived"] },
      { name: "admin_notes", label: "Internal notes (never shown publicly)", type: "textarea" }
    ]
  },

  ui_strings: {
    label: "Interface text",
    table: "lummet_ui_strings",
    listColumns: [
      { key: "group_key", label: "Group" },
      { key: "ui_key", label: "Key" },
      { key: "value", label: "Text" }
    ],
    orderBy: "group_key, ui_key",
    fields: [
      { name: "ui_key", label: "Key", type: "text", required: true, hint: "Referenced by the site templates. Renaming a seeded key blanks that label" },
      { name: "value", label: "Text", type: "textarea", required: true },
      { name: "group_key", label: "Group", type: "text" }
    ]
  }
};

export function getCmsResourceConfig(key) {
  return CMS_RESOURCES[key] || null;
}
