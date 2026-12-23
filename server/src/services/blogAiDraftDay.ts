// Gathers what AI Draft may use for a trip: whose photos, which places, which itinerary items
// (docs/implementation_plans/ai-draft-trip-blog-plan.md, sections 3.1, 4 and 5).
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import { listActivities, listFlights, listGroupMembers, listLodgings, loadBlogVisibilityContext } from '../db';
import { loadBlogDraftContent, loadDraftTripFrame, type BlogDraftContent, type DraftPhoto, type DraftTripFrame } from '../blog/aiDraftContent';
import { AI_DRAFT_NOTICE_VERSION, type AiDraftConsent } from '../blog/aiDraftTypes';
import { getConsents, getPhotoLocations } from '../blog/aiDraftStore';
import { blogDateOnly } from '../blog/visibilityTypes';
import { getApiCacheSetting } from '../config/apiLimits';
import { logError } from '../logger';
import { blogRenditionKey, downloadBlogObject } from './blogStorageClient';
import { evaluateBlogVisibility } from './blogVisibilityService';
import { describeStops, mentions, timeOfDay, type PlaceActivity } from './blogAiDraftPlaces';
import { removePrivateDetails, type DayEvidence, type DraftActivityFacts, type DraftPicture } from './blogAiDraftWriter';
import { getBlockedUserIds } from './userBlockService';

const PICTURE_SIZE = 768;

export const draftSetting = (key: string, fallback: number): number => {
  const value = Number(getApiCacheSetting('blogAiDraft', key));
  return Number.isFinite(value) && value >= 0 ? value : fallback;
};

export const isCurrentConsent = (consent: AiDraftConsent | undefined | null): consent is AiDraftConsent => consent?.noticeVersion === AI_DRAFT_NOTICE_VERSION;

/** The people side of a trip. Read again before anything is sent and before a result is saved. */
export interface DraftPeople {
  frame: DraftTripFrame;
  /** Today where the trip is. */
  today: string;
  memberIds: Set<string>;
  consents: Map<string, AiDraftConsent>;
  /** Anyone blocked by, or blocking, any traveler: a draft everyone reads can't use what one of them can't see. */
  hiddenAuthorIds: Set<string>;
  memberNames: string[];
}

export const loadDraftPeople = async (tripId: string): Promise<DraftPeople | null> => {
  const [frame, context] = await Promise.all([loadDraftTripFrame(tripId), loadBlogVisibilityContext(tripId)]);
  if (!frame || !context) return null;
  const memberIds = context.members.map((member) => member.userId);
  const [{ localDate: today }, consents, blocks] = await Promise.all([
    evaluateBlogVisibility(tripId, new Date(), context), getConsents(memberIds), Promise.all(memberIds.map((id) => getBlockedUserIds(id, true))),
  ]);
  return { frame, today, memberIds: new Set(memberIds), consents: new Map([...consents].filter(([, consent]) => isCurrentConsent(consent))),
    hiddenAuthorIds: new Set(blocks.flatMap((ids) => [...ids])), memberNames: context.members.map((member) => member.firstName).filter((name) => name !== 'Traveler') };
};

export const isUsablePhoto = (photo: DraftPhoto, people: DraftPeople): boolean =>
  people.memberIds.has(photo.uploaderUserId) && people.consents.has(photo.uploaderUserId)
  && !people.hiddenAuthorIds.has(photo.uploaderUserId) && !(photo.postAuthorUserId && people.hiddenAuthorIds.has(photo.postAuthorUserId));

const hourOf = (time: string | null | undefined): number | null => {
  const match = /^(\d{1,2}):(\d{2})\s*([ap]m)?/i.exec(String(time ?? '').trim());
  if (!match) return null;
  const hour = (Number(match[1]) % (match[3] ? 12 : 24)) + (match[3]?.toLowerCase() === 'pm' ? 12 : 0);
  return hour < 24 ? hour : null;
};
/** The hour a photo was taken, unless its time is missing or belongs to another day. */
const photoHour = (photo: DraftPhoto): number | null => {
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):/.exec(photo.capturedAt ?? '');
  return match && match[1] === photo.localDate ? Number(match[2]) : null;
};
const point = (lat: unknown, lng: unknown) => (lat == null || lng == null || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng)) ? null : { lat: Number(lat), lng: Number(lng) });

export interface DraftItinerary {
  activities: Array<{ id: string; date: string; name: string; status: string; startTime: string | null; location: { lat: number; lng: number } | null }>;
  transfers: Array<{ id: string; date: string; name: string; status: string; startTime: string | null }>;
  stays: Array<{ checkIn: string | null; checkOut: string | null; name: string; address: string; location: { lat: number; lng: number } | null }>;
}

// A private transfer often starts or ends at a hotel or home, so only these name their ends.
const PUBLIC_TRANSFERS = new Set(['Flight', 'Train', 'Bus', 'Ferry', 'Public Transit']);

export const loadDraftItinerary = async (tripId: string, readerId: string): Promise<DraftItinerary> => {
  const [activities, flights, lodgings] = await Promise.all([listActivities(readerId, tripId), listFlights(readerId, tripId), listLodgings(readerId, tripId)]);
  return {
    activities: activities.filter((row) => row.status !== 'Cancelled' && row.date).map((row) => ({ id: row.id, date: blogDateOnly(row.date) ?? '', name: row.name, status: row.status,
      startTime: row.startTime || null, location: point(row.lat, row.lng) })),
    transfers: flights.filter((row) => row.status !== 'Cancelled').map((row) => {
      const type = row.transferType ?? 'Flight', ends = PUBLIC_TRANSFERS.has(type);
      return { id: row.id, date: blogDateOnly(row.departureDate) ?? '', status: row.status, startTime: row.departureTime || null,
        name: [type === 'Other' ? 'Transfer' : type, ends && row.departureLocation ? `from ${row.departureLocation}` : '', ends && row.arrivalLocation ? `to ${row.arrivalLocation}` : ''].filter(Boolean).join(' ') };
    }),
    stays: lodgings.filter((row) => row.status !== 'Cancelled').map((row) => ({ checkIn: blogDateOnly(row.check_in_date), checkOut: blogDateOnly(row.check_out_date), name: row.name ?? '', address: row.address ?? '',
      location: point(row.lat, row.lng) })),
  };
};

const completedDates = (itinerary: DraftItinerary): string[] =>
  [...itinerary.activities, ...itinerary.transfers].filter((row) => row.status === 'Completed' && row.date).map((row) => row.date);

/** Why a day can't be drafted, or null when it can. Records of earlier drafts are checked separately. */
export const dayObstacle = (localDate: string, input: { people: DraftPeople; content: BlogDraftContent; itinerary: DraftItinerary; explicit: boolean }): 'OUTSIDE_TRIP' | 'NOT_OVER' | 'HAS_TEXT' | 'NOTHING_TO_USE' | null => {
  const { frame, today } = input.people;
  if ((frame.startDate && localDate < frame.startDate) || (frame.endDate && localDate > frame.endDate)) return 'OUTSIDE_TRIP';
  const photos = input.content.photos.filter((photo) => photo.localDate === localDate);
  if (localDate > today || (localDate === today && !photos.some(photo => isUsablePhoto(photo, input.people)))) return 'NOT_OVER';
  if (!input.explicit && input.content.writtenDates.has(localDate)) return 'HAS_TEXT';
  return photos.some((photo) => isUsablePhoto(photo, input.people)) || completedDates(input.itinerary).includes(localDate) ? null : 'NOTHING_TO_USE';
};

export const candidateDates = (content: BlogDraftContent, itinerary: DraftItinerary): string[] =>
  [...new Set([...content.photos.map((photo) => photo.localDate), ...completedDates(itinerary)])].sort();

// --- Pictures ---------------------------------------------------------------------------------------------

type PictureLoader = (uploaderUserId: string, assetId: string) => Promise<Omit<DraftPicture, 'photoId'>>;
/** The whole stored photo at 768 px. Encoding it again drops any metadata. */
const loadStoredPicture: PictureLoader = async (uploaderUserId, assetId) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'blog-ai-draft-'));
  try {
    const file = path.join(folder, 'photo.jpg');
    await downloadBlogObject(blogRenditionKey(uploaderUserId, assetId, 'primary.jpg'), file);
    const { data, info } = await sharp(await fs.readFile(file)).rotate().resize(PICTURE_SIZE, PICTURE_SIZE, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 75 }).toBuffer({ resolveWithObject: true });
    return { data: data.toString('base64'), mediaType: 'image/jpeg', width: info.width, height: info.height };
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
};
let pictureLoader = loadStoredPicture;
export const setDraftPictureLoaderForTesting = (loader: PictureLoader | null): void => { pictureLoader = loader ?? loadStoredPicture; };

/** Takes photos in turn from each stop, so a day with forty pictures of one place still shows the others. */
export const spreadPhotos = (groups: string[][], limit: number): string[] => {
  const chosen: string[] = [];
  for (let index = 0; chosen.length < limit && groups.some((group) => index < group.length); index += 1) {
    for (const group of groups) if (index < group.length && chosen.length < limit) chosen.push(group[index]);
  }
  return chosen;
};

// --- One day ----------------------------------------------------------------------------------------------

export interface PreparedDay {
  evidence: DayEvidence;
  pictures: DraftPicture[];
  privateNames: string[];
  photoIds: string[];
  uploaderIds: string[];
  /** Whose photos were at each stop. */
  stopUploaderIds: Map<string, string[]>;
  /** A photo's date disagrees with the day it is on. */
  hasConflict: boolean;
  usedPhotoIds: string[];
}

export const prepareDay = async (localDate: string, input: { people: DraftPeople; content: BlogDraftContent; itinerary: DraftItinerary; readerId: string; beforeLookup?: (photoIds: string[]) => Promise<void> }): Promise<PreparedDay> => {
  const { people, itinerary } = input;
  const photos = input.content.photos.filter((photo) => photo.localDate === localDate && isUsablePhoto(photo, people));
  const conflictingDates = new Set(photos.filter((photo) => {
    const captureDate = blogDateOnly(photo.capturedAt);
    return captureDate !== null && captureDate !== localDate;
  }).map((photo) => photo.id));
  const consentOf = (photo: DraftPhoto) => people.consents.get(photo.uploaderUserId)!;
  const draftLocations = await getPhotoLocations(photos.filter((photo) => !conflictingDates.has(photo.id) && consentOf(photo).keepLocations).map((photo) => photo.id));
  const locationOf = (photo: DraftPhoto) => draftLocations.get(photo.id) ?? (consentOf(photo).useSavedLocations ? photo.savedLocation : null);

  const members = await listGroupMembers(people.frame.groupId, input.readerId).catch(() => []);
  const names = [...people.memberNames, ...members.flatMap((member) => [member.guestName, member.firstName, member.lastName, [member.firstName, member.lastName].filter(Boolean).join(' ')])];
  // Someone called Florence must not remove the city from the facts.
  const travelerNames = names.filter((name): name is string => Boolean(name && name.trim().length > 1) && !people.frame.destinations.some((place) => mentions(place, name!)));
  const stays = itinerary.stays.flatMap((stay) => [stay.name, stay.address, stay.address.split(',')[0]]).map((value) => value.trim())
    .filter((value) => value.length > 3 && !people.frame.destinations.some((place) => mentions(value, place) && mentions(place, value)));
  const privateNames = [...new Set([...travelerNames, ...stays])];
  const safe = (value: string | null, length?: number) => removePrivateDetails(value, privateNames, length);

  const onDay = [...itinerary.activities.map((row) => ({ ...row, kind: 'activity' as const })), ...itinerary.transfers.map((row) => ({ ...row, kind: 'transfer' as const, location: null }))]
    .filter((row) => row.date === localDate).map((row) => ({ ...row, name: safe(row.name, 140) })).filter((row) => row.name).slice(0, 25);
  const activities: DraftActivityFacts[] = onDay.map((row) => ({ id: row.id, name: row.name, status: row.status, kind: row.kind, timeOfDay: timeOfDay(hourOf(row.startTime)) }));

  const facts = new Map(photos.map((photo) => {
    const conflict = conflictingDates.has(photo.id);
    return [photo.id, { photoId: photo.id, caption: conflict ? null : safe(photo.caption) || null,
      tags: conflict ? [] : photo.tags.map((tag) => safe(tag, 40)).filter(Boolean).slice(0, 12),
      timeOfDay: conflict ? timeOfDay(null) : timeOfDay(photoHour(photo)) }];
  }));
  const stops = (await describeStops({
    photos: photos.filter((photo) => !conflictingDates.has(photo.id)).map((photo) => ({ id: photo.id, caption: facts.get(photo.id)!.caption, tags: facts.get(photo.id)!.tags, hour: photoHour(photo), location: locationOf(photo), mayLookUp: consentOf(photo).lookupPlaces })),
    activities: onDay.filter((row) => row.kind === 'activity').map((row): PlaceActivity => ({ id: row.id, name: row.name, completed: row.status === 'Completed', hour: hourOf(row.startTime), location: row.location })),
    beforeLookup: input.beforeLookup,
    stays: itinerary.stays.flatMap((stay) => stay.location ?? []),
    hasUnplacedStay: itinerary.stays.some((stay) => !stay.location && (!stay.checkIn || stay.checkIn <= localDate) && (!stay.checkOut || stay.checkOut >= localDate)),
  })).map(stop => ({ ...stop, confirmedName: safe(stop.confirmedName, 140) || null, candidates: [],
    confirmedArticle: stop.confirmedArticle && safe(stop.confirmedArticle.title, 140) === stop.confirmedArticle.title
      ? { ...stop.confirmedArticle, summary: safe(stop.confirmedArticle.summary, 700) } : null }));

  const atStop = new Set(stops.flatMap((stop) => stop.photoIds));
  const wanted = spreadPhotos([...stops.map((stop) => stop.photoIds), photos.filter((photo) => !atStop.has(photo.id)).map((photo) => photo.id)], draftSetting('maxPhotosPerDraft', 10));
  const uploaderOf = new Map(photos.map((photo) => [photo.id, photo.uploaderUserId]));
  const pictures = (await Promise.all(wanted.map(async (photoId): Promise<DraftPicture | null> => {
    try { return { photoId, ...await pictureLoader(uploaderOf.get(photoId)!, photoId) }; }
    catch (error) { logError('[blog-ai-draft] could not read a photo', error); return null; }
  }))).filter((picture): picture is DraftPicture => picture !== null);
  const shown = new Set(pictures.map((picture) => picture.photoId));

  return {
    evidence: { localDate, destinations: people.frame.destinations.map(place => safe(place, 140)).filter(Boolean), stops, activities, photos: photos.filter((photo) => shown.has(photo.id)).map((photo) => facts.get(photo.id)!), otherPhotoCount: photos.length - shown.size },
    pictures, privateNames, photoIds: photos.map((photo) => photo.id),
    uploaderIds: [...new Set([...shown, ...atStop].map((id) => uploaderOf.get(id)!))],
    stopUploaderIds: new Map(stops.map((stop) => [stop.id, [...new Set(stop.photoIds.map((id) => uploaderOf.get(id)!))]])),
    usedPhotoIds: [...new Set([...shown, ...atStop])],
    hasConflict: pictures.some((picture) => conflictingDates.has(picture.photoId)),
  };
};
