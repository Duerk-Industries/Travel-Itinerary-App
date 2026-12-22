ALTER TABLE notification_outbox DROP CONSTRAINT IF EXISTS notification_outbox_state_check;
-- pg-mem assigns a positional name to inline checks.
ALTER TABLE notification_outbox DROP CONSTRAINT IF EXISTS notification_outbox_constraint_2;
ALTER TABLE notification_outbox ADD CONSTRAINT notification_outbox_state_check CHECK (state IN ('pending','leased','sent','dead','suppressed'));

-- The retained reference lives only on the kept blog photo.
ALTER TABLE blog_media_assets ADD COLUMN IF NOT EXISTS kept_story_id UUID;
CREATE INDEX IF NOT EXISTS blog_media_kept_story_idx ON blog_media_assets (kept_story_id);
ALTER TABLE blog_days ADD COLUMN IF NOT EXISTS followers_activity_at TIMESTAMPTZ;
ALTER TABLE trip_blogs ADD COLUMN IF NOT EXISTS last_followers_activity_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS blog_days_followers_activity_idx ON blog_days (trip_id, followers_activity_at DESC, id DESC);
