-- Homepage rails: staff can gather homepage sections into a horizontally scrolling strip instead of stacking them down a long page.
-- Entirely opt-in and additive: with no published rail the homepage is exactly what it was. A rail only takes effect when its status
-- is "published"; its member sections then move out of the vertical list into the rail (and back if the rail is unpublished or deleted).
CREATE TABLE IF NOT EXISTS lummet_homepage_rails (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rail_key TEXT NOT NULL UNIQUE,                 -- anchor id of the rail, like a section key
  title TEXT NOT NULL,
  subtitle TEXT,
  status TEXT NOT NULL DEFAULT 'draft',          -- draft | published
  panel_width TEXT NOT NULL DEFAULT 'wide',      -- full | wide | half | third
  show_arrows TEXT NOT NULL DEFAULT 'yes',       -- yes | no
  show_chips TEXT NOT NULL DEFAULT 'yes',        -- yes | no (the row of buttons naming each panel)
  position TEXT NOT NULL DEFAULT 'first_member', -- first_member = where its first section was | by_order = by the sort order below
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

-- The sections in a rail and their order (position, lowest first). A section belongs to at most one rail.
CREATE TABLE IF NOT EXISTS lummet_homepage_rail_items (
  rail_id INTEGER NOT NULL,
  section_key TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (rail_id, section_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_lummet_rail_items_section ON lummet_homepage_rail_items(section_key);

-- Interface text for the rail controls (screen-reader labels). Editable in the staff console like every other interface string;
-- INSERT OR IGNORE so a re-run never overwrites an admin edit.
INSERT OR IGNORE INTO lummet_ui_strings (ui_key, value, group_key) VALUES
  ('rail_scroll', 'Scroll', 'layout'),
  ('rail_previous', 'Previous', 'layout'),
  ('rail_next', 'Next', 'layout'),
  ('rail_jump', 'Jump to a panel in', 'layout');
