-- Staff site overrides: when a staff member creates or provisions a site for a customer and lifts the plan's site limit and/or the
-- billing restriction, that decision has to follow the site through provisioning (the "validate entitlement" step) and its first
-- deploy, otherwise the site is created and then fails or sits "provisioned" and never goes live. Entirely additive: one new table.
-- With no row for a site every existing code path behaves exactly as before (a missing table is treated as "no override").
CREATE TABLE IF NOT EXISTS staff_site_overrides (
    site_id TEXT PRIMARY KEY,
    override_limit INTEGER NOT NULL DEFAULT 0,
    bypass_billing INTEGER NOT NULL DEFAULT 0,
    reason TEXT NOT NULL,
    set_by TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
