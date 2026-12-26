import { FieldPath, FieldValue } from 'firebase-admin/firestore';
import { getDb } from '../db.firebase';
import { isUntouchedFragment } from './generatedFragment';
import { SUMMARY_SORT_KEY, storyPlainText, summaryCounts, summaryHtml, summaryStoryId, type SummaryOutcome } from './legacySummary';

export type SummaryDay = {
  tripId: string; localDate: string; summary?: string | null; summaryAuthorUserId?: string;
  summaryConvertedAt?: string; updatedAt?: string; createdAt?: string;
};

/**
 * Files a day summary as story text. Without an author it is the day's original summary, credited to nobody; with one
 * it is a later summary sent by an older app, whose repeated saves update the same entry until someone edits it.
 * Reads now and writes later, because a Firestore transaction must finish its reads first.
 */
export const planSummaryStory = async (
  tx: FirebaseFirestore.Transaction, dayId: string, day: SummaryDay, text: string | null | undefined,
  author: string | null, dryRun = false,
): Promise<{ outcome: SummaryOutcome; write: () => void }> => {
  const done = (outcome: SummaryOutcome) => ({ outcome, write: () => {} });
  if (!text?.trim()) return done('empty');
  const db = getDb(), body = summaryHtml(text);
  let id = author ? summaryStoryId(dayId, `author:${author}`) : summaryStoryId(dayId, body);
  let ref = db.collection('blog_items').doc(id);
  const items = await tx.get(db.collection('blog_items').where('blogDayId', '==', dayId));
  let target = await tx.get(ref);
  const updatesDraft = Boolean(author && target.exists && target.get('deletedAt') == null && Number(target.get('version')) === 1);
  if (author && target.exists && !updatesDraft) {
    id = summaryStoryId(dayId, body);
    ref = db.collection('blog_items').doc(id);
    target = await tx.get(ref);
  }
  if ((target.exists && !updatesDraft) || items.docs.some(doc => {
    const item = doc.data();
    return item.kindKey === 'core.text' && item.audience === 'public' && item.deletedAt == null && storyPlainText(String(item.body ?? '')) === storyPlainText(body);
  })) return done('duplicate');
  let owner = author;
  if (!owner) {
    const trip = (await tx.get(db.collection('trips').doc(day.tripId))).data();
    if (trip?.groupId) owner = (await tx.get(db.collection('groups').doc(String(trip.groupId)))).data()?.ownerId ?? null;
  }
  if (!owner) return done('missingAuthor');
  if (dryRun) return done('converted');
  const now = new Date().toISOString();
  if (updatesDraft) return { outcome: 'converted', write: () => tx.update(ref, { body, updatedAt: now }) };
  // Old text must not look like a new post in the home feed.
  const createdAt = author ? now : day.updatedAt ?? day.createdAt ?? now;
  return { outcome: 'converted', write: () => tx.create(ref, {
    id, tripId: day.tripId, blogDayId: dayId, localDate: day.localDate, kindKey: 'core.text',
    schemaVersion: 1, audience: 'public', sortKey: SUMMARY_SORT_KEY, authorUserId: owner, lastEditorUserId: owner,
    originSourceType: author ? 'summary_story' : 'legacy_summary', sourceType: author ? 'summary_story' : 'legacy_summary',
    version: 1, body, tags: [], audienceListIds: [], createdAt, updatedAt: now, deletedAt: null,
  }) };
};

export const migrateBlogSummaries = async (dryRun: boolean) => {
  const db = getDb(), counts = summaryCounts();
  let cursor: FirebaseFirestore.QueryDocumentSnapshot | undefined;
  do {
    const query = db.collection('blog_days').orderBy(FieldPath.documentId()).limit(200);
    const page = await (cursor ? query.startAfter(cursor) : query).get();
    cursor = page.docs.at(-1);
    for (const candidate of page.docs) {
      if (!candidate.get('summary')) { counts.empty += 1; continue; }
      const outcome = await db.runTransaction(async tx => {
        const day = (await tx.get(candidate.ref)).data() as SummaryDay | undefined;
        if (!day) return 'empty';
        if (day.summaryConvertedAt) return 'alreadyConverted';
        const plan = await planSummaryStory(tx, candidate.id, day, day.summary, day.summaryAuthorUserId ?? null, dryRun);
        if (!dryRun && (plan.outcome === 'converted' || plan.outcome === 'duplicate')) {
          plan.write();
          tx.update(candidate.ref, { summaryConvertedAt: new Date().toISOString() });
          tx.set(db.collection('trip_blogs').doc(day.tripId), { contentRevision: FieldValue.increment(1) }, { merge: true });
        }
        return plan.outcome;
      });
      counts[outcome] += 1;
    }
  } while (cursor);
  let after: FirebaseFirestore.QueryDocumentSnapshot | undefined;
  do {
    const query = db.collection('blog_items').where('sourceType', '==', 'itinerary_detail').orderBy(FieldPath.documentId()).limit(500);
    const page = await (after ? query.startAfter(after) : query).get();
    after = page.docs.at(-1);
    for (const doc of page.docs) {
      if (doc.get('deletedAt') == null) counts[isUntouchedFragment(doc.data()) ? 'hiddenFragments' : 'keptFragments'] += 1;
    }
  } while (after);
  return counts;
};
