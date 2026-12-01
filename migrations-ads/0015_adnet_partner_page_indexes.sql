-- Partner Ads, speed: covering indexes for the partner Earnings page and a campaign's Results tab.
-- Additive and safe to re-run (IF NOT EXISTS): no table or column changes, no data changes, nothing is dropped.
-- Why: these pages add up one partner's ledger, earnings and visits. The old indexes found the partner's rows but then read every
-- row from the table to get the amount, kind, state or date (and could not narrow by date range at all), so the cost grew with
-- the partner's whole history. With the columns inside the index the database answers from the index alone.
CREATE INDEX IF NOT EXISTS idx_adnet_ledger_partner_at ON adnet_ledger(partner_id, at, kind, bucket, amount_micro, campaign_id);
CREATE INDEX IF NOT EXISTS idx_adnet_ledger_partner_sum ON adnet_ledger(partner_id, bucket, amount_micro);
CREATE INDEX IF NOT EXISTS idx_adnet_earnings_partner_at ON adnet_earnings(partner_id, created_at, state, campaign_id, reason, amount_micro);
CREATE INDEX IF NOT EXISTS idx_adnet_earnings_campaign_sum ON adnet_earnings(campaign_id, state, amount_micro);
CREATE INDEX IF NOT EXISTS idx_adnet_visits_campaign_status ON adnet_visits(campaign_id, status, landed_at);
CREATE INDEX IF NOT EXISTS idx_adnet_visits_partner_report ON adnet_visits(partner_id, clicked_at, campaign_id, link_id, status, landed_at, country, reason);
