-- Step 6 of docs/social-feed-and-stories-plan.md: places a person saved from a trip blog for later.
-- Private to that person. It holds only what the place is, not which trip or post it came from.
CREATE TABLE IF NOT EXISTS saved_places (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  place_id TEXT,
  name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  activity_type TEXT NOT NULL,
  saved_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS saved_places_user_idx ON saved_places (user_id, saved_at DESC);
