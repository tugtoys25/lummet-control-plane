-- Platform host bindings: staff can serve a site from a hostname that customers are never allowed to claim, for example the root of a
-- platform domain (lummet.app), www.<platform domain>, or a subdomain of the portal's own zone (shop.lummet.com).
-- Entirely additive: a new table and nothing else. With no rows, every existing code path behaves exactly as before; the customer
-- reservation rules (worker/zone-domains.js reservedDomains) are not touched.
--
-- One row per hostname. The site keeps its normal platform address, its tenant host and its platform domain; a binding only ADDS a
-- route (and a proxied DNS record when none covers the name) in the Cloudflare zone that already holds the hostname.
--   route_created / dns_created  1 when this feature created it (so removing the binding may delete it); 0 when it already existed.
--   previous_primary             the site's primary_domain before the binding made the host primary (restored on removal).
--   made_primary                 1 when the binding changed sites.primary_domain.
CREATE TABLE IF NOT EXISTS platform_host_bindings (
    id TEXT PRIMARY KEY,
    hostname TEXT NOT NULL,
    site_id TEXT NOT NULL,
    zone_id TEXT NOT NULL,
    zone_name TEXT,
    worker_name TEXT NOT NULL,
    route_id TEXT,
    route_created INTEGER NOT NULL DEFAULT 0 CHECK (route_created IN (0, 1)),
    dns_record_id TEXT,
    dns_created INTEGER NOT NULL DEFAULT 0 CHECK (dns_created IN (0, 1)),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'failed', 'removed')),
    want_primary INTEGER NOT NULL DEFAULT 0 CHECK (want_primary IN (0, 1)),
    made_primary INTEGER NOT NULL DEFAULT 0 CHECK (made_primary IN (0, 1)),
    previous_primary TEXT,
    last_error TEXT,
    created_by TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    removed_at TEXT
);

-- A hostname can be held by one live binding at a time (a removed one frees it).
CREATE UNIQUE INDEX IF NOT EXISTS idx_platform_host_bindings_live_host ON platform_host_bindings(hostname) WHERE status != 'removed';
CREATE INDEX IF NOT EXISTS idx_platform_host_bindings_site ON platform_host_bindings(site_id);
