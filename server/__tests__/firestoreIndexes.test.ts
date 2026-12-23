import fs from 'fs';
import path from 'path';

// The Firestore emulator does not enforce composite indexes, but production Firestore rejects a
// query that combines an equality filter with a range or ordering on another field unless an index
// exists. These are the queries in the gap-closing and blog worker code that need one; keep this list
// in step with firestore.indexes.json (deploy with scripts/deploy-firestore-indexes).
const REQUIRED: Array<{ collection: string; fields: string[]; query: string }> = [
  { collection: 'itinerary_drafts', fields: ['tripId', 'visibility', 'listed', 'updatedAt', '__name__'], query: 'firebaseDraftStore.listItineraryDraftsForTrip: shared drafts page' },
  { collection: 'itinerary_drafts', fields: ['tripId', 'createdBy', 'visibility', 'listed', 'updatedAt', '__name__'], query: "firebaseDraftStore.listItineraryDraftsForTrip: viewer's private drafts page" },
  { collection: 'itinerary_drafts', fields: ['status', 'updatedAt'], query: 'pruneItineraryDrafts: status in [...], updatedAt < cutoff' },
  { collection: 'itinerary_draft_revisions', fields: ['draftId', 'revision'], query: 'listItineraryDraftRevisions: draftId, orderBy revision desc' },
  { collection: 'itinerary_draft_applications', fields: ['draftId', 'createdAt'], query: 'listItineraryDraftApplications: draftId, orderBy createdAt desc' },
  { collection: 'itinerary_draft_feedback', fields: ['draftId', 'sequence'], query: 'listItineraryDraftFeedback: draftId, sequence > n' },
  { collection: 'agent_grants', fields: ['userId', 'createdAt'], query: 'firebaseAgentAuthStore.listAgentGrantsForUser: userId, orderBy createdAt desc' },
  { collection: 'agent_share_requests', fields: ['tripId', 'createdAt'], query: 'firebaseAgentAuthStore.listShareRequestsForTrip: tripId, orderBy createdAt desc' },
  { collection: 'a2a_tasks', fields: ['grantId', 'updatedAt'], query: 'firebaseAgentAuthStore.listA2aTasks: grantId, orderBy updatedAt desc' },
  { collection: 'domain_event_outbox', fields: ['pending', 'dispatchedAt'], query: 'pruneDomainEvents: pending == false, dispatchedAt < cutoff' },
  { collection: 'domain_event_outbox', fields: ['pending', 'nextAttemptAt'], query: 'claimDomainEvents: pending == true, nextAttemptAt <= now' },
  { collection: 'notification_work', fields: ['completed', 'dueAt'], query: 'claimNotificationWork: completed == false, dueAt <= now, orderBy dueAt' },
  { collection: 'notification_work', fields: ['completed', 'expiresAt'], query: 'prunePlanningWork: completed == true, expiresAt <= now' },
  { collection: 'ingestion_mail_receipts', fields: ['state', 'nextAttemptAt'], query: 'mail drain: state == PENDING, nextAttemptAt <= now, orderBy nextAttemptAt' },
  { collection: 'ingestion_mail_receipts', fields: ['userId', 'state'], query: 'mail admission: userId == x, state in [PENDING, HELD]' },
  { collection: 'notifications', fields: ['userId', 'inApp', 'createdAt', '__name__'], query: 'inbox page: userId, inApp, orderBy createdAt desc, __name__ desc' },
  { collection: 'notifications', fields: ['userId', 'inApp', 'readAt', 'createdAt', '__name__'], query: 'unread inbox page' },
  { collection: 'notification_outbox', fields: ['state', 'nextAttemptAt'], query: 'outbox claim: state in [...], nextAttemptAt <= now' },
  { collection: 'itineraries', fields: ['tripId', 'createdAt', '__name__'], query: 'planning bundle: latest itinerary for a trip' },
  // The planning scans (state/status == x ordered by __name__) are served by Firestore's automatic single-field
  // indexes; Firestore rejects a composite for them (HTTP 400 "this index is not necessary"), so none is declared.
  { collection: 'blog_media_assets', fields: ['state', 'createdAt'], query: 'day photo job: state == ready, orderBy createdAt desc' },
  { collection: 'blog_items', fields: ['tripId', 'createdAt'], query: 'day photo reminder: tripId == x, createdAt > cutoff' },
  { collection: 'content_reports', fields: ['state', 'createdAt'], query: 'listContentReports: admin report queue, state == x, orderBy createdAt desc' },
  { collection: 'blog_follows', fields: ['followerUserId', 'createdAt'], query: 'listBlogFollowing: followerUserId == x, orderBy createdAt desc' },
  { collection: 'blog_follows', fields: ['followedUserId', 'createdAt'], query: 'listBlogFollowers: followedUserId == x, orderBy createdAt desc' },
  { collection: 'blog_days', fields: ['tripId', 'feedActivityAt'], query: 'homeFeedFirebase.listFeedDays: tripId in [...], feedActivityAt < cursor, orderBy feedActivityAt desc' },
  { collection: 'blog_days', fields: ['tripId', 'followersActivityAt'], query: 'homeFeedFirebase.listFeedDays: tripId in [...], followersActivityAt < cursor, orderBy followersActivityAt desc' },
  { collection: 'blog_days', fields: ['tripId', 'publicActivityAt'], query: 'homeFeedFirebase.listFeedDays: tripId in [...], publicActivityAt < cursor, orderBy publicActivityAt desc' },
  { collection: 'trip_blogs', fields: ['publicTravelerIds', 'lastPublicPostAt'], query: 'homeFeedFirebase.listPublicTripsOf: publicTravelerIds array-contains-any [...], orderBy lastPublicPostAt desc' },
  { collection: 'saved_places', fields: ['userId', 'savedAt'], query: 'savedPlacesFirebase.listSavedPlaces: userId == x, orderBy savedAt desc' },
  { collection: 'stories', fields: ['tripId', 'expiresAt'], query: 'storyFirebase.listLiveByTrips: tripId in [...], expiresAt > now, orderBy expiresAt desc' },
  { collection: 'stories', fields: ['authorUserId', 'expiresAt'], query: 'storyFirebase.listLiveByAuthors: authorUserId in [...], expiresAt > now, orderBy expiresAt desc' },
  { collection: 'blog_photo_locations', fields: ['confirmed', 'createdAt'], query: 'aiDraftStore.pruneUnconfirmedPhotoLocations: confirmed == false, createdAt < before' },
];

describe('firestore.indexes.json', () => {
  const file = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../firestore.indexes.json'), 'utf8')) as {
    indexes: Array<{ collectionGroup: string; fields: Array<{ fieldPath: string }> }>;
  };

  it.each(REQUIRED)('declares the composite index for $query', ({ collection, fields }) => {
    const found = file.indexes.some(index => index.collectionGroup === collection
      && index.fields.length === fields.length && index.fields.every((field, i) => field.fieldPath === fields[i]));
    expect(found).toBe(true);
  });
});
