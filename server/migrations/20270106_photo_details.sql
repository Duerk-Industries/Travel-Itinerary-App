-- What the camera recorded about a trip blog photo (make, model, lens, exposure). Location stays in captured_lat/captured_lng.
ALTER TABLE blog_media_assets ADD COLUMN IF NOT EXISTS photo_details JSONB;
