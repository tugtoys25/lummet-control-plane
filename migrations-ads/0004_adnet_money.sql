-- Partner Ads, Phase 4: rates, agreements, earnings, add-only ledger, budgets and limits. Money is whole micro-dollars (millionths):
-- $0.01 = 10000, $0.002 = 2000, $5 = 5000000. Nothing here pays anyone: payouts are Phase 5.

ALTER TABLE adnet_visits ADD COLUMN rate_micro INTEGER NOT NULL DEFAULT 0;   -- locked at click time
ALTER TABLE adnet_visits ADD COLUMN rate_rule TEXT;                          -- id of the rate rule that set it, or 'none'
ALTER TABLE adnet_visits ADD COLUMN rate_reason TEXT;                        -- why it is 0 (unknown_country, no_rate, ...)

CREATE TABLE IF NOT EXISTS adnet_tiers (id TEXT PRIMARY KEY, name TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0);
INSERT OR IGNORE INTO adnet_tiers (id, name, sort) VALUES ('tier1', 'Tier 1', 1), ('tier2', 'Tier 2', 2), ('tier3', 'Tier 3', 3);

-- Which tier a country belongs to. Empty until staff fill it in (decision 4): an unassigned country earns nothing.
CREATE TABLE IF NOT EXISTS adnet_country_tiers (country TEXT PRIMARY KEY, tier_id TEXT NOT NULL);

-- Rate rules are never edited: a change is a new rule and the old one is retired, so a rule id is its own version.
CREATE TABLE IF NOT EXISTS adnet_rate_rules (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('global', 'agreement', 'campaign')),
  scope_id TEXT NOT NULL DEFAULT '',
  target_kind TEXT NOT NULL CHECK (target_kind IN ('country', 'tier', 'flat')),
  target_value TEXT NOT NULL DEFAULT '',
  amount_micro INTEGER NOT NULL CHECK (amount_micro >= 0),
  effective_from TEXT NOT NULL,
  effective_to TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  retired_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_adnet_rates_scope ON adnet_rate_rules(scope, scope_id, status);
CREATE TRIGGER IF NOT EXISTS adnet_rate_rules_immutable BEFORE UPDATE ON adnet_rate_rules
WHEN NEW.amount_micro != OLD.amount_micro OR NEW.scope != OLD.scope OR NEW.scope_id != OLD.scope_id OR NEW.target_kind != OLD.target_kind OR NEW.target_value != OLD.target_value OR NEW.effective_from != OLD.effective_from
BEGIN SELECT RAISE(ABORT, 'a rate rule cannot be edited: retire it and add a new one'); END;
CREATE TRIGGER IF NOT EXISTS adnet_rate_rules_no_delete BEFORE DELETE ON adnet_rate_rules
BEGIN SELECT RAISE(ABORT, 'a rate rule cannot be deleted: retire it'); END;

-- An agreement is a named set of terms; partner_id NULL means the standard terms for everyone, a partner id means a custom deal.
CREATE TABLE IF NOT EXISTS adnet_agreements (id TEXT PRIMARY KEY, name TEXT NOT NULL, partner_id TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS adnet_agreement_versions (
  id TEXT PRIMARY KEY,
  agreement_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'retired')),
  published_at TEXT,
  published_by TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (agreement_id, version)
);
CREATE TRIGGER IF NOT EXISTS adnet_agreement_versions_frozen BEFORE UPDATE ON adnet_agreement_versions
WHEN OLD.status != 'draft' AND (NEW.title != OLD.title OR NEW.body != OLD.body)
BEGIN SELECT RAISE(ABORT, 'a published agreement version cannot be edited: add a new version'); END;
-- A partner accepts one fixed version, once.
CREATE TABLE IF NOT EXISTS adnet_partner_agreements (
  partner_id TEXT NOT NULL,
  version_id TEXT NOT NULL,
  accepted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ip_hash TEXT,
  PRIMARY KEY (partner_id, version_id)
);
-- A custom agreement may place countries in different tiers than the global list does.
CREATE TABLE IF NOT EXISTS adnet_agreement_tiers (version_id TEXT NOT NULL, country TEXT NOT NULL, tier_id TEXT NOT NULL, PRIMARY KEY (version_id, country));

-- Caps. scope_id '*' means "each one separately" (every partner has its own daily limit, for example); 'global' uses scope_id '*' too.
CREATE TABLE IF NOT EXISTS adnet_budgets (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('global', 'site', 'campaign', 'partner')),
  scope_id TEXT NOT NULL,
  period TEXT NOT NULL CHECK (period IN ('total', 'day', 'week', 'month')),
  cap_micro INTEGER CHECK (cap_micro IS NULL OR cap_micro >= 0),
  cap_visits INTEGER CHECK (cap_visits IS NULL OR cap_visits >= 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (cap_micro IS NOT NULL OR cap_visits IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_adnet_budgets_unique ON adnet_budgets(scope, scope_id, period) WHERE status = 'active';
-- What has been reserved against each cap in each period. Pending earnings reserve too; a rejection or reversal gives it back.
CREATE TABLE IF NOT EXISTS adnet_limit_counters (counter_key TEXT PRIMARY KEY, spent_micro INTEGER NOT NULL DEFAULT 0, visits INTEGER NOT NULL DEFAULT 0);

-- One row per visit that reached the earning decision. The primary key is "a visit is paid once".
-- state: pending (held), approved (released to available), reversed, none (earns 0; reason says why).
CREATE TABLE IF NOT EXISTS adnet_earnings (
  visit_id TEXT PRIMARY KEY,
  partner_id TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  site_id TEXT NOT NULL,
  amount_micro INTEGER NOT NULL DEFAULT 0,
  rate_rule TEXT,
  state TEXT NOT NULL CHECK (state IN ('pending', 'approved', 'reversed', 'none')),
  reason TEXT,
  hold_until TEXT,
  batch_id TEXT,
  counter_keys TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  released_at TEXT,
  reversed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_adnet_earnings_due ON adnet_earnings(state, hold_until);
CREATE INDEX IF NOT EXISTS idx_adnet_earnings_partner ON adnet_earnings(partner_id, state);
CREATE INDEX IF NOT EXISTS idx_adnet_earnings_campaign ON adnet_earnings(campaign_id, state);

-- The ledger is add-only; balances are sums. A move between buckets is two rows that cancel. Corrections are new rows.
CREATE TABLE IF NOT EXISTS adnet_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  partner_id TEXT NOT NULL,
  bucket TEXT NOT NULL CHECK (bucket IN ('pending', 'available', 'in_payout', 'paid')),
  amount_micro INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('earn', 'hold_release', 'reversal', 'adjustment', 'payout_reserve', 'payout_release', 'payout_paid')),
  visit_id TEXT,
  campaign_id TEXT,
  ref TEXT,
  reason TEXT,
  actor TEXT
);
CREATE INDEX IF NOT EXISTS idx_adnet_ledger_partner ON adnet_ledger(partner_id, bucket);
CREATE INDEX IF NOT EXISTS idx_adnet_ledger_at ON adnet_ledger(at);
-- One earning, one release and one reversal per visit and bucket, whatever happens twice.
CREATE UNIQUE INDEX IF NOT EXISTS idx_adnet_ledger_once ON adnet_ledger(visit_id, kind, bucket) WHERE visit_id IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS adnet_ledger_no_update BEFORE UPDATE ON adnet_ledger BEGIN SELECT RAISE(ABORT, 'adnet_ledger is add-only'); END;
CREATE TRIGGER IF NOT EXISTS adnet_ledger_no_delete BEFORE DELETE ON adnet_ledger BEGIN SELECT RAISE(ABORT, 'adnet_ledger is add-only'); END;
