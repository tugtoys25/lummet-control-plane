-- Partner Ads phase 6: email notices. Additive only.
ALTER TABLE adnet_partners ADD COLUMN email_notices TEXT NOT NULL DEFAULT 'on';
ALTER TABLE adnet_notifications ADD COLUMN emailed_at TEXT;
-- Notices that already exist are history: switching email on must not send a backlog.
UPDATE adnet_notifications SET emailed_at = created_at;
CREATE INDEX IF NOT EXISTS idx_adnet_notifications_unsent ON adnet_notifications(created_at) WHERE emailed_at IS NULL;
