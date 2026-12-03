-- Platform address switch (staff only): lets staff turn a site's platform address (for example reviews.lummet.app) off and on while
-- the site is served from a host binding. Entirely additive: one table, and a row exists ONLY while the address is off. With no rows
-- every code path behaves exactly as before.
--   mode            redirect = the address answers with a temporary redirect to the site's primary host
--                   gone     = the address answers 410 Gone
--                   removed  = the address's Cloudflare route is deleted (nothing answers there); turning it on recreates the route
--   route_id        the site's platform route while mode is redirect/gone (it points at the control plane Worker meanwhile); null when removed
--   guard_route_id  the route <host>/en/api/super/* kept on the site's Worker so the control plane can still manage the site
--   guard_created   1 when this feature created the guard route (so turning the address on may delete it)
CREATE TABLE IF NOT EXISTS site_platform_address (
    site_id TEXT PRIMARY KEY,
    host TEXT NOT NULL,
    zone_id TEXT,
    mode TEXT NOT NULL CHECK (mode IN ('redirect', 'gone', 'removed')),
    redirect_to TEXT,
    route_id TEXT,
    guard_route_id TEXT,
    guard_created INTEGER NOT NULL DEFAULT 0 CHECK (guard_created IN (0, 1)),
    worker_name TEXT NOT NULL,
    changed_by TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_site_platform_address_host ON site_platform_address(host);
