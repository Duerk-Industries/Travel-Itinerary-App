CREATE TABLE IF NOT EXISTS agent_photo_suggestions (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  trip_id UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  asset_id UUID NOT NULL REFERENCES blog_media_assets(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL,
  payload JSONB NOT NULL,
  resolved BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX IF NOT EXISTS agent_photo_suggestions_review_idx ON agent_photo_suggestions (user_id, trip_id, resolved, created_at DESC);
