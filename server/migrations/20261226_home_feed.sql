-- Step 5 of docs/social-feed-and-stories-plan.md: when something was last posted to a blog day.
-- Private and public activity are kept apart, so what a blog follower sees never depends on private
-- posts. Only new content moves these dates, not edits such as setting a cover photo.
-- Existing days: run scripts/backfill-feed-activity.ts once.
ALTER TABLE blog_days ADD COLUMN IF NOT EXISTS feed_activity_at TIMESTAMPTZ;
ALTER TABLE blog_days ADD COLUMN IF NOT EXISTS public_activity_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS blog_days_feed_activity_idx ON blog_days (trip_id, feed_activity_at);
CREATE INDEX IF NOT EXISTS blog_days_public_activity_idx ON blog_days (trip_id, public_activity_at);

-- The latest of the trip's days, used to pick the trips worth reading.
ALTER TABLE trip_blogs ADD COLUMN IF NOT EXISTS last_activity_at TIMESTAMPTZ;
ALTER TABLE trip_blogs ADD COLUMN IF NOT EXISTS last_public_post_at TIMESTAMPTZ;
