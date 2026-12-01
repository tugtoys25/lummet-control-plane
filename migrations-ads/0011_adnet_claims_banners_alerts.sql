-- Partner Ads: claim outcomes, evidence and one appeal; uploaded banners; alert delivery log; partner profile edits.
-- Additive only. Existing rows keep behaving as before.

-- A claim answered "upheld" can now reinstate the visits it was about. `reinstated` is how many were put back.
-- An appeal is a second claim row that points at the declined one; one appeal per declined claim, enforced by the unique index.
ALTER TABLE adnet_claims ADD COLUMN reinstated INTEGER NOT NULL DEFAULT 0;
ALTER TABLE adnet_claims ADD COLUMN appeal_of TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_adnet_claims_one_appeal ON adnet_claims(appeal_of) WHERE appeal_of IS NOT NULL;

-- Evidence a partner attaches to a claim (screenshots, a PDF, a text or CSV export). Stored as base64 text so it travels with
-- ADS_DB backups and restore drills. The Worker limits it to 3 files of 1 MB per claim and decides the type from the file's bytes.
CREATE TABLE IF NOT EXISTS adnet_claim_evidence (
  id TEXT PRIMARY KEY,
  claim_id TEXT NOT NULL,
  partner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  data_b64 TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_adnet_claim_evidence_claim ON adnet_claim_evidence(claim_id);

-- Banners: the image itself can now be kept in ADS_DB (uploaded by staff, or copied from the address staff pasted), so a
-- partner's download never depends on another website being up. `image_data` is base64; 1 MB of image at most.
ALTER TABLE adnet_creatives ADD COLUMN image_type TEXT;
ALTER TABLE adnet_creatives ADD COLUMN image_data TEXT;
ALTER TABLE adnet_creatives ADD COLUMN image_bytes INTEGER;
ALTER TABLE adnet_creatives ADD COLUMN image_sha TEXT;
ALTER TABLE adnet_creatives ADD COLUMN source TEXT NOT NULL DEFAULT 'url';
ALTER TABLE adnet_creatives ADD COLUMN stored_error TEXT;

-- One row per alert that was sent (or is being sent), so a site that stays broken alerts once per state, channel and day.
CREATE TABLE IF NOT EXISTS adnet_alert_log (
  dedupe_key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  site_id TEXT,
  channel TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_adnet_alert_log_at ON adnet_alert_log(created_at);

-- Partners edit their own contact details; the time of the last edit is kept next to the audit rows.
ALTER TABLE adnet_partners ADD COLUMN profile_updated_at TEXT;
