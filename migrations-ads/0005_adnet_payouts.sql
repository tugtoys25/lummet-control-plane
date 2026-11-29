-- Partner Ads, Phase 5: payout methods, payment profiles, payout requests, payout items and partner two-factor sign-in.
-- Back up ADS_DB first: this alters adnet_earnings. Money is whole micro-dollars (millionths), as in phase 4.
-- A payout reserves earnings by id (adnet_earnings.payout_id), so one earning can be in only one live payout, and it moves the same
-- amount between ledger buckets (available -> in_payout -> paid). Nothing here sends money: staff record a payment made elsewhere.

ALTER TABLE adnet_earnings ADD COLUMN payout_id TEXT;
CREATE INDEX IF NOT EXISTS idx_adnet_earnings_payout ON adnet_earnings(payout_id) WHERE payout_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_adnet_earnings_payable ON adnet_earnings(partner_id, released_at, visit_id) WHERE state = 'approved' AND payout_id IS NULL;

-- Staff-defined ways of paying. `fields` is a JSON list of what a partner must give for this method; it is fixed when the method is
-- created (to change it, retire the method and add a new one), so existing payment profiles always match their method.
CREATE TABLE IF NOT EXISTS adnet_payout_methods (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('bank', 'mobile_money', 'wallet', 'crypto', 'other')),
  fields TEXT NOT NULL,
  min_micro INTEGER CHECK (min_micro IS NULL OR min_micro >= 0),
  fee_note TEXT,
  instructions TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  sort INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- A partner's payment details, encrypted (AES-GCM, the platform key). Never edited: a change is a new profile and the old one is
-- retired, so every change waits out the cooling-off period (usable_after). `hint` is the only part ever shown without a reason.
CREATE TABLE IF NOT EXISTS adnet_payment_profiles (
  id TEXT PRIMARY KEY,
  partner_id TEXT NOT NULL,
  method_id TEXT NOT NULL,
  label TEXT NOT NULL,
  hint TEXT NOT NULL DEFAULT '',
  details_enc TEXT NOT NULL,
  details_iv TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  usable_after TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  retired_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_adnet_profiles_partner ON adnet_payment_profiles(partner_id, status);

-- One row per payout request. The payee details are copied (encrypted) when the request is made, so a later profile change cannot
-- redirect money that is already in flight. live is 1 exactly while the payout is requested, approved or processing; the unique index
-- below therefore allows one open payout per partner, whatever two requests do at the same moment.
CREATE TABLE IF NOT EXISTS adnet_payout_requests (
  id TEXT PRIMARY KEY,
  partner_id TEXT NOT NULL,
  method_id TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  method_name TEXT NOT NULL,
  amount_micro INTEGER NOT NULL DEFAULT 0 CHECK (amount_micro >= 0),
  item_count INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'USD',
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'processing', 'paid', 'rejected', 'failed', 'cancelled')),
  live INTEGER NOT NULL DEFAULT 1,
  payee_enc TEXT NOT NULL,
  payee_iv TEXT NOT NULL,
  payee_hint TEXT NOT NULL DEFAULT '',
  requested_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  approved_by TEXT,
  approved_at TEXT,
  processing_by TEXT,
  processing_at TEXT,
  paid_by TEXT,
  paid_at TEXT,
  paid_date TEXT,
  txn_ref TEXT,
  closed_by TEXT,
  closed_at TEXT,
  closed_reason TEXT,
  CHECK ((live = 1) = (status IN ('requested', 'approved', 'processing')))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_adnet_payout_one_live ON adnet_payout_requests(partner_id) WHERE live = 1;
-- A transaction reference can be used for one payout only (per method).
CREATE UNIQUE INDEX IF NOT EXISTS idx_adnet_payout_txn ON adnet_payout_requests(method_id, txn_ref) WHERE txn_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_adnet_payout_status ON adnet_payout_requests(status, requested_at);
CREATE INDEX IF NOT EXISTS idx_adnet_payout_partner ON adnet_payout_requests(partner_id, requested_at);

-- Exactly which earnings a payout covers. Add-only: when a payout is rejected or fails the earnings are freed (earnings.payout_id
-- is cleared) but this record of what was in it stays.
CREATE TABLE IF NOT EXISTS adnet_payout_items (
  payout_id TEXT NOT NULL,
  visit_id TEXT NOT NULL,
  amount_micro INTEGER NOT NULL,
  PRIMARY KEY (payout_id, visit_id)
);
CREATE INDEX IF NOT EXISTS idx_adnet_payout_items_visit ON adnet_payout_items(visit_id);
CREATE TRIGGER IF NOT EXISTS adnet_payout_items_no_update BEFORE UPDATE ON adnet_payout_items BEGIN SELECT RAISE(ABORT, 'adnet_payout_items is add-only'); END;
CREATE TRIGGER IF NOT EXISTS adnet_payout_items_no_delete BEFORE DELETE ON adnet_payout_items BEGIN SELECT RAISE(ABORT, 'adnet_payout_items is add-only'); END;

-- A payout moves ledger money at most once per step: one reserve, one release and one paid row per payout and bucket.
CREATE UNIQUE INDEX IF NOT EXISTS idx_adnet_ledger_payout_once ON adnet_ledger(ref, kind, bucket) WHERE kind IN ('payout_reserve', 'payout_release', 'payout_paid');

-- Partner two-factor sign-in (TOTP). Needed to add or retire payment details and to request a payout while payout_require_mfa is on.
CREATE TABLE IF NOT EXISTS adnet_partner_mfa (
  partner_id TEXT PRIMARY KEY,
  secret_enc TEXT NOT NULL,
  secret_iv TEXT NOT NULL,
  pending INTEGER NOT NULL DEFAULT 1,
  enabled_at TEXT,
  last_code TEXT,
  last_used_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
