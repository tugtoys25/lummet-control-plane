-- Geo-aware public site (foundation). Staff choose, per element, which visitor countries see it.
-- Rule shape everywhere: geo_allow = comma-separated ISO codes that may see it (empty = everyone),
-- geo_deny = codes that never see it (deny wins). Both empty = everyone (today's behaviour).
-- Additive: new nullable columns and two new tables. With nothing set, every page renders exactly as before.
ALTER TABLE lummet_nav_links ADD COLUMN geo_allow TEXT;
ALTER TABLE lummet_nav_links ADD COLUMN geo_deny TEXT;
ALTER TABLE lummet_homepage_sections ADD COLUMN geo_allow TEXT;
ALTER TABLE lummet_homepage_sections ADD COLUMN geo_deny TEXT;
ALTER TABLE lummet_pages ADD COLUMN geo_allow TEXT;
ALTER TABLE lummet_pages ADD COLUMN geo_deny TEXT;
ALTER TABLE lummet_advertisements ADD COLUMN geo_allow TEXT;
ALTER TABLE lummet_advertisements ADD COLUMN geo_deny TEXT;

-- Geo overrides: a copy of the header links / above-header bar / hero / footer shown instead of the default to visitors from
-- the chosen countries. First published match by sort_order wins. A blank text field keeps the default's value.
CREATE TABLE IF NOT EXISTS lummet_geo_overrides (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  target TEXT NOT NULL,                 -- header | announce | hero | footer
  geo_allow TEXT, geo_deny TEXT,
  status TEXT NOT NULL DEFAULT 'draft', -- draft | published
  sort_order INTEGER NOT NULL DEFAULT 0,
  hero_eyebrow TEXT, hero_title TEXT, hero_subtitle TEXT, hero_cta_primary_label TEXT, hero_cta_primary_href TEXT,
  hero_cta_secondary_label TEXT, hero_cta_secondary_href TEXT, hero_background TEXT,
  announce_text TEXT, announce_link_text TEXT, announce_url TEXT,
  footer_text TEXT, footer_copyright TEXT, footer_note TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
-- Same format as lummet_nav_links plus the override they belong to. A placement the override defines replaces the default one.
CREATE TABLE IF NOT EXISTS lummet_geo_override_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  override_id INTEGER NOT NULL,
  placement TEXT NOT NULL,              -- header | header_cta | footer_platform | footer_company | footer_legal
  label TEXT NOT NULL, href TEXT NOT NULL,
  visible_when TEXT DEFAULT 'always',
  status TEXT NOT NULL DEFAULT 'published',
  sort_order INTEGER NOT NULL DEFAULT 0,
  geo_allow TEXT, geo_deny TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_lummet_geo_override_links ON lummet_geo_override_links(override_id, placement, sort_order);
