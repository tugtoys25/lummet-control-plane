-- Banner slots: a banner (an advertisement) is reusable and is placed wherever staff choose: above or below the header, above the
-- footer, behind the homepage hero, above / below / behind any homepage section, on one kind of page or on an exact path.
-- One banner can have many slots; one slot shows one banner. Additive and idempotent.
CREATE TABLE IF NOT EXISTS lummet_banner_slots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ad_id INTEGER NOT NULL,
  location TEXT NOT NULL,                       -- above_header | below_header | above_footer | hero_background | section_before | section_after | section_background
  target TEXT NOT NULL DEFAULT '',              -- homepage section key for the section_* locations
  scope TEXT NOT NULL DEFAULT 'all',            -- all | home | page | insights | insight | brands | brand | updates | update | pricing | partners | trust | path
  scope_value TEXT NOT NULL DEFAULT '',         -- the path (or prefix ending in *) when scope = path
  width TEXT NOT NULL DEFAULT 'contained',      -- contained | full
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_lummet_banner_slots_ad ON lummet_banner_slots(ad_id);
CREATE INDEX IF NOT EXISTS idx_lummet_banner_slots_place ON lummet_banner_slots(location, scope);

-- The old placements homepage_hero / homepage_sidebar / homepage_footer were selectable but never drawn anywhere.
-- Such advertisements now say "slots": shown wherever their slots put them (none yet, so nothing changes on the site).
UPDATE lummet_advertisements SET placement = 'slots' WHERE placement IN ('homepage_hero', 'homepage_sidebar', 'homepage_footer');
