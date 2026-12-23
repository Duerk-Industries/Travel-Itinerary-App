import { z } from 'zod';
import { ensureUserInTrip, getCurrentDbProvider } from '../db';
import { getDb } from '../db.firebase';
import { queryBlog } from '../db.postgres';
import { logError } from '../logger';
import { normalizeItineraryStatus } from '../utils/itineraryStatus';
import { reserveApiUsageOrThrow } from '../apis/usageLimiter';
import type { JournalDetails, JournalFact, JournalFactKind, PublishedJournalFact } from '../blog/types';

const sources = { activity: 'tours', transport: 'flights', stay: 'lodgings' } as const;
const reference = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const isUuid = (id: string) => /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id);
const routeUrl = z.string().max(500).url().refine(value => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch { return false; }
});
const fact = z.object({
  sourceId: reference,
  kind: z.enum(['activity','transport','stay']),
  label: z.string().trim().min(1).max(120),
  tip: z.string().trim().max(500).optional(),
  durationMinutes: z.number().int().positive().max(10080).optional(),
  distanceKm: z.number().positive().max(20000).optional(),
  elevationGainM: z.number().int().nonnegative().max(10000).optional(),
  routeUrl: routeUrl.optional(),
  copyable: z.boolean().optional(),
}).strict();
const details = z.object({ facts: z.array(fact).max(12), recap: z.boolean() }).strict();
const key = ({kind, sourceId}: Pick<JournalFact, 'kind' | 'sourceId'>) => kind + ':' + sourceId;

/** Resolve only identity and status, in batches, against the actual trip. */
async function currentStatuses(tripId: string, facts: JournalFact[]) {
  const rows = new Map<string, PublishedJournalFact['status']>();
  const requested = [...new Map(facts.map(entry => [key(entry),entry])).values()];
  if (!requested.length) return rows;
  await reserveApiUsageOrThrow({provider:'TRIP_BLOG_SOCIAL_STORAGE',caller:'DATABASE_READ_UNIT',
    units: requested.length, requireConfiguredLimit:true});
  // Only for a row that exists: older items have no status, and count as booked like everywhere else.
  const set = (entry: JournalFact, value: unknown) => {
    const status = normalizeItineraryStatus(value);
    if (status !== 'Cancelled') rows.set(key(entry), status === 'Completed' ? 'Completed' : 'Planned');
  };
  if (getCurrentDbProvider() === 'firebase') {
    const db = getDb();
    for (let offset = 0; offset < requested.length; offset += 100) {
      const batch = requested.slice(offset,offset + 100);
      const docs = await db.getAll(...batch.map(entry => db.collection(sources[entry.kind]).doc(entry.sourceId)));
      docs.forEach((doc,i) => {
        const row = doc.data();
        if (row && (row.tripId ?? row.trip_id) === tripId) set(batch[i],row.status);
      });
    }
  } else {
    await Promise.all((Object.keys(sources) as JournalFactKind[]).map(async kind => {
      const ids = requested.filter(entry => entry.kind === kind && isUuid(entry.sourceId)).map(entry => entry.sourceId);
      if (!ids.length) return;
      const placeholders = ids.map((_,i) => '$' + (i+2)).join(',');
      const { rows: matches } = await queryBlog<{id:string;status:unknown}>(
        'SELECT id,status FROM ' + sources[kind] + ' WHERE trip_id=$1 AND id IN (' + placeholders + ')', [tripId,...ids]);
      const status = new Map(matches.map(row => [row.id,row.status]));
      for (const entry of requested.filter(entry => entry.kind === kind && status.has(entry.sourceId))) set(entry,status.get(entry.sourceId));
    }));
  }
  return rows;
}

export async function readJournalDetails(tripId: string, userId: string, value: unknown): Promise<JournalDetails | null | undefined> {
  if (value === undefined) return undefined;
  if (!(await ensureUserInTrip(tripId,userId))) throw new Error('Not authorized to edit this trip');
  if (value === null) return null;
  const result = details.safeParse(value);
  if (!result.success) throw new Error('Journal facts must be valid and contain an editable label');
  const { facts } = result.data;
  if (new Set(facts.map(key)).size !== facts.length) throw new Error('Journal facts must be linked to distinct itinerary items');
  const statuses = await currentStatuses(tripId, facts);
  if (facts.some(entry => !statuses.has(key(entry)))) throw new Error('An itinerary source was not found or was cancelled');
  return result.data;
}

type JournalItem = { journalDetails?: JournalDetails | null; journalFacts?: PublishedJournalFact[]; journalRecap?: boolean };

export async function projectJournalDetails(tripId: string, items: JournalItem[], retainEditorFields = false) {
  const entries = items.filter(item => item.journalDetails);
  if (!entries.length) return;
  const statuses = await currentStatuses(tripId,entries.flatMap(item => item.journalDetails?.facts ?? [])).catch(error => {
    logError('[blog] could not resolve itinerary facts',error);
    return new Map<string,PublishedJournalFact['status']>();
  });
  for (const item of entries) {
    const details = item.journalDetails!;
    if (!retainEditorFields) delete item.journalDetails;
    item.journalRecap = details.recap;
    item.journalFacts = details.facts.flatMap(entry => {
      const status = statuses.get(key(entry));
      if (!status) return [];
      const { sourceId: _, copyable, ...safe } = entry;
      return [{ ...safe, status, copyable: details.recap && entry.kind === 'activity' && Boolean(copyable) }];
    });
  }
}


export async function readCopyableRecapFacts(tripId: string, itemId: string): Promise<PublishedJournalFact[]> {
  if (!isUuid(itemId)) return [];
  let journalDetails: JournalDetails | null | undefined;
  if (getCurrentDbProvider() === 'firebase') {
    const item = (await getDb().collection('blog_items').doc(itemId).get()).data();
    if (item?.tripId === tripId && item.audience === 'public' && !item.deletedAt) journalDetails = item.journalDetails;
  } else {
    journalDetails = (await queryBlog<{journal_details:JournalDetails|null}>(
      "SELECT journal_details FROM blog_items WHERE id=$1 AND trip_id=$2 AND audience='public' AND deleted_at IS NULL",[itemId,tripId])).rows[0]?.journal_details;
  }
  if (!journalDetails?.recap) return [];
  const item: JournalItem = { journalDetails };
  await projectJournalDetails(tripId,[item]);
  return (item.journalFacts ?? []).filter(fact => fact.copyable);
}
