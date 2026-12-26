import type { PoolClient } from 'pg';
import { queryBlog, withBlogTransaction } from '../db.postgres';
import { isUntouchedFragment } from './generatedFragment';
import { SUMMARY_SORT_KEY, storyPlainText, summaryCounts, summaryHtml, summaryStoryId, type SummaryOutcome } from './legacySummary';

export type LegacySummaryDay = {
  id: string; trip_id: string; summary: string | null; summary_converted_at: Date | null;
  summary_author_user_id?: string | null; updated_at: Date;
};

/**
 * Files a day summary as story text. Without an author it is the day's original summary, credited to nobody; with one
 * it is a later summary sent by an older app, whose repeated saves update the same entry until someone edits it.
 */
export const writeSummaryStory = async (
  client: PoolClient, day: LegacySummaryDay, text: string | null, author: string | null, dryRun = false,
): Promise<SummaryOutcome> => {
  if (!text?.trim()) return 'empty';
  const body = summaryHtml(text);
  const existing = await client.query<{ body: string }>(
    `SELECT t.body FROM blog_items i JOIN blog_text_contents t ON t.item_id=i.id
      WHERE i.blog_day_id=$1 AND i.kind_key='core.text' AND i.audience='public' AND i.deleted_at IS NULL`, [day.id]);
  if (existing.rows.some(item => storyPlainText(item.body) === storyPlainText(body))) return 'duplicate';
  const owner = author ?? (await client.query<{ owner_id: string }>(
    'SELECT g.owner_id FROM groups g JOIN trips t ON t.group_id=g.id WHERE t.id=$1', [day.trip_id])).rows[0]?.owner_id;
  if (!owner) return 'missingAuthor';
  if (dryRun) return 'converted';
  if (author) {
    const draftId = summaryStoryId(day.id, `author:${author}`);
    const draft = (await client.query<{ version: number; deleted_at: Date | null }>('SELECT version,deleted_at FROM blog_items WHERE id=$1', [draftId])).rows[0];
    if (draft && !draft.deleted_at && Number(draft.version) === 1) {
      await client.query('UPDATE blog_text_contents SET body=$2 WHERE item_id=$1', [draftId, body]);
      await client.query('UPDATE blog_items SET updated_at=NOW() WHERE id=$1', [draftId]);
      return 'converted';
    }
    if (!draft) return insertStory(client, day, draftId, body, owner, 'summary_story', new Date());
  }
  return insertStory(client, day, summaryStoryId(day.id, body), body, owner, author ? 'summary_story' : 'legacy_summary',
    // Old text must not look like a new post in the home feed.
    author ? new Date() : day.updated_at);
};

const insertStory = async (
  client: PoolClient, day: LegacySummaryDay, id: string, body: string, owner: string, source: string, createdAt: Date,
): Promise<SummaryOutcome> => {
  const inserted = await client.query(
    `INSERT INTO blog_items(id,trip_id,blog_day_id,kind_key,schema_version,audience,sort_key,author_user_id,last_editor_user_id,origin_source_type,created_at)
     VALUES($1,$2,$3,'core.text',1,'public',$4,$5,$5,$6,$7) ON CONFLICT(id) DO NOTHING RETURNING id`,
    [id, day.trip_id, day.id, SUMMARY_SORT_KEY, owner, source, createdAt]);
  if (!inserted.rowCount) return 'duplicate';
  await client.query('INSERT INTO blog_text_contents(item_id,body) VALUES($1,$2)', [id, body]);
  return 'converted';
};

export const migrateBlogSummaries = async (dryRun: boolean) => {
  const counts = summaryCounts();
  const days = await queryBlog<{ id: string }>('SELECT id FROM blog_days WHERE summary IS NOT NULL', []);
  for (const { id } of days.rows) {
    const outcome = await withBlogTransaction(async client => {
      const day = (await client.query<LegacySummaryDay>('SELECT * FROM blog_days WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!day) return 'empty';
      if (day.summary_converted_at) return 'alreadyConverted';
      const outcome = await writeSummaryStory(client, day, day.summary, day.summary_author_user_id ?? null, dryRun);
      if (!dryRun && (outcome === 'converted' || outcome === 'duplicate')) {
        await client.query('UPDATE blog_days SET summary_converted_at=NOW() WHERE id=$1', [id]);
        await client.query('UPDATE trip_blogs SET content_revision=content_revision+1 WHERE trip_id=$1', [day.trip_id]);
      }
      return outcome;
    });
    counts[outcome] += 1;
  }
  const fragments = await queryBlog<{ audience: string; tags: unknown; journal_details: unknown; detached: boolean }>(
    `SELECT i.audience,i.tags,i.journal_details,l.detached FROM blog_items i JOIN blog_item_source_links l ON l.item_id=i.id
      WHERE l.source_type='itinerary_detail' AND i.deleted_at IS NULL`, []);
  for (const row of fragments.rows) {
    counts[isUntouchedFragment({ sourceType: 'itinerary_detail', sourceDetached: row.detached, audience: row.audience, tags: row.tags, journalDetails: row.journal_details })
      ? 'hiddenFragments' : 'keptFragments'] += 1;
  }
  return counts;
};
