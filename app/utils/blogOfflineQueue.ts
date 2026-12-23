import type { JournalDetails } from '../../server/src/blog/types';
import type { BlogAudienceChoice } from '../tabs/audienceLists';
import { readAsync, removeAsyncOrThrow as removeAsync, writeAsyncOrThrow as writeAsync } from './persistentStorage';
import { clearBlogPhotoDraftAccount } from './blogJournalDraft';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { canAccessWebStorage } from './persistentStorage';

export type OfflineBlogEntry = {
  id: string;
  accountId: string;
  tripId: string;
  dayDate: string;
  body: string;
  /** Who the author chose to show it to; missing (saved by an older version) means everyone. */
  audience?: BlogAudienceChoice;
  journalDetails?: JournalDetails;
  tags?: string[];
  createdAt: string;
  attempts: number;
};

const PREFIX = 'wanderbunnies.blog-offline.v1';
const keyFor = (accountId: string, tripId: string): string => `${PREFIX}:${accountId}:${tripId}`;
const writes = new Map<string, Promise<unknown>>();
const flushes = new Map<string, Promise<{remaining:OfflineBlogEntry[];sent:number}>>();
async function editQueue<T>(key: string, work: () => Promise<T>): Promise<T> {
  const next = (writes.get(key) ?? Promise.resolve()).catch(() => undefined).then(work);
  writes.set(key,next);
  try { return await next; }
  finally { if (writes.get(key) === next) writes.delete(key); }
}
const validDate = (value: unknown): value is string => /^\d{4}-\d{2}-\d{2}$/.test(String(value ?? ''));

const parse = (raw: string | null, now: number, retentionDays: number): OfflineBlogEntry[] => {
  try {
    const rows = JSON.parse(raw ?? '[]');
    if (!Array.isArray(rows)) return [];
    const cutoff = now - retentionDays * 86_400_000;
    return rows.filter((row) => row && typeof row.id === 'string' && typeof row.accountId === 'string' && typeof row.tripId === 'string' && validDate(row.dayDate) && typeof row.body === 'string' && Date.parse(row.createdAt) >= cutoff);
  } catch {
    return [];
  }
};

export const listOfflineBlogEntries = async (accountId: string, tripId: string, retentionDays = 7): Promise<OfflineBlogEntry[]> =>
  parse(await readAsync(keyFor(accountId, tripId)), Date.now(), retentionDays);

export const enqueueOfflineBlogEntry = async (input: Omit<OfflineBlogEntry, 'id' | 'createdAt' | 'attempts'>, maxEntries = 25, retentionDays = 7, idempotencyKey?: string): Promise<OfflineBlogEntry[]> => {
  if (!input.accountId || !input.tripId || !validDate(input.dayDate) || !input.body.trim() || input.body.length > 100_000) throw new Error('Invalid offline blog entry');
  return editQueue(keyFor(input.accountId,input.tripId),async () => {
    const current = await listOfflineBlogEntries(input.accountId, input.tripId, retentionDays);
    if (idempotencyKey && current.some(row => row.id === idempotencyKey)) return current;
    if (current.length >= maxEntries) throw new Error(`Offline queue is full (${maxEntries} entries)`);
    const row: OfflineBlogEntry = { ...input, id: idempotencyKey ?? `offline-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`, createdAt: new Date().toISOString(), attempts: 0 };
    const next = [...current, row];
    await writeAsync(keyFor(input.accountId, input.tripId), JSON.stringify(next));
    return next;
  });
};

/** The server answered and refused this one entry. The others can still be sent. */
export class OfflineEntryRefused extends Error {}

export const flushOfflineBlogEntries = async (
  accountId: string,
  tripId: string,
  send: (entry: OfflineBlogEntry) => Promise<void>,
  retentionDays = 7
): Promise<{ remaining: OfflineBlogEntry[]; sent: number }> => {
  const key = keyFor(accountId,tripId);
  const active = flushes.get(key);
  if (active) return active;
  const run = async () => {
    const queued = await listOfflineBlogEntries(accountId, tripId, retentionDays);
    const sentIds = new Set<string>();
    const failedIds = new Set<string>();
    let sent = 0;
    let networkBlocked = false;
    for (const row of queued) {
      if (networkBlocked) break;
      try {
        await send(row);
        sent += 1;
        sentIds.add(row.id);
      } catch (error) {
        networkBlocked = !(error instanceof OfflineEntryRefused);
        failedIds.add(row.id);
      }
    }
    return editQueue(key,async () => {
      const current = await listOfflineBlogEntries(accountId,tripId,retentionDays);
      const remaining = current.filter(row => !sentIds.has(row.id))
        .map(row => failedIds.has(row.id) ? {...row,attempts:row.attempts+1} : row);
      if (remaining.length) await writeAsync(key,JSON.stringify(remaining));
      else await removeAsync(key);
      return { remaining,sent };
    });
  };
  const pending = run();
  flushes.set(key,pending);
  try { return await pending; }
  finally { flushes.delete(key); }
};

export const clearOfflineBlogEntries = (accountId: string, tripId: string): Promise<void> => removeAsync(keyFor(accountId, tripId));

export const clearOfflineBlogAccount = async (accountId: string): Promise<void> => {
  if (!accountId) return;
  const prefix = `${PREFIX}:${accountId}:`;
  if (canAccessWebStorage()) {
    const keys: string[] = [];
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (key?.startsWith(prefix)) keys.push(key);
    }
    keys.forEach((key) => window.localStorage.removeItem(key));
    return;
  }
  try {
    const keys = (await AsyncStorage.getAllKeys()).filter((key) => key.startsWith(prefix));
    if (keys.length) await AsyncStorage.multiRemove(keys);
  } catch {
    // Logout must continue even if device storage is unavailable.
  }
  await clearBlogPhotoDraftAccount(accountId).catch(() => undefined);
};
