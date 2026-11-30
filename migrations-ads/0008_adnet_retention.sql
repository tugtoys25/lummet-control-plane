-- Partner Ads: retention. Additive only.
-- Lets the daily sweep find visits whose network and browser hashes are due to be erased without scanning the whole table.
CREATE INDEX IF NOT EXISTS idx_adnet_visits_retention ON adnet_visits(clicked_at)
  WHERE ip_hash IS NOT NULL OR ip_hash_prev IS NOT NULL OR ua_hash IS NOT NULL OR load_ip_hash IS NOT NULL;
