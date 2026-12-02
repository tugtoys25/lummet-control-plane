-- Partner Ads phase 24: referral program growth (link-visit counts). Additive: one new table. Nothing is dropped or rewritten.
-- Staff can give one referrer their own volume tiers (same "5:7,20:10" form as the program setting). NULL = the program tiers.
ALTER TABLE adnet_partners ADD COLUMN referral_tiers TEXT;
-- One row per referrer and UTC day: how many different browsers opened the referral link that day. No address, browser string or other personal data is stored.
CREATE TABLE IF NOT EXISTS adnet_referral_clicks (
  referrer_id TEXT NOT NULL,
  day TEXT NOT NULL,
  visits INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (referrer_id, day)
);
CREATE INDEX IF NOT EXISTS idx_adnet_referral_clicks_day ON adnet_referral_clicks(day);
-- The commission sweep looks at each referred partner's released earnings (minimum-earnings rule) and a month's commissions (budget rule).
CREATE INDEX IF NOT EXISTS idx_adnet_refcomm_created ON adnet_referral_commissions(created_at, status);
