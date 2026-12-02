-- Partner Ads phase 27: (1) an optional monthly fee for the owner of a partner-added site, (2) merging two sites of the same owner.
-- Additive only: two nullable columns, one new table and one new index. Nothing is dropped, rewritten or renamed, and nothing changes until staff use the new screens.

-- (2) A merged site keeps its row, its visits, earnings and links (history is never rewritten). It is switched off and points at the site it was merged into.
ALTER TABLE adnet_sites ADD COLUMN merged_into TEXT;
ALTER TABLE adnet_sites ADD COLUMN merged_at TEXT;
CREATE INDEX IF NOT EXISTS idx_adnet_sites_merged ON adnet_sites(merged_into) WHERE merged_into IS NOT NULL;

-- (1) One row per site and calendar month (UTC, 'YYYY-MM'). basis_micro (what promoters earned on the site that month) and percent are frozen when staff prepare the month,
-- so a later reversal or a later change of site_fee_percent never changes a fee that was already prepared.
-- open: prepared, not yet taken. charged: taken from the owner's available balance as ONE negative ledger adjustment (ref 'sitefee:<id>'). waived: staff cancelled it with a written reason.
CREATE TABLE IF NOT EXISTS adnet_site_fees (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  owner_partner_id TEXT NOT NULL,
  period TEXT NOT NULL CHECK (length(period) = 7),
  basis_micro INTEGER NOT NULL CHECK (basis_micro >= 0),
  percent INTEGER NOT NULL CHECK (percent BETWEEN 1 AND 100),
  fee_micro INTEGER NOT NULL CHECK (fee_micro > 0),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'charged', 'waived')),
  note TEXT,
  actor TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  settled_at TEXT,
  UNIQUE (site_id, period)
);
CREATE INDEX IF NOT EXISTS idx_adnet_site_fees_period ON adnet_site_fees(period, status);
CREATE INDEX IF NOT EXISTS idx_adnet_site_fees_owner ON adnet_site_fees(owner_partner_id, status);
-- A fee can be taken from the ledger only once, whatever happens twice.
CREATE UNIQUE INDEX IF NOT EXISTS idx_adnet_ledger_sitefee ON adnet_ledger(ref) WHERE kind = 'adjustment' AND ref LIKE 'sitefee:%';
