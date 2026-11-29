-- Partner Ads, Phase 2: sites, integrations, promotable pages, banners, reserved domains, campaigns, tracking links, visits.
-- Additive and idempotent. A site refers to a control-plane tenants.id by value (one database cannot enforce a link into another).

CREATE TABLE IF NOT EXISTS adnet_sites (
  id TEXT PRIMARY KEY,
  tenant_id TEXT,
  name TEXT NOT NULL,
  host TEXT NOT NULL UNIQUE COLLATE NOCASE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'disabled')),
  owner_consent_at TEXT,
  owner_consent_note TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- One row per key version. The id is the "integration ID" a site sends; revoking a row stops that key at once.
CREATE TABLE IF NOT EXISTS adnet_site_integrations (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  key_version INTEGER NOT NULL,
  secret_enc TEXT NOT NULL,
  secret_iv TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  template_version TEXT,
  last_seen_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at TEXT,
  UNIQUE (site_id, key_version)
);
CREATE INDEX IF NOT EXISTS idx_adnet_integrations_site ON adnet_site_integrations(site_id, status);

CREATE TABLE IF NOT EXISTS adnet_site_pages (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  path TEXT NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'page' CHECK (kind IN ('page', 'post')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'hidden')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (site_id, path)
);

CREATE TABLE IF NOT EXISTS adnet_creatives (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  name TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  image_url TEXT NOT NULL,
  alt TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'hidden')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_adnet_creatives_site ON adnet_creatives(site_id, status);

CREATE TABLE IF NOT EXISTS adnet_domains (
  id TEXT PRIMARY KEY,
  hostname TEXT NOT NULL UNIQUE COLLATE NOCASE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'disabled')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS adnet_campaigns (
  id TEXT PRIMARY KEY,
  partner_id TEXT NOT NULL,
  site_id TEXT NOT NULL,
  page_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  start_at TEXT,
  end_at TEXT,
  status TEXT NOT NULL DEFAULT 'pending_approval' CHECK (status IN ('draft', 'pending_approval', 'active', 'paused', 'completed', 'rejected')),
  status_reason TEXT,
  decided_by TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_adnet_campaigns_partner ON adnet_campaigns(partner_id, created_at);
CREATE INDEX IF NOT EXISTS idx_adnet_campaigns_status ON adnet_campaigns(status, created_at);

-- domain_id is '' for a link on the site's own domain, so (campaign, kind, domain) can be unique.
CREATE TABLE IF NOT EXISTS adnet_links (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  partner_id TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  site_id TEXT NOT NULL,
  page_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('site_long', 'site_short', 'reserved')),
  domain_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (campaign_id, kind, domain_id)
);

-- One row per click that passed the eligibility check. landed_at is set once, when the destination page proves it loaded.
CREATE TABLE IF NOT EXISTS adnet_visits (
  id TEXT PRIMARY KEY,
  link_id TEXT NOT NULL,
  partner_id TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  site_id TEXT NOT NULL,
  destination_path TEXT NOT NULL,
  clicked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  landed_at TEXT,
  country TEXT,
  continent TEXT,
  referrer_host TEXT,
  device TEXT,
  ip_hash TEXT
);
CREATE INDEX IF NOT EXISTS idx_adnet_visits_campaign ON adnet_visits(campaign_id, clicked_at);
CREATE INDEX IF NOT EXISTS idx_adnet_visits_partner ON adnet_visits(partner_id, clicked_at);
CREATE INDEX IF NOT EXISTS idx_adnet_visits_site ON adnet_visits(site_id, clicked_at);

-- Replay protection for signed site-to-ads calls.
CREATE TABLE IF NOT EXISTS adnet_nonces (
  nonce TEXT PRIMARY KEY,
  seen_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_adnet_nonces_seen ON adnet_nonces(seen_at);
