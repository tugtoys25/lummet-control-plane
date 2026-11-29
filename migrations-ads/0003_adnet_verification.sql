-- Partner Ads, Phase 3: visit verification, geography rules, blocked networks. No money here: a visit that passes every step ends as
-- 'qualified'. Phase 4 takes qualified visits into holds and earnings. Applied once by wrangler's migration tracking.

ALTER TABLE adnet_visits ADD COLUMN status TEXT NOT NULL DEFAULT 'new';          -- new, landed, rejected, in_review, qualified, abandoned
ALTER TABLE adnet_visits ADD COLUMN reason TEXT;                                  -- why it was rejected / abandoned (stable code)
ALTER TABLE adnet_visits ADD COLUMN flags TEXT;                                   -- comma-separated risk flags
ALTER TABLE adnet_visits ADD COLUMN asn INTEGER;
ALTER TABLE adnet_visits ADD COLUMN bot_score INTEGER;
ALTER TABLE adnet_visits ADD COLUMN signals TEXT;                                 -- comma-separated click-time signals: automation, prefetch, tor, verified_bot
ALTER TABLE adnet_visits ADD COLUMN load_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE adnet_visits ADD COLUMN visible_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE adnet_visits ADD COLUMN scroll_pct INTEGER NOT NULL DEFAULT 0;
ALTER TABLE adnet_visits ADD COLUMN interactions INTEGER NOT NULL DEFAULT 0;
ALTER TABLE adnet_visits ADD COLUMN pages INTEGER NOT NULL DEFAULT 0;
ALTER TABLE adnet_visits ADD COLUMN load_ip_hash TEXT;
ALTER TABLE adnet_visits ADD COLUMN verified_at TEXT;
ALTER TABLE adnet_visits ADD COLUMN reviewed_by TEXT;
ALTER TABLE adnet_visits ADD COLUMN reviewed_at TEXT;

UPDATE adnet_visits SET status = 'landed', load_count = 1, pages = 1 WHERE landed_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_adnet_visits_status ON adnet_visits(status, clicked_at);
CREATE INDEX IF NOT EXISTS idx_adnet_visits_partner_status ON adnet_visits(partner_id, status, clicked_at);
CREATE INDEX IF NOT EXISTS idx_adnet_visits_repeat ON adnet_visits(ip_hash, campaign_id, clicked_at);

-- Where visits may come from. Scopes are checked together: a visit must pass the global, the site and the campaign filter.
-- Inside one scope, any 'allow' rule means "only these"; any matching 'block' rule rejects.
CREATE TABLE IF NOT EXISTS adnet_geo_rules (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('global', 'site', 'campaign')),
  scope_id TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL CHECK (mode IN ('allow', 'block')),
  kind TEXT NOT NULL CHECK (kind IN ('country', 'continent')),
  value TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (scope, scope_id, mode, kind, value)
);
CREATE INDEX IF NOT EXISTS idx_adnet_geo_scope ON adnet_geo_rules(scope, scope_id);

-- Network numbers (ASNs) whose visits are rejected: datacenters, known proxy and VPN providers. Staff-maintained.
CREATE TABLE IF NOT EXISTS adnet_blocked_networks (
  asn INTEGER PRIMARY KEY,
  label TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
