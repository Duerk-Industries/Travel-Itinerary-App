-- A traveler's choice of picture for one activity, overriding the one found automatically by name
-- (services/activityImageService.ts). With object_key set, the traveler's own photo is shown; with
-- hidden set and no object_key, no photo is shown. No row means the automatic photo. The image
-- itself lives in object storage (services/activityPhotoStorage.ts).
CREATE TABLE IF NOT EXISTS activity_photo_overrides (
  activity_id UUID PRIMARY KEY REFERENCES tours(id) ON DELETE CASCADE,
  trip_id UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  object_key TEXT,
  content_type TEXT,
  hidden BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_activity_photo_overrides_trip ON activity_photo_overrides(trip_id);
