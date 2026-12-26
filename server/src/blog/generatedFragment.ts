/**
 * Itinerary text that used to be copied into the blog by itself ("Location: X", "Logistics Note"). A traveler's edit
 * detaches the entry from its source, so an attached public entry with no tags or recap is generated and untouched.
 * The day editor hides those; anything edited or uncertain stays. Nothing is deleted.
 */
export const isUntouchedFragment = (item: {
  sourceType?: unknown; sourceDetached?: unknown; audience?: unknown; tags?: unknown; journalDetails?: unknown;
}): boolean => item.sourceType === 'itinerary_detail' && !item.sourceDetached && item.audience === 'public'
  && !(Array.isArray(item.tags) && item.tags.length) && !item.journalDetails;
