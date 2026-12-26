import { listTripsForBlogVisibility, loadBlogVisibilityContext } from '../db';
import { blogLocalDay, evaluateBlogVisibility, synchronizeBlogVisibility } from './blogVisibilityService';
import { runStoryExpiryJob } from './storyService';
import { sendBlogVisibilityNotices } from './blogVisibilityNoticeService';
import { queryBlog, withBlogTransaction } from '../db.postgres';
import { getDb } from '../db.firebase';
import { getCurrentDbProvider } from '../db';
import { notify } from './notificationService';
import { logError, logInfo } from '../logger';
import { randomUUID } from 'crypto';
import { isFeatureEnabled } from './entitlementService';
import { getBlogDayByDate, getGroupMemberUserIdsForTrip } from '../blog/firebaseBlogDayData';

const LEASE_SECONDS = 300;
const WORKER_ID = `blog-worker-${randomUUID()}`;

export const runBlogBackgroundJobs = async () => {
  // First, and on its own: a problem in another job must not leave expired Stories behind.
  await runStoryExpiryJob().catch((err) => logError('[stories] clean-up failed', err));
  if (getCurrentDbProvider() === 'firebase') {
    await runGoLiveJobFirebase();
    await runMemoryLaneJobFirebase();
    await runGroupPromptsJobFirebase();
    await runDayPhotoReminderJobFirebase();
    return;
  }
  await runGoLiveJob();
  await runMemoryLaneJob();
  await runGroupPromptsJob();
  await runDayPhotoReminderJob();
};

// Photo reminders retain their existing UTC evening window. This is independent
// of R1 publication, which evaluates the trip's stored IANA timezone.
const isEndOfDayWindow = (): boolean => {
  const hour = new Date().getUTCHours();
  return hour >= 20 || hour < 2;
};

const blogClock = new Map<string, { timezone: string; localDate: string }>();
let lastVisibilityScan: number | null = null;

const checkBlogVisibility = async (tripIds: string[], now: Date): Promise<number> => {
  let published = 0;
  for (const tripId of tripIds) {
    try {
      const context = await loadBlogVisibilityContext(tripId);
      if (!context) { blogClock.delete(tripId); continue; }
      const result = await evaluateBlogVisibility(tripId, now, context);
      const becamePublic = await synchronizeBlogVisibility(tripId, now, context, result);
      if (becamePublic) published += 1;
      await sendBlogVisibilityNotices(tripId, now, becamePublic || context.pendingPublicNotice ? undefined : context);
      blogClock.set(tripId, { timezone: result.timezone, localDate: result.localDate });
    } catch (error) { logError('[blog] visibility check failed', error); }
  }
  return published;
};

const scanBlogVisibility = async (now: Date): Promise<{ published: number; tripIds: string[] }> => {
  const tripIds = await listTripsForBlogVisibility();
  const existing = new Set(tripIds);
  for (const id of blogClock.keys()) if (!existing.has(id)) blogClock.delete(id);
  const published = await checkBlogVisibility(tripIds, now);
  lastVisibilityScan = now.getTime();
  return { published, tripIds };
};

// Public reads have their own fresh policy check. The clock handles dates changing
// without a visit and the periodic scan discovers new trips and changed trip settings.
export const runBlogVisibilityJob = async (now = new Date()): Promise<number> => {
  const { published, tripIds } = await scanBlogVisibility(now);
  try {
    const { reconcileFeedActivity } = await import('./feedReconciliation');
    await reconcileFeedActivity(tripIds, now, WORKER_ID);
  } catch (err) { logError('[home-feed] daily reconciliation failed', err); }
  return published;
};

let dueCheck: Promise<number> | null = null;
export const runDueBlogVisibilityChecks = (now = new Date()): Promise<number> => {
  if (dueCheck) return dueCheck;
  dueCheck = (async () => {
    if (lastVisibilityScan === null || now.getTime() - lastVisibilityScan >= 3_600_000) {
      return (await scanBlogVisibility(now)).published;
    }
    const due = [...blogClock].filter(([, clock]) => blogLocalDay(now, clock.timezone) !== clock.localDate).map(([id]) => id);
    // Include trips created since the full scan so a new trip starting at the next
    // local midnight can publish and be announced without waiting an extra hour.
    const newTrips = await listTripsForBlogVisibility(new Date(lastVisibilityScan));
    return checkBlogVisibility([...due, ...newTrips.filter(id => !blogClock.has(id))], now);
  })().finally(() => { dueCheck = null; });
  return dueCheck;
};

export const startBlogVisibilityClock = (): void => {
  const tick = () => {
    void runDueBlogVisibilityChecks().catch(error => logError('[blog] visibility clock failed', error));
    setTimeout(tick, 60_000 - Date.now() % 60_000).unref();
  };
  tick();
};
const runGoLiveJob = async () => {
  if (!await claimLease('blog:go_live')) return;
  let success = false;
  try { await runBlogVisibilityJob(); success = true; }
  finally { await releaseLease('blog:go_live', success); }
};
const runGoLiveJobFirebase = async () => {
  if (!await claimLeaseFirebase('blog:go_live')) return;
  let success = false;
  try { await runBlogVisibilityJob(); success = true; }
  finally { await releaseLeaseFirebase('blog:go_live', success); }
};

// --- Firebase lease primitive -----------------------------------------------------------------
// A Firestore-transaction equivalent of the claimLease/releaseLease pair below, keyed on the
// `blog_worker_leases` doc with id `jobKey` rather than a Postgres row keyed on job_key alone
// (this worker has no windowed schedule the way blogCounterReconciliationService.ts's hourly job
// does — it just wants "not already running elsewhere right now", so one doc per job is enough).
const claimLeaseFirebase = async (jobKey: string): Promise<boolean> => {
  const db = getDb();
  const ref = db.collection('blog_worker_leases').doc(jobKey);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + LEASE_SECONDS * 1000);
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const data = snapshot.exists ? (snapshot.data() as any) : null;
    const currentExpiry = data?.leaseExpiresAt ? new Date(data.leaseExpiresAt) : null;
    if (currentExpiry && currentExpiry >= now) return false;
    transaction.set(ref, {
      leaseOwner: WORKER_ID,
      leaseExpiresAt: expiresAt.toISOString(),
      lastRunAt: now.toISOString(),
      updatedAt: now.toISOString(),
    }, { merge: true });
    return true;
  });
};

const releaseLeaseFirebase = async (jobKey: string, success: boolean): Promise<void> => {
  const db = getDb();
  const ref = db.collection('blog_worker_leases').doc(jobKey);
  const now = new Date().toISOString();
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const data = snapshot.exists ? (snapshot.data() as any) : null;
    if (!data || data.leaseOwner !== WORKER_ID) return;
    const update: Record<string, unknown> = { leaseOwner: null, leaseExpiresAt: null, updatedAt: now };
    if (success) update.lastSuccessAt = now;
    transaction.set(ref, update, { merge: true });
  });
};

const claimLease = async (jobKey: string): Promise<boolean> => {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + LEASE_SECONDS * 1000);

  const result = await queryBlog(
    `UPDATE blog_worker_leases
     SET lease_owner = $2,
         lease_expires_at = $3,
         last_run_at = $1,
         updated_at = $1
     WHERE job_key = $4
       AND (lease_expires_at IS NULL OR lease_expires_at < $1)
     RETURNING 1`,
    [now, WORKER_ID, expiresAt, jobKey]
  );
  return result.rowCount > 0;
};

const releaseLease = async (jobKey: string, success: boolean) => {
  const now = new Date();
  await queryBlog(
    `UPDATE blog_worker_leases
     SET lease_owner = NULL,
         lease_expires_at = NULL,
         last_success_at = CASE WHEN $2 THEN $1 ELSE last_success_at END,
         updated_at = $1
     WHERE job_key = $3 AND lease_owner = $4`,
    [now, success, jobKey, WORKER_ID]
  );
};

const runMemoryLaneJob = async () => {
  const jobKey = 'blog:memory_lane';
  if (!await claimLease(jobKey)) return;

  let success = false;
  try {
    // Find trips that ended on this month/day in any previous year.
    const today = new Date();
    const month = today.getMonth() + 1;
    const day = today.getDate();

    const trips = await queryBlog<{ id: string; name: string; end_date: string }>(
      `SELECT id, name, end_date
       FROM trips
       WHERE EXTRACT(MONTH FROM end_date) = $1
         AND EXTRACT(DAY FROM end_date) = $2
         AND end_date < $3::date
         AND end_date > $3::date - INTERVAL '20 years'`,
      [month, day, today.toISOString().slice(0, 10)]
    );

    for (const trip of trips.rows) {
      const years = today.getFullYear() - new Date(trip.end_date).getFullYear();
      const travelers = await queryBlog<{ user_id: string }>(
        `SELECT user_id FROM group_members gm
         JOIN trips t ON t.group_id = gm.group_id
         WHERE t.id = $1 AND gm.user_id IS NOT NULL AND gm.removed_at IS NULL`,
        [trip.id]
      );

      const userIds = travelers.rows.map(t => t.user_id);
      if (userIds.length > 0) {
        await notify({
          userIds,
          category: 'blog_memory_lane',
          tripId: trip.id,
          title: `Memory Lane: ${trip.name}`,
          body: `It's been ${years} year${years === 1 ? '' : 's'} since your trip ended! Revisit your blog to see the memories.`,
          deepLink: `/trips/${trip.id}/blog`,
          dedupeKey: `memory_lane:${trip.id}:${years}`
        });
      }
    }
    success = true;
    logInfo(`[blog-worker] Memory Lane job finished, processed ${trips.rows.length} trips`);
  } catch (err) {
    logError(`[blog-worker] Memory Lane job failed`, err);
  } finally {
    await releaseLease(jobKey, success);
  }
};

const runGroupPromptsJob = async () => {
  const jobKey = 'blog:group_prompts';
  if (!await claimLease(jobKey)) return;

  let success = false;
  try {
    // A12 Group Prompts: nudge members of active trips who haven't contributed in 2 days.
    const today = new Date();
    const cutoff = new Date(today.getTime() - 2 * 24 * 60 * 60 * 1000);

    const activeTrips = await queryBlog<{ id: string; name: string }>(
      `SELECT id, name FROM trips
       WHERE start_date <= $1::date AND end_date >= $1::date`,
      [today.toISOString().slice(0, 10)]
    );

    for (const trip of activeTrips.rows) {
      const slackers = await queryBlog<{ user_id: string }>(
        `SELECT gm.user_id FROM group_members gm
         JOIN trips t ON t.group_id = gm.group_id
         WHERE t.id = $1 AND gm.user_id IS NOT NULL AND gm.removed_at IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM blog_items i
             WHERE i.trip_id = $1 AND i.author_user_id = gm.user_id
               AND i.created_at > $2
           )`,
        [trip.id, cutoff]
      );

      const userIds = slackers.rows.map(s => s.user_id);
      if (userIds.length > 0) {
        await notify({
          userIds,
          category: 'blog_nudge',
          tripId: trip.id,
          title: `Your group is waiting!`,
          body: `Everyone else is sharing memories from ${trip.name}. Add a photo or note to the blog today!`,
          deepLink: `/trips/${trip.id}/blog`,
          dedupeKey: `group_prompt:${trip.id}:${today.toISOString().slice(0, 10)}`
        });
      }
    }

    success = true;
    logInfo(`[blog-worker] Group Prompts job finished, processed ${activeTrips.rows.length} trips`);
  } catch (err) {
    logError(`[blog-worker] Group Prompts job failed`, err);
  } finally {
    await releaseLease(jobKey, success);
  }
};

const runDayPhotoReminderJob = async () => {
  // Reuses trip_blog_nudges — B6's "bounded contribution nudges" flag — rather than adding a new
  // one; a personal "you haven't added a photo today" reminder is exactly that category. Listed in
  // entitlementService.ts's FAIL_CLOSED_FLAGS, so a missing/unseeded row defaults this off.
  if (!(await isFeatureEnabled('trip_blog_nudges'))) return;
  if (!isEndOfDayWindow()) return;

  const jobKey = 'blog:day_photo_reminder';
  if (!await claimLease(jobKey)) return;

  let success = false;
  try {
    const today = new Date();
    const todayStr = today.toISOString().slice(0, 10);

    // Trip-level opt-in, on top of each traveler's own notification preference (see
    // notificationService.ts's DEFAULT_PREFERENCES) — a JOIN rather than a WHERE EXISTS
    // subquery (the same pg-mem NOT EXISTS caution as the media/travelers queries below applies
    // here too), which also naturally excludes any trip whose trip_blogs row doesn't exist yet
    // (a trip nobody has touched the blog for at all), matching the "off by default" intent.
    const activeTrips = await queryBlog<{ id: string; name: string }>(
      `SELECT t.id, t.name FROM trips t
       JOIN trip_blogs tb ON tb.trip_id = t.id
       WHERE t.start_date <= $1::date AND t.end_date >= $1::date
         AND tb.day_photo_reminders_enabled = true`,
      [todayStr]
    );

    let notifiedCount = 0;
    for (const trip of activeTrips.rows) {
      // Everyone in the trip's group minus whoever has already added a ready photo today —
      // deliberately photo-only (not "any contribution", unlike runGroupPromptsJob's 2-day
      // slacker check above) since the ask is specifically about pictures. Split into two plain
      // queries and diffed in JS rather than one NOT EXISTS / derived-table join — pg-mem (the
      // in-memory adapter the test suite runs against) throws on NOT EXISTS subqueries, and
      // silently returns zero rows for a join filtered by `gm.user_id IS NOT NULL` on the joined
      // side (a pg-mem query-planning bug, not anything about the data — real Postgres handles
      // both fine). `user_id IS NOT NULL` is filtered client-side below for the same reason.
      const travelers = await queryBlog<{ user_id: string | null }>(
        `SELECT gm.user_id FROM group_members gm
         JOIN trips t ON t.group_id = gm.group_id
         WHERE t.id = $1 AND gm.removed_at IS NULL`,
        [trip.id]
      );
      const travelerIds = travelers.rows.map((r) => r.user_id).filter((id): id is string => id != null);
      if (!travelerIds.length) continue;

      const photographedToday = await queryBlog<{ author_user_id: string }>(
        `SELECT DISTINCT i.author_user_id
         FROM blog_items i
         JOIN blog_days d ON d.id = i.blog_day_id
         JOIN blog_item_assets ia ON ia.item_id = i.id
         JOIN blog_media_assets a ON a.id = ia.asset_id
         WHERE i.trip_id = $1 AND i.deleted_at IS NULL
           AND d.local_date = $2::date
           AND a.media_kind_key = 'photo' AND a.state = 'ready'`,
        [trip.id, todayStr]
      );
      const alreadyPhotographed = new Set(photographedToday.rows.map((r) => r.author_user_id));
      const noPhotoYet = travelerIds.filter((id) => !alreadyPhotographed.has(id));

      for (const userId of noPhotoYet) {
        await notify({
          userIds: [userId],
          category: 'blog_day_photo_reminder',
          tripId: trip.id,
          title: `Add a photo from today?`,
          body: `The day's almost over — add a picture to ${trip.name}'s blog before it slips away.`,
          deepLink: `/trips/${trip.id}/blog?date=${todayStr}`,
          dedupeKey: `day_photo_reminder:${trip.id}:${userId}:${todayStr}`
        });
        notifiedCount += 1;
      }
    }

    success = true;
    logInfo(`[blog-worker] Day Photo Reminder job finished, notified ${notifiedCount} travelers across ${activeTrips.rows.length} trips`);
  } catch (err) {
    logError(`[blog-worker] Day Photo Reminder job failed`, err);
  } finally {
    await releaseLease(jobKey, success);
  }
};


// --- Firebase job implementations -------------------------------------------------------------
// These are genuine business jobs (notifications, a rendered artifact), not disposable derived
// data recomputed from atomic Firestore counters — unlike blogCounterReconciliationService.ts
// (which early-returns on firebase because Firestore's FieldValue.increment counters never drift
// the way Postgres's read-then-write JSONB ones can), nothing about memory-lane nudges, group
// prompts, or day-map rendering is redundant with anything Firestore does automatically. So these
// get real implementations rather than a no-op guard.

const runMemoryLaneJobFirebase = async () => {
  const jobKey = 'blog:memory_lane';
  if (!await claimLeaseFirebase(jobKey)) return;

  let success = false;
  let processedCount = 0;
  try {
    const db = getDb();
    const today = new Date();
    const month = today.getMonth() + 1;
    const day = today.getDate();
    const todayStr = today.toISOString().slice(0, 10);
    // 20-year ceiling matches the Postgres query's own `end_date > today - INTERVAL '20 years'`.
    const cutoffStr = new Date(today.getTime() - 20 * 365.25 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    // Firestore has no EXTRACT(MONTH FROM ...) — a bounded range scan on endDate (same 20-year
    // ceiling the SQL enforces) followed by an in-memory month/day filter.
    const snap = await db.collection('trips').where('endDate', '<', todayStr).where('endDate', '>', cutoffStr).get();
    const trips = snap.docs
      .map((doc) => ({ id: doc.id, ...(doc.data() as any) }))
      .filter((t) => {
        if (!t.endDate) return false;
        const end = new Date(t.endDate);
        return end.getUTCMonth() + 1 === month && end.getUTCDate() === day;
      });

    for (const trip of trips) {
      const years = today.getFullYear() - new Date(trip.endDate).getFullYear();
      const userIds = await getGroupMemberUserIdsForTrip(trip.id);
      if (userIds.length > 0) {
        await notify({
          userIds,
          category: 'blog_memory_lane',
          tripId: trip.id,
          title: `Memory Lane: ${trip.name}`,
          body: `It's been ${years} year${years === 1 ? '' : 's'} since your trip ended! Revisit your blog to see the memories.`,
          deepLink: `/trips/${trip.id}/blog`,
          dedupeKey: `memory_lane:${trip.id}:${years}`
        });
      }
    }
    processedCount = trips.length;
    success = true;
    logInfo(`[blog-worker] Memory Lane job finished (firebase), processed ${processedCount} trips`);
  } catch (err) {
    logError(`[blog-worker] Memory Lane job failed (firebase)`, err);
  } finally {
    await releaseLeaseFirebase(jobKey, success);
  }
};

const runGroupPromptsJobFirebase = async () => {
  const jobKey = 'blog:group_prompts';
  if (!await claimLeaseFirebase(jobKey)) return;

  let success = false;
  let processedCount = 0;
  try {
    const db = getDb();
    const today = new Date();
    const todayStr = today.toISOString().slice(0, 10);
    const cutoff = new Date(today.getTime() - 2 * 24 * 60 * 60 * 1000).toISOString();

    // Single-field range filter (startDate <= today) plus an in-memory endDate check — Firestore
    // can't range-filter two different fields in one query without a composite index this
    // deployment doesn't declare.
    const snap = await db.collection('trips').where('startDate', '<=', todayStr).get();
    const activeTrips = snap.docs
      .map((doc) => ({ id: doc.id, ...(doc.data() as any) }))
      .filter((t) => t.endDate && t.endDate >= todayStr);

    for (const trip of activeTrips) {
      const userIds = await getGroupMemberUserIdsForTrip(trip.id);
      if (!userIds.length) continue;
      // Mirrors the Postgres NOT EXISTS: everyone in the group minus whoever authored a blog_items
      // row for this trip since the cutoff.
      const itemSnap = await db.collection('blog_items').where('tripId', '==', trip.id).where('createdAt', '>', cutoff).get();
      const recentAuthors = new Set(itemSnap.docs.map((doc) => String((doc.data() as any).authorUserId ?? '')));
      const slackers = userIds.filter((id) => !recentAuthors.has(id));

      if (slackers.length > 0) {
        await notify({
          userIds: slackers,
          category: 'blog_nudge',
          tripId: trip.id,
          title: `Your group is waiting!`,
          body: `Everyone else is sharing memories from ${trip.name}. Add a photo or note to the blog today!`,
          deepLink: `/trips/${trip.id}/blog`,
          dedupeKey: `group_prompt:${trip.id}:${todayStr}`
        });
      }
    }

    processedCount = activeTrips.length;
    success = true;
    logInfo(`[blog-worker] Group Prompts job finished (firebase), processed ${processedCount} trips`);
  } catch (err) {
    logError(`[blog-worker] Group Prompts job failed (firebase)`, err);
  } finally {
    await releaseLeaseFirebase(jobKey, success);
  }
};

const runDayPhotoReminderJobFirebase = async () => {
  if (!(await isFeatureEnabled('trip_blog_nudges'))) return;
  if (!isEndOfDayWindow()) return;

  const jobKey = 'blog:day_photo_reminder';
  if (!await claimLeaseFirebase(jobKey)) return;

  let success = false;
  let notifiedCount = 0;
  try {
    const db = getDb();
    const today = new Date();
    const todayStr = today.toISOString().slice(0, 10);

    const snap = await db.collection('trips').where('startDate', '<=', todayStr).get();
    const activeTrips = snap.docs
      .map((doc) => ({ id: doc.id, ...(doc.data() as any) }))
      .filter((t) => t.endDate && t.endDate >= todayStr);

    for (const trip of activeTrips) {
      // Trip-level opt-in, on top of each traveler's own notification preference (see
      // notificationService.ts's DEFAULT_PREFERENCES) — mirrors the Postgres job's JOIN against
      // trip_blogs.day_photo_reminders_enabled, including "no trip_blogs doc yet" reading as off.
      const blogDoc = await db.collection('trip_blogs').doc(trip.id).get();
      if (!blogDoc.exists || (blogDoc.data() as any)?.dayPhotoRemindersEnabled !== true) continue;

      const userIds = await getGroupMemberUserIdsForTrip(trip.id);
      if (!userIds.length) continue;

      // blog_media_assets carries dayDate/mediaKind/uploaderUserId directly (see
      // firebaseBlogDayData.ts's own note on this collection's shape), so no item/day join is
      // needed the way the Postgres query above needs one.
      const assetSnap = await db.collection('blog_media_assets')
        .where('tripId', '==', trip.id)
        .where('dayDate', '==', todayStr)
        .get();
      const photographedBy = new Set(
        assetSnap.docs
          .map((doc) => doc.data() as any)
          .filter((data) => data.state === 'ready' && (data.mediaKind ?? 'photo') === 'photo')
          .map((data) => String(data.uploaderUserId))
      );
      const noPhotoYet = userIds.filter((id) => !photographedBy.has(id));

      for (const userId of noPhotoYet) {
        await notify({
          userIds: [userId],
          category: 'blog_day_photo_reminder',
          tripId: trip.id,
          title: `Add a photo from today?`,
          body: `The day's almost over — add a picture to ${trip.name}'s blog before it slips away.`,
          deepLink: `/trips/${trip.id}/blog?date=${todayStr}`,
          dedupeKey: `day_photo_reminder:${trip.id}:${userId}:${todayStr}`
        });
        notifiedCount += 1;
      }
    }

    success = true;
    logInfo(`[blog-worker] Day Photo Reminder job finished (firebase), notified ${notifiedCount} travelers across ${activeTrips.length} trips`);
  } catch (err) {
    logError(`[blog-worker] Day Photo Reminder job failed (firebase)`, err);
  } finally {
    await releaseLeaseFirebase(jobKey, success);
  }
};

