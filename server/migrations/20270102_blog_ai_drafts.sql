-- AI Draft for the trip blog (docs/implementation_plans/ai-draft-trip-blog-plan.md, section 6).

-- One record per trip and day, whoever asked for it. It stays after the draft is posted, deleted or
-- expired, so the same day is never drafted twice. The draft itself is in `payload`.
CREATE TABLE IF NOT EXISTS blog_ai_day_drafts (
  trip_id UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  local_date DATE NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('writing', 'failed', 'draft', 'posted', 'deleted', 'expired')),
  requested_by UUID REFERENCES users(id) ON DELETE SET NULL,
  edited_by UUID REFERENCES users(id) ON DELETE SET NULL,
  item_id UUID REFERENCES blog_items(id) ON DELETE SET NULL,
  version INTEGER NOT NULL DEFAULT 1,
  purge_at BIGINT,
  payload JSONB NOT NULL,
  rev INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (trip_id, local_date)
);
CREATE INDEX IF NOT EXISTS blog_ai_day_drafts_purge_idx ON blog_ai_day_drafts (purge_at);

-- The current (or last) run of the button for a trip. One row per trip, so only one can be active.
CREATE TABLE IF NOT EXISTS blog_ai_draft_runs (
  trip_id UUID PRIMARY KEY REFERENCES trips(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('active', 'stopped', 'done')),
  updated_at BIGINT NOT NULL,
  payload JSONB NOT NULL,
  rev INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS blog_ai_draft_runs_state_idx ON blog_ai_draft_runs (state, updated_at);

-- Where a photo was taken, kept only when its uploader allowed it for drafting. Separate from
-- blog_media_assets.captured_lat, which the maps read: nothing but drafting reads this table.
CREATE TABLE IF NOT EXISTS blog_photo_locations (
  asset_id UUID PRIMARY KEY REFERENCES blog_media_assets(id) ON DELETE CASCADE,
  trip_id UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  uploader_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  lat DOUBLE PRECISION NOT NULL,
  lng DOUBLE PRECISION NOT NULL,
  confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS blog_photo_locations_trip_idx ON blog_photo_locations (trip_id);
CREATE INDEX IF NOT EXISTS blog_photo_locations_uploader_idx ON blog_photo_locations (uploader_user_id);

-- What each traveler agreed to, with the date and the notice version. NULL: never asked or withdrawn.
ALTER TABLE users ADD COLUMN IF NOT EXISTS blog_ai_draft JSONB;
