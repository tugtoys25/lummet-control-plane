-- Partner Ads, Phase 1 (foundation). This file belongs to ADS_DB, a database separate from LUMMET_DB. Additive and idempotent.
-- Every table uses the adnet_ prefix (lummet_partners / lummet_advertisements already exist as website content in LUMMET_DB).

CREATE TABLE IF NOT EXISTS adnet_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by TEXT
);

-- Permanent history of staff and partner actions. Never pruned: the triggers below refuse every UPDATE and DELETE.
CREATE TABLE IF NOT EXISTS adnet_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('staff', 'partner', 'system')),
  actor_id TEXT,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  old_value TEXT,
  new_value TEXT,
  reason TEXT,
  request_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_adnet_audit_entity ON adnet_audit(entity_type, entity_id, id);
CREATE INDEX IF NOT EXISTS idx_adnet_audit_at ON adnet_audit(at);

CREATE TRIGGER IF NOT EXISTS adnet_audit_no_update BEFORE UPDATE ON adnet_audit
BEGIN SELECT RAISE(ABORT, 'adnet_audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS adnet_audit_no_delete BEFORE DELETE ON adnet_audit
BEGIN SELECT RAISE(ABORT, 'adnet_audit is append-only'); END;

CREATE TABLE IF NOT EXISTS adnet_partners (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  business_name TEXT,
  country TEXT NOT NULL,
  strategy TEXT NOT NULL,
  traffic_sources TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'suspended', 'disabled')),
  status_reason TEXT,
  decided_by TEXT,
  decided_at TEXT,
  declared_accurate_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_login_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_adnet_partners_status ON adnet_partners(status, created_at);

CREATE TABLE IF NOT EXISTS adnet_channels (
  id TEXT PRIMARY KEY,
  partner_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('website', 'youtube', 'instagram', 'tiktok', 'x', 'facebook', 'telegram', 'newsletter', 'other')),
  url TEXT NOT NULL,
  audience_size INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_adnet_channels_partner ON adnet_channels(partner_id);

-- Only a SHA-256 of the session token is stored, so a copy of this table cannot be used to sign in.
CREATE TABLE IF NOT EXISTS adnet_sessions (
  token_hash TEXT PRIMARY KEY,
  partner_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TEXT NOT NULL,
  ip_hash TEXT
);
CREATE INDEX IF NOT EXISTS idx_adnet_sessions_partner ON adnet_sessions(partner_id);
CREATE INDEX IF NOT EXISTS idx_adnet_sessions_expires ON adnet_sessions(expires_at);

-- Fixed-window request counters for sign-up and sign-in (bucket = action + hashed address or hashed email).
CREATE TABLE IF NOT EXISTS adnet_throttle (
  bucket TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS adnet_notifications (
  id TEXT PRIMARY KEY,
  partner_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  read_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_adnet_notifications_partner ON adnet_notifications(partner_id, created_at);
