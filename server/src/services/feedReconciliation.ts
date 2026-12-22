import { activityOf, homeFeedRepository } from '../blog/dayActivity';
import { getApiCacheSetting } from '../config/apiLimits';
import { reserveApiUsageOrThrow } from '../apis/usageLimiter';
import { logError, logInfo } from '../logger';
import { claimJobLease, completeJobLease } from './scheduledJobLease';
import { isHomeFeedEnabled } from './homeFeedService';

const DAY = 86400000;
const JOB = 'blog:feed_reconcile';

// Reuse the publication scan. Rotate both the trip window and the dates within long trips.
export async function reconcileFeedActivity(ids: string[], now: Date, owner: string) {
  const cap = Math.floor(getApiCacheSetting('homeFeed','reconciliationDaysPerRun') ?? 100);
  if (!ids.length || cap < 1 || !(await isHomeFeedEnabled())) return 0;
  const day = Math.floor(now.getTime() / DAY);
  const midnight = new Date(day * DAY);
  if (!(await claimJobLease(JOB,midnight,owner))) return 0;
  const repo = homeFeedRepository();
  const ordered = [...ids].sort();
  const windows = Math.ceil(ids.length / cap);
  const start = (day % windows) * cap;
  const slice = ordered.slice(start,start + cap);
  await reserveApiUsageOrThrow({provider:'TRIP_BLOG_SOCIAL_STORAGE',caller:'DATABASE_READ_UNIT',
    units: 2 * slice.length + 15 * cap, requireConfiguredLimit:true});
  const today = now.toISOString().slice(0,10);
  const recent = new Date(now.getTime() - 30*DAY).toISOString();
  const active = (await repo.listFeedTrips(slice)).filter(t =>
    (t.startDate && t.startDate <= today && t.endDate && t.endDate >= today) ||
    (t.lastActivityAt && t.lastActivityAt >= recent));
  let checked = 0;
  for (const [i,trip] of active.entries()) {
    const limit = Math.floor((cap - checked)/(active.length - i));
    if (limit <= 0) break;
    const first = Date.parse(trip.startDate ?? today);
    const span = Math.max(1, 1 + Math.floor((Date.parse(trip.endDate ?? today) - first)/DAY));
    const pivot = new Date(first + (Math.floor(day/windows) % span)*DAY).toISOString().slice(0,10);
    for (const date of await repo.reconciliationDates(trip.tripId,pivot,limit)) {
      checked++;
      try {
        let drift = false;
        await repo.refreshActivity(trip.tripId,date,activityOf,() => { drift = true; });
        if (drift) logInfo('[home-feed] repaired activity drift ' + trip.tripId + ' ' + date);
      } catch (err) { logError('[home-feed] could not reconcile day',err); }
    }
  }
  await completeJobLease(JOB,midnight);
  return checked;
}
