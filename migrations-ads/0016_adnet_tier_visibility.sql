-- Partner Ads: staff can choose which tiers partners see in their rate lists. Display only: a hidden tier still pays exactly the same.
-- Additive: one column with a default, so every existing tier stays visible. Nothing is dropped or rewritten.
ALTER TABLE adnet_tiers ADD COLUMN partner_visible INTEGER NOT NULL DEFAULT 1;
