-- Partner Ads phase 25: proof that a partner site is really controlled by the people who ask to be paid on it, and an in-app feed for staff.
-- Additive: new columns with safe defaults, new tables, new indexes. Nothing is dropped or rewritten.
-- proof_token goes into a DNS TXT record, a small text file or a meta tag on the site; public_key is the identifier inside the live snippet (it is not a secret).
ALTER TABLE adnet_sites ADD COLUMN proof_token TEXT;
ALTER TABLE adnet_sites ADD COLUMN public_key TEXT;
-- The first time a proof passed, and with which method. proof_override_reason: staff approved the site without a passing proof (audited).
ALTER TABLE adnet_sites ADD COLUMN proof_verified_at TEXT;
ALTER TABLE adnet_sites ADD COLUMN proof_method TEXT;
ALTER TABLE adnet_sites ADD COLUMN proof_override_reason TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_adnet_sites_public_key ON adnet_sites(public_key) WHERE public_key IS NOT NULL;

-- The latest result per site and method.
CREATE TABLE IF NOT EXISTS adnet_site_proofs (
  site_id TEXT NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('dns_txt', 'html_file', 'meta_tag', 'snippet')),
  status TEXT NOT NULL CHECK (status IN ('passed', 'failed')),
  detail TEXT,
  checked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  passed_at TEXT,
  PRIMARY KEY (site_id, method)
);

-- Landings reported by the live snippet: a number per site, UTC day and page path. No address, browser string or visitor id is stored.
CREATE TABLE IF NOT EXISTS adnet_site_landings (
  site_id TEXT NOT NULL,
  day TEXT NOT NULL,
  path TEXT NOT NULL,
  hits INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, day, path)
);

-- Staff feed. One row per thing that happened (the id carries the thing, so a repeat is ignored). resource = the permission that may see it.
CREATE TABLE IF NOT EXISTS adnet_staff_notices (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  resource TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  link TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  emailed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_adnet_staff_notices_created ON adnet_staff_notices(created_at);
CREATE TABLE IF NOT EXISTS adnet_staff_notice_reads (
  notice_id TEXT NOT NULL,
  admin_id TEXT NOT NULL,
  read_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (notice_id, admin_id)
);
