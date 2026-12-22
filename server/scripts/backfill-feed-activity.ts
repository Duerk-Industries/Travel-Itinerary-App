import { listTripsForBlogVisibility } from '../src/db';
import { activityOf, homeFeedRepository, recomputeDayActivity } from '../src/blog/dayActivity';
import { logInfo } from '../src/logger';

// Run once before switching on home_feed (docs/social-feed-and-stories-plan.md, step 5): fills in the
// dates the Home feed sorts by, from the posts already on each blog day. Dry run unless --apply is given.
// Safe to run again: every value is worked out from the stored posts. Resume with --from=<trip id> from
// the last line logged. The hourly blog worker fills in who travels on each public blog by itself.
const run = async () => {
  const apply = process.argv.includes('--apply');
  const from = process.argv.find((arg) => arg.startsWith('--from='))?.slice('--from='.length) ?? '';
  let trips = 0, days = 0, failed = 0;
  for (const tripId of (await listTripsForBlogVisibility()).sort().filter((id) => id >= from)) {
    try {
      for (const localDate of await homeFeedRepository().listDayDates(tripId)) {
        const activity = apply ? await recomputeDayActivity(tripId, localDate) : activityOf(await homeFeedRepository().loadDayEntries({ tripId, localDate }));
        if (activity.feedActivityAt) days += 1;
      }
      trips += 1;
      if (trips % 25 === 0) logInfo(`[feed-backfill] ${trips} trips done, last ${tripId}`);
    } catch (err) {
      failed += 1;
      logInfo(`[feed-backfill] trip ${tripId} failed: ${err instanceof Error ? err.message : 'unknown error'}`);
    }
  }
  logInfo(`[feed-backfill] ${JSON.stringify({ apply, trips, daysWithPosts: days, failed })}`);
  if (failed) process.exitCode = 1;
};
void run().then(() => process.exit()).catch((err) => { logInfo(`[feed-backfill] stopped: ${err instanceof Error ? err.message : 'unknown error'}`); process.exit(1); });
