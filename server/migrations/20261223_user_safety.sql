-- Step 1 of docs/social-feed-and-stories-plan.md: blocking, reporting and posting suspension.

-- One row per (blocker, blocked). Blocking is one-way in storage but its effects apply in both
-- directions; userSafetyService reads both columns.
CREATE TABLE IF NOT EXISTS user_blocks (
  blocker_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  PRIMARY KEY (blocker_user_id, blocked_user_id)
);
CREATE INDEX IF NOT EXISTS user_blocks_blocked_idx ON user_blocks (blocked_user_id);

-- Reports of any kind of content or of a person. The id is `${target_kind}:${target_id}:${reporter}`,
-- so a person can report one target only once.
CREATE TABLE IF NOT EXISTS content_reports (
  id TEXT PRIMARY KEY,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  target_key TEXT NOT NULL,
  trip_id TEXT,
  target_user_id TEXT,
  reporter_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  detail TEXT,
  state TEXT NOT NULL DEFAULT 'open',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMP,
  resolved_by_user_id TEXT,
  resolution TEXT
);
CREATE INDEX IF NOT EXISTS content_reports_state_idx ON content_reports (state, created_at);
CREATE INDEX IF NOT EXISTS content_reports_target_idx ON content_reports (target_key);

-- Set by an admin from the report queue: the person can still read and report, but cannot post.
ALTER TABLE users ADD COLUMN IF NOT EXISTS posting_suspended_at TIMESTAMP;
