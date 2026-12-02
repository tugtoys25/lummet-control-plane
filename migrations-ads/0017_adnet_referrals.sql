-- Partner Ads: partner referrals (two levels only). A partner can refer other partners and earns a commission on what the referred partner earns.
-- Additive: new columns with safe defaults, one new table, new indexes. Nothing is dropped or rewritten. The program ships OFF (setting referral_enabled).
ALTER TABLE adnet_partners ADD COLUMN referral_code TEXT;
ALTER TABLE adnet_partners ADD COLUMN referred_by TEXT;
ALTER TABLE adnet_partners ADD COLUMN referred_at TEXT;
-- Staff overrides for a referrer. NULL rate = the program rate. blocked = no new referrals and no new commission.
ALTER TABLE adnet_partners ADD COLUMN referral_rate_bps INTEGER;
ALTER TABLE adnet_partners ADD COLUMN referral_blocked INTEGER NOT NULL DEFAULT 0;
-- 1 = held for staff review (for example the sign-up came from the same network as the referrer). No commission accrues until staff decide.
ALTER TABLE adnet_partners ADD COLUMN referral_review INTEGER NOT NULL DEFAULT 0;
ALTER TABLE adnet_partners ADD COLUMN signup_ip_hash TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_adnet_partners_referral_code ON adnet_partners(referral_code) WHERE referral_code IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_adnet_partners_referred_by ON adnet_partners(referred_by) WHERE referred_by IS NOT NULL;

-- One row per referred-partner earning that was looked at. The rate and amount are frozen when the row is written (like an earning keeps its rate).
-- credited: paid into the referrer's balance. skipped: looked at, nothing paid (reason says why). clawed_back: the earning was reversed and the commission taken back.
-- clawback_review: the earning was reversed but the commission is already inside a payout; staff settle it.
CREATE TABLE IF NOT EXISTS adnet_referral_commissions (
  visit_id TEXT PRIMARY KEY,
  referrer_id TEXT NOT NULL,
  referred_id TEXT NOT NULL,
  base_micro INTEGER NOT NULL,
  rate_bps INTEGER NOT NULL,
  amount_micro INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('credited', 'skipped', 'clawed_back', 'clawback_review')),
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  clawed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_adnet_refcomm_referrer ON adnet_referral_commissions(referrer_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_adnet_refcomm_referred ON adnet_referral_commissions(referred_id, status);
