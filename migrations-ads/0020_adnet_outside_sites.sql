-- Partner Ads phase 26: sites that Lummet does not host, owned by a partner who needs promotion, plus the lower-trust "browser" visit source.
-- Additive: new nullable or defaulted columns and one index. Nothing is dropped, rewritten or renamed. Safe to apply before the code ships.
-- owner_partner_id: the partner who added the site and has to prove they control it. NULL = a site staff added (as before).
ALTER TABLE adnet_sites ADD COLUMN owner_partner_id TEXT;
-- Set when a re-check found every counting proof gone (see site_proof_recheck_action); cleared when a proof passes again.
ALTER TABLE adnet_sites ADD COLUMN proof_lost_at TEXT;
CREATE INDEX IF NOT EXISTS idx_adnet_sites_owner ON adnet_sites(owner_partner_id) WHERE owner_partner_id IS NOT NULL;
-- How many checks in a row failed for this method. A re-check only disconnects a site after three in a row, so one DNS blip changes nothing.
ALTER TABLE adnet_site_proofs ADD COLUMN fail_streak INTEGER NOT NULL DEFAULT 0;
-- Where a visit's arrival and engagement were reported from: 'server' (the site signed them, as always) or 'browser' (the live snippet on a site we do not host).
ALTER TABLE adnet_visits ADD COLUMN source TEXT NOT NULL DEFAULT 'server';
