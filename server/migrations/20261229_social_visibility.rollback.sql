DROP INDEX IF EXISTS blog_days_followers_activity_idx;
ALTER TABLE trip_blogs DROP COLUMN IF EXISTS last_followers_activity_at;
ALTER TABLE blog_days DROP COLUMN IF EXISTS followers_activity_at;
DROP INDEX IF EXISTS blog_media_kept_story_idx;
ALTER TABLE blog_media_assets DROP COLUMN IF EXISTS kept_story_id;

-- A suppressed alert must never be sent, so it becomes 'dead', not 'pending'.
UPDATE notification_outbox SET state = 'dead' WHERE state = 'suppressed';
ALTER TABLE notification_outbox DROP CONSTRAINT IF EXISTS notification_outbox_state_check;
ALTER TABLE notification_outbox ADD CONSTRAINT notification_outbox_state_check CHECK (state IN ('pending','leased','sent','dead'));
