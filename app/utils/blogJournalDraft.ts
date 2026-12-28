import { screenFetch as fetch } from '../cache/screenFetch';
import { Platform } from 'react-native';
import type { JournalDetails } from '../../server/src/blog/types';
import type { BlogAudienceChoice } from '../tabs/audienceLists';
import type { PickedMediaFile } from './blogUpload';
import { createIdempotencyKey } from './idempotencyKey';
import { readAsync, removeAsync, writeAsyncOrThrow } from './persistentStorage';

export type JournalDraft = {
  dayDate: string;
  body: string;
  tags: string;
  audience: BlogAudienceChoice;
  journalDetails: JournalDetails;
  idempotencyKey: string;
};
type PendingPhoto = Omit<PickedMediaFile,'blob'> & { previewUri: string; uploadKey: string; dayDate: string };
/** `newByDay` holds the caption of the new mosaic each day's photos make; `existing` is one they are being added to. */
export type MosaicChoice = { newByDay?: Record<string,string>; existing?: { id: string; dayDate: string; caption?: string | null; photoCount: number } | null };
type PendingPhotos = { photos: PendingPhoto[]; audience: BlogAudienceChoice; tags: string[]; mosaics?: MosaicChoice };

const scope = (account: string, trip: string) => `wanderbunnies.blog-offline.v1:${account}:${trip}`;
const noteKey = (account: string, trip: string, date?: string) => scope(account,trip) + ':note' + (date ? `:${date}` : '');
const photosKey = (account: string, trip: string) => scope(account,trip) + ':photos';
const read = async <T>(key: string): Promise<T | null> => {
  try { return JSON.parse(await readAsync(key) ?? 'null'); }
  catch { return null; }
};

/** Opening the note editor is not writing: only a draft with something in it is worth coming back to. */
export const isEmptyJournalDraft = ({ body, tags, journalDetails }: Pick<JournalDraft,'body'|'tags'|'journalDetails'>): boolean =>
  !body.replace(/<[^>]*>/g,'').replace(/&nbsp;/g,' ').trim() && !tags.trim() && !journalDetails.recap && !journalDetails.facts.length;

export const loadJournalDraft = async (account: string, trip: string, date?: string) => {
  const saved = await read<JournalDraft>(noteKey(account, trip, date));
  if (saved || !date) return saved;
  const legacy = await read<JournalDraft>(noteKey(account, trip));
  return legacy?.dayDate === date ? legacy : null;
};
export const saveJournalDraft = (account: string, trip: string, draft: JournalDraft, date?: string) =>
  writeAsyncOrThrow(noteKey(account, trip, date), JSON.stringify(draft));
export const removeJournalDraft = async (account: string, trip: string, date?: string) => {
  await removeAsync(noteKey(account, trip, date));
  if (date && (await read<JournalDraft>(noteKey(account, trip)))?.dayDate === date) {
    await removeAsync(noteKey(account, trip));
  }
};

const directory = async (account: string, trip?: string) => {
  const { Directory, Paths } = await import('expo-file-system');
  return new Directory(Paths.document,'blog-upload-drafts',encodeURIComponent(account),
    ...(trip ? [encodeURIComponent(trip)] : []));
};

export const loadPendingBlogPhotos = (account: string, trip: string) =>
  Platform.OS === 'web' ? Promise.resolve(null) : read<PendingPhotos>(photosKey(account,trip));

export async function persistPendingBlogPhotos(account: string, trip: string, selections: Array<{file: PickedMediaFile; dayDate: string}>, audience: BlogAudienceChoice, tags: string[], mosaics?: MosaicChoice) {
  if (Platform.OS === 'web') return;
  const { File } = await import('expo-file-system');
  if (selections.length > 20 || selections.reduce((sum,entry) => sum + entry.file.size,0) > 100 * 1024 * 1024)
    throw new Error('Save a batch of up to 20 files and 100 MB for offline retry.');
  const folder = await directory(account,trip);
  folder.create({ intermediates:true,idempotent:true });
  const photos = selections.map(({file,dayDate}) => {
    if (!file.previewUri) throw new Error('This file cannot be reopened. Pick it from your library again.');
    const uploadKey = file.uploadKey ?? createIdempotencyKey('blog-photo');
    const copy = new File(folder,uploadKey);
    if (!copy.exists) new File(file.previewUri).copy(copy);
    return { previewUri:copy.uri, uploadKey, dayDate, size:copy.size, mimeType:file.mimeType,
      name:file.name, capturedAt:file.capturedAt, capturedLat:file.capturedLat, capturedLng:file.capturedLng, photoDetails:file.photoDetails, caption:file.caption, useSelectedDay:file.useSelectedDay };
  });
  await writeAsyncOrThrow(photosKey(account,trip),JSON.stringify({photos,audience,tags,mosaics} satisfies PendingPhotos));
}

export async function reopenPendingBlogPhotos(account: string, trip: string) {
  const draft = await loadPendingBlogPhotos(account,trip);
  if (!draft) return null;
  const { File } = await import('expo-file-system');
  // iOS moves the app's folder on every update, so the path saved with the draft can't be trusted.
  const folder = await directory(account,trip);
  const files = await Promise.all(draft.photos.map(async photo => {
    const copy = new File(folder,photo.uploadKey);
    if (!copy.exists) throw new Error('A file is missing. Discard this upload and pick the files again.');
    const blob = await (await fetch(copy.uri)).blob();
    return { ...photo, previewUri:copy.uri, blob };
  }));
  return { ...draft, files };
}

export async function discardPendingBlogPhotos(account: string, trip: string) {
  if (Platform.OS !== 'web') {
    const folder = await directory(account,trip);
    if (folder.exists) folder.delete();
  }
  await removeAsync(photosKey(account,trip));
}

export async function clearBlogPhotoDraftAccount(account: string) {
  if (Platform.OS === 'web') return;
  const folder = await directory(account);
  if (folder.exists) folder.delete();
}

