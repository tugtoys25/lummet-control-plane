-- Partner Ads phase 3: traffic-quality claims, and a kind for each listed network (blocked, datacenter, vpn, proxy, allowed).
-- Additive only. Existing rows keep behaving as before (kind 'blocked' = always reject).
ALTER TABLE adnet_blocked_networks ADD COLUMN kind TEXT NOT NULL DEFAULT 'blocked';

-- A claim is a partner's statement that genuine visits were flagged as automated or not counted. Staff answer it once.
-- A claim never changes a visit or an earning by itself: staff correct a visit through the review queue.
CREATE TABLE IF NOT EXISTS adnet_claims (
  id TEXT PRIMARY KEY,
  partner_id TEXT NOT NULL,
  campaign_id TEXT,
  from_day TEXT NOT NULL,
  to_day TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('automated_flagged', 'not_counted', 'other')),
  message TEXT NOT NULL,
  visits_in_scope INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'upheld', 'declined')),
  staff_note TEXT,
  decided_by TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_adnet_claims_partner ON adnet_claims(partner_id, created_at);
CREATE INDEX IF NOT EXISTS idx_adnet_claims_status ON adnet_claims(status, created_at);
