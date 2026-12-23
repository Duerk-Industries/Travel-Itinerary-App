-- "Notify me about new posts" on a blog follow. Off unless the follower turns it on.
ALTER TABLE blog_follows ADD COLUMN IF NOT EXISTS post_alerts BOOLEAN NOT NULL DEFAULT FALSE;
