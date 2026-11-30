-- Partner applications: phone, preferred contact channel and proof of terms acceptance. Additive only.
ALTER TABLE adnet_partners ADD COLUMN phone TEXT;
ALTER TABLE adnet_partners ADD COLUMN contact_channel TEXT;
ALTER TABLE adnet_partners ADD COLUMN contact_value TEXT;
ALTER TABLE adnet_partners ADD COLUMN terms_accepted_at TEXT;
ALTER TABLE adnet_partners ADD COLUMN terms_version TEXT;
