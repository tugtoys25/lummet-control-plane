-- Partner Ads: sharper repeat detection. Additive only.
-- ua_hash: a short hash of the browser string at click time. Many real visitors can share one mobile-carrier address, so "same network" alone
-- is not proof of a repeat; same network AND same browser string is.
-- ip_hash_prev: the visitor's network hash for the PREVIOUS UTC day. The normal hash changes at midnight UTC, so without this a repeat the
-- next morning looks like a new visitor; with it, a visit can be matched to yesterday's visits from the same network.
ALTER TABLE adnet_visits ADD COLUMN ua_hash TEXT;
ALTER TABLE adnet_visits ADD COLUMN ip_hash_prev TEXT;
