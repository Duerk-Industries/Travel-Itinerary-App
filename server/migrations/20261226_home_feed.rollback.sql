ALTER TABLE trip_blogs DROP COLUMN IF EXISTS last_public_post_at;
ALTER TABLE trip_blogs DROP COLUMN IF EXISTS last_activity_at;
DROP INDEX IF EXISTS blog_days_public_activity_idx;
DROP INDEX IF EXISTS blog_days_feed_activity_idx;
ALTER TABLE blog_days DROP COLUMN IF EXISTS public_activity_at;
ALTER TABLE blog_days DROP COLUMN IF EXISTS feed_activity_at;
