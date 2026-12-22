-- Step 3 of docs/social-feed-and-stories-plan.md: following a person's public trip blogs.
-- Separate from trip_followers: a blog follow never gives access to a trip, only to what is
-- already public. One row per (follower, followed).
CREATE TABLE IF NOT EXISTS blog_follows (
  follower_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  followed_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  PRIMARY KEY (follower_user_id, followed_user_id)
);
CREATE INDEX IF NOT EXISTS blog_follows_followed_idx ON blog_follows (followed_user_id, created_at);
