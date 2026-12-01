-- Partner Ads: password reset links. Only the SHA-256 hash of the token is stored (the token itself exists only in the email),
-- so a copy of this table cannot be used to reset anyone's password. A link works once and expires; asking for a new one
-- removes the earlier ones. Used and expired rows are pruned by the sweep.
CREATE TABLE IF NOT EXISTS adnet_password_resets (
  token_hash TEXT PRIMARY KEY,
  partner_id TEXT NOT NULL REFERENCES adnet_partners(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  ip_hash TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_adnet_password_resets_partner ON adnet_password_resets(partner_id);
CREATE INDEX IF NOT EXISTS idx_adnet_password_resets_expires ON adnet_password_resets(expires_at);
