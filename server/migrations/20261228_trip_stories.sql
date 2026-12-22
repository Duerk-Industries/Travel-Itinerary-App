-- Step 7 of docs/social-feed-and-stories-plan.md: photo Stories, removed 24 hours after they are posted.
--
-- Story photos live here, not in blog_media_assets, so no blog page, map, search, recap or export can
-- show one. There is deliberately no foreign key to trips or users: deleting either must leave the row
-- until the clean-up job has also deleted its photo files and freed the storage it used.
CREATE TABLE IF NOT EXISTS stories (
  id UUID PRIMARY KEY,
  author_user_id UUID NOT NULL,
  trip_id UUID NOT NULL,
  local_date DATE NOT NULL,
  caption TEXT,
  audience TEXT NOT NULL,
  audience_list_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  photos JSONB NOT NULL,
  -- draft: photos uploading; processing: being prepared; live: shown until expires_at; removing: hidden, files being deleted
  state TEXT NOT NULL,
  -- true once it has been live: its storage is then counted as used, not reserved
  published BOOLEAN NOT NULL DEFAULT FALSE,
  hidden BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  kept_at TIMESTAMPTZ,
  lease_until TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS stories_author_idx ON stories (author_user_id, expires_at);
CREATE INDEX IF NOT EXISTS stories_trip_idx ON stories (trip_id, expires_at);
CREATE INDEX IF NOT EXISTS stories_expiry_idx ON stories (expires_at);

CREATE TABLE IF NOT EXISTS story_reactions (
  story_id UUID NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (story_id, user_id)
);
