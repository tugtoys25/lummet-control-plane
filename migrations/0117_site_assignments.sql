-- Staff site assignments: staff can create a site for any customer organization and move (assign) an existing site to another
-- organization at any time. Entirely additive: one new table and nothing else. With no rows every existing code path behaves
-- exactly as before. The site itself (its id, slug, tenant, Cloudflare resources, hostnames, bindings) is never touched by an
-- assignment: only sites.organization_id changes, and this table records who did it, from where, to where, and why.
CREATE TABLE IF NOT EXISTS site_assignments (
    id TEXT PRIMARY KEY,
    site_id TEXT NOT NULL,
    from_organization_id TEXT NOT NULL,
    to_organization_id TEXT NOT NULL,
    to_user_id TEXT,
    reason TEXT NOT NULL,
    assigned_by TEXT NOT NULL,
    summary_json TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_site_assignments_site ON site_assignments(site_id);
CREATE INDEX IF NOT EXISTS idx_site_assignments_to_org ON site_assignments(to_organization_id);
