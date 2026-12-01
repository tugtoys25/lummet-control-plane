-- Partner Ads: payment methods can be installed and uninstalled at any time.
-- accepting_new = 1: offered to every partner. accepting_new = 0 ("uninstalled"): not offered to partners who do not use it yet, while
-- partners with active payment details on it keep using it (payouts included). `status` = 'retired' still stops the method completely.
ALTER TABLE adnet_payout_methods ADD COLUMN accepting_new INTEGER NOT NULL DEFAULT 1;
