// Choosing photos from Google Photos (Google Photos Picker API). Google shows its own picker and we receive only the
// photos the person selected there. Nothing about the connection is stored: the short-lived access token travels, sealed
// so that only this person's requests can open it, between the app and this service, and ends when they are done.
//
// Google removes a photo's location before handing it over. The date and camera details stay.
import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'crypto';
import type { Request } from 'express';
import jwt from 'jsonwebtoken';
import { recordProviderRequestCost } from '../apis/providerBudgeting';
import { reserveApiUsageOrThrow } from '../apis/usageLimiter';
import { getAuthSecret } from '../authConfig';
import { getEnvValue } from '../env';
import { logError } from '../logger';
import { cleanCaptureMetadata, readPhotoMetadata, type CaptureMetadata } from '../utils/photoMetadata';
import { isFeatureEnabled } from './entitlementService';
import { reserveRequestRateLimits } from './httpRateLimitService';

export const GOOGLE_PHOTOS_FLAG = 'google_photos_picker';
export const MAX_GOOGLE_PHOTOS = 30;
const SCOPE = 'https://www.googleapis.com/auth/photospicker.mediaitems.readonly';
const API = 'https://photospicker.googleapis.com/v1';
const MAX_PHOTO_BYTES = 20 * 1024 * 1024;
const STATE_ISSUER = 'travel-itinerary-app-google-photos';

export class GooglePhotosError extends Error {
  constructor(message: string, public readonly status: number, public readonly code: string) {
    super(message);
    this.name = 'GooglePhotosError';
  }
}
const expired = () => new GooglePhotosError('Your Google Photos connection has ended. Please start again.', 410, 'GOOGLE_PHOTOS_EXPIRED');
const unavailable = () => new GooglePhotosError('Google Photos is not responding. Please try again.', 502, 'GOOGLE_PHOTOS_UNAVAILABLE');

export const isGooglePhotosAvailable = async (): Promise<boolean> =>
  Boolean(getEnvValue('GOOGLE_CLIENT_ID') && getEnvValue('GOOGLE_CLIENT_SECRET')) && await isFeatureEnabled(GOOGLE_PHOTOS_FLAG);

// ---- Approval at Google ----------------------------------------------------------------------

type State = { userId: string; redirectUri: string };
export const readGooglePhotosState = (state: string): State | null => {
  try { return jwt.verify(state, getAuthSecret(), { issuer: STATE_ISSUER }) as State; } catch { return null; }
};
const callbackUrl = (req: Request): string =>
  getEnvValue('GOOGLE_PHOTOS_CALLBACK_URL', { defaultValue: `${req.protocol}://${req.get('host')}/api/photos/google/callback` })!;

export const googlePhotosConsentUrl = (req: Request, userId: string, redirectUri: string): string => {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: getEnvValue('GOOGLE_CLIENT_ID', { required: true })!, redirect_uri: callbackUrl(req), response_type: 'code', scope: SCOPE,
    // No refresh token: access ends by itself within the hour.
    access_type: 'online', prompt: 'select_account',
    state: jwt.sign({ userId, redirectUri, nonce: randomUUID() }, getAuthSecret(), { expiresIn: '10m', issuer: STATE_ISSUER }),
  }).toString();
  return url.toString();
};

const callGoogle = async (caller: string, url: string, init: RequestInit = {}): Promise<Response> => {
  await reserveApiUsageOrThrow({ provider: 'GOOGLE_PHOTOS', caller });
  await recordProviderRequestCost({ provider: 'GOOGLE_PHOTOS' });
  return fetch(url, { ...init, signal: AbortSignal.timeout(30_000) }).catch((err) => { logError(`[google-photos] ${caller} failed`, err); throw unavailable(); });
};
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const readJson = async <T>(response: Response): Promise<T> => {
  if (response.ok) return await response.json() as T;
  const body = await response.json().catch(() => ({})) as { error?: { status?: string } | string };
  const reason = typeof body.error === 'string' ? body.error : body.error?.status;
  if (reason === 'FAILED_PRECONDITION') throw new GooglePhotosError('That Google account does not use Google Photos. Try another account.', 409, 'NO_GOOGLE_PHOTOS');
  if (response.status === 401 || response.status === 404 || reason === 'invalid_grant') throw expired();
  // Never the body: it can repeat what was sent.
  logError(`[google-photos] Google answered ${response.status} ${reason ?? ''}`, null);
  throw unavailable();
};

// ---- The sealed session ----------------------------------------------------------------------

type Session = { kind: 'session'; exp: number; token: string; id: string };
type Reference = { kind: 'photo'; exp: number; url: string; mimeType: string; name: string; found: CaptureMetadata };
const keyOf = (userId: string) => createHmac('sha256', getAuthSecret()).update(`google-photos:${userId}`).digest();
const seal = (userId: string, value: Session | Reference): string => {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', keyOf(userId), iv);
  return Buffer.concat([iv, cipher.update(JSON.stringify(value)), cipher.final(), cipher.getAuthTag()]).toString('base64url');
};
const open = <T extends Session | Reference>(userId: string, sealed: unknown, kind: T['kind']): T => {
  try {
    const bytes = Buffer.from(String(sealed), 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', keyOf(userId), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(-16));
    const value = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString()) as T;
    if (value.kind === kind && value.exp > Date.now()) return value;
  } catch { /* Not ours, not theirs, or changed. */ }
  throw expired();
};

const seconds = (value: unknown, fallback: number): number => {
  const found = Number(/^(\d+(?:\.\d+)?)s$/.exec(String(value ?? ''))?.[1]);
  return Number.isFinite(found) && found > 0 ? found : fallback;
};
type PickerSession = { id: string; pickerUri: string; pollingConfig?: { pollInterval?: string }; mediaItemsSet?: boolean };

/** Finishes the approval for the signed-in person, only if they started it, and opens a picker for them. */
export const startGooglePhotos = async (req: Request, userId: string, code: string, state: string) => {
  const started = readGooglePhotosState(state);
  if (!code || !started) throw expired();
  if (started.userId !== userId) throw new GooglePhotosError('This was started from a different WanderBunnies account. Please start again.', 403, 'GOOGLE_PHOTOS_OTHER_ACCOUNT');
  const grant = await readJson<{ access_token?: string; expires_in?: number; scope?: string }>(await callGoogle('PHOTOS_PICKER_OAUTH', 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ code, client_id: getEnvValue('GOOGLE_CLIENT_ID', { required: true })!, client_secret: getEnvValue('GOOGLE_CLIENT_SECRET', { required: true })!, redirect_uri: callbackUrl(req), grant_type: 'authorization_code' }),
  }));
  // Google lets people leave a permission unticked.
  if (!grant.access_token || !String(grant.scope ?? '').split(' ').includes(SCOPE)) throw new GooglePhotosError('Google Photos access was not allowed, so no photos can be chosen.', 403, 'GOOGLE_PHOTOS_NOT_ALLOWED');
  const session = await readJson<PickerSession>(await callGoogle('PHOTOS_PICKER_SESSION', `${API}/sessions`, {
    method: 'POST', headers: { ...bearer(grant.access_token), 'Content-Type': 'application/json' }, body: JSON.stringify({ pickingConfig: { maxItemCount: String(MAX_GOOGLE_PHOTOS) } }),
  }));
  const picker = new URL(session.pickerUri);
  if (picker.protocol !== 'https:' || !/(^|\.)google\.com$/.test(picker.hostname)) throw unavailable();
  return {
    session: seal(userId, { kind: 'session', exp: Date.now() + Math.min(3600, Number(grant.expires_in) || 3600) * 1000, token: grant.access_token, id: session.id }),
    pickerUri: session.pickerUri, pollSeconds: seconds(session.pollingConfig?.pollInterval, 5), maxPhotos: MAX_GOOGLE_PHOTOS,
  };
};

type PickedItem = { type?: string; createTime?: string; mediaFile?: { baseUrl?: string; mimeType?: string; filename?: string; mediaFileMetadata?: {
  cameraMake?: string; cameraModel?: string; photoMetadata?: { focalLength?: number; apertureFNumber?: number; isoEquivalent?: number; exposureTime?: string } } } };

/** What Google says about a photo, for files that say nothing themselves. Its time is UTC, so a date can be a day out. */
const googleMetadata = ({ createTime, mediaFile }: PickedItem): CaptureMetadata => {
  const { cameraMake, cameraModel, photoMetadata: photo } = mediaFile?.mediaFileMetadata ?? {};
  return cleanCaptureMetadata({
    capturedAt: createTime?.slice(0, 19),
    photoDetails: { cameraMake, cameraModel, focalLengthMm: photo?.focalLength, aperture: photo?.apertureFNumber, iso: photo?.isoEquivalent, exposureSeconds: seconds(photo?.exposureTime, 0) },
  });
};

/** Whether the person has finished choosing, and what they chose. */
export const checkGooglePhotos = async (userId: string, sealed: unknown) => {
  const session = open<Session>(userId, sealed, 'session');
  const current = await readJson<PickerSession>(await callGoogle('PHOTOS_PICKER_POLL', `${API}/sessions/${encodeURIComponent(session.id)}`, { headers: bearer(session.token) }));
  if (!current.mediaItemsSet) return { done: false as const, pollSeconds: seconds(current.pollingConfig?.pollInterval, 5) };
  const items: PickedItem[] = [];
  let pageToken = '';
  do {
    const query = new URLSearchParams({ sessionId: session.id, pageSize: '100', ...(pageToken ? { pageToken } : {}) });
    const page = await readJson<{ mediaItems?: PickedItem[]; nextPageToken?: string }>(await callGoogle('PHOTOS_ALBUM_LIST', `${API}/mediaItems?${query}`, { headers: bearer(session.token) }));
    items.push(...page.mediaItems ?? []);
    pageToken = page.nextPageToken ?? '';
  } while (pageToken && items.length < MAX_GOOGLE_PHOTOS);
  const photos = items.slice(0, MAX_GOOGLE_PHOTOS).filter((item) => item.type === 'PHOTO' && item.mediaFile?.baseUrl);
  return {
    done: true as const, skippedVideos: items.filter((item) => item.type === 'VIDEO').length,
    photos: photos.map((item) => seal(userId, { kind: 'photo', exp: session.exp, url: item.mediaFile!.baseUrl!, mimeType: String(item.mediaFile!.mimeType ?? ''), name: String(item.mediaFile!.filename ?? 'photo').slice(0, 200), found: googleMetadata(item) })),
  };
};

const download = async (reference: Reference, token: string, size: string): Promise<Buffer | null> => {
  const url = new URL(reference.url);
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.googleusercontent.com')) throw unavailable();
  const response = await callGoogle('PHOTOS_MEDIA_FETCH', `${reference.url}=${size}`, { headers: bearer(token) });
  if (response.status === 401 || response.status === 403) throw expired();
  if (!response.ok || !response.body) throw unavailable();
  // Counted while it arrives: the size Google announces is not to be relied on.
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    bytes += chunk.length;
    if (bytes > MAX_PHOTO_BYTES) return null;
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
};

/** One chosen photo as a JPEG or PNG, with the details its original file has. */
export const fetchGooglePhoto = async (userId: string, sealedSession: unknown, sealedPhoto: unknown): Promise<{ bytes: Buffer; mimeType: string; name: string; metadata: CaptureMetadata }> => {
  const session = open<Session>(userId, sealedSession, 'session'), reference = open<Reference>(userId, sealedPhoto, 'photo');
  await reserveRequestRateLimits({ name: 'google_photos_fetch', identities: [`user:${userId}`], limit: 300, windowMs: 60 * 60_000 });
  const original = await download(reference, session.token, 'd');
  const read = original ? readPhotoMetadata(new Uint8Array(original).buffer) : {};
  const metadata = { ...reference.found, ...read, photoDetails: { ...reference.found.photoDetails, ...read.photoDetails } };
  const usable = original && ['image/jpeg', 'image/png'].includes(reference.mimeType);
  // HEIC and other formats, or a very large file: Google makes a JPEG.
  const bytes = usable ? original : await download(reference, session.token, 'w4096-h4096');
  if (!bytes?.length) throw new GooglePhotosError('This photo is too large to add.', 413, 'PHOTO_TOO_LARGE');
  const png = bytes.length > 4 && bytes.readUInt32BE(0) === 0x89504e47;
  if (!png && !(bytes.length > 2 && bytes.readUInt16BE(0) === 0xffd8)) throw new GooglePhotosError('This photo\'s format can\'t be added.', 415, 'PHOTO_UNSUPPORTED');
  return { bytes, mimeType: png ? 'image/png' : 'image/jpeg', metadata, name: usable ? reference.name : `${reference.name.replace(/\.[^.]*$/, '')}.${png ? 'png' : 'jpg'}` };
};

/** Google limits how many pickers a person can have open, so ours is closed when we are done with it. */
export const closeGooglePhotos = async (userId: string, sealed: unknown): Promise<void> => {
  const session = open<Session>(userId, sealed, 'session');
  await callGoogle('PHOTOS_PICKER_POLL', `${API}/sessions/${encodeURIComponent(session.id)}`, { method: 'DELETE', headers: bearer(session.token) });
};
