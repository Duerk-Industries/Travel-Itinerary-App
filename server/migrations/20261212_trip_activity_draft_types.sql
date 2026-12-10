-- Trip feed entry for a draft shared with the group (agent integration, phase 3).
ALTER TABLE trip_activity DROP CONSTRAINT IF EXISTS chk_trip_activity_type;
ALTER TABLE trip_activity ADD CONSTRAINT chk_trip_activity_type
  CHECK (type IN (
    'TRIP_CREATED', 'FOLLOW_ADDED', 'FOLLOW_REMOVED',
    'ITINERARY_ITEM_ADDED', 'ITINERARY_ITEM_UPDATED', 'ITINERARY_ITEM_DELETED',
    'FLIGHT_ADDED', 'LODGING_ADDED', 'TOUR_ADDED', 'NOTE_ADDED',
    'ITINERARY_DRAFT_SHARED'
  ));
