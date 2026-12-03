-- Staff "view as customer" (support access). Entirely additive: four nullable columns on customer_sessions, one index and one
-- history table. Every existing session has NULL in all four columns and is read exactly as before.
--
-- A view-as session is an ordinary customer session row (same cookie, same lookups, so the whole customer dashboard works with
-- no per-route changes) that additionally records WHICH staff member opened it, why, and a short hard expiry (expires_at itself
-- is set to minutes, not 30 days). The rollout flag STAFF_VIEW_AS=off|shadow|on decides whether such rows are honoured at all:
-- with the flag off an impersonation row is treated as no session, so the feature can be switched off instantly.
ALTER TABLE customer_sessions ADD COLUMN impersonator_admin_id INTEGER;
ALTER TABLE customer_sessions ADD COLUMN impersonation_id TEXT;
ALTER TABLE customer_sessions ADD COLUMN impersonation_reason TEXT;
ALTER TABLE customer_sessions ADD COLUMN impersonation_sensitive INTEGER;
CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_sessions_impersonation ON customer_sessions(impersonation_id) WHERE impersonation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_customer_sessions_impersonator ON customer_sessions(impersonator_admin_id) WHERE impersonator_admin_id IS NOT NULL;

-- Durable history. The session row is deleted when the staff member exits, so this table is what proves who looked at whose
-- account, when, for how long and why. `id` is the public handle (never the session secret). No tokens, no cookie values.
CREATE TABLE IF NOT EXISTS staff_view_as_sessions (
    id TEXT PRIMARY KEY,
    admin_id INTEGER NOT NULL,
    customer_user_id TEXT NOT NULL,
    organization_id TEXT,
    reason TEXT NOT NULL,
    sensitive_allowed INTEGER NOT NULL DEFAULT 0,
    started_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    ended_at TEXT,
    ended_reason TEXT,          -- exit | staff_ended | expired | permission_removed | admin_disabled | flag_off
    ended_by_admin_id INTEGER,
    ip_hash TEXT
);
CREATE INDEX IF NOT EXISTS idx_staff_view_as_admin ON staff_view_as_sessions(admin_id, started_at);
CREATE INDEX IF NOT EXISTS idx_staff_view_as_user ON staff_view_as_sessions(customer_user_id);
CREATE INDEX IF NOT EXISTS idx_staff_view_as_org ON staff_view_as_sessions(organization_id);
