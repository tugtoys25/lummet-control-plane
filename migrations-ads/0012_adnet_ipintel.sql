-- Partner Ads: IP-intelligence verdict cache. Keyed by the HASHED address; the address itself is never stored.
-- `signals` is a comma list of what the provider found (vpn, proxy, tor) or empty for a clean address. Expired rows are pruned by the sweep.
CREATE TABLE IF NOT EXISTS adnet_ipintel_cache (
  ip_hash TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  signals TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_adnet_ipintel_expires ON adnet_ipintel_cache(expires_at);
