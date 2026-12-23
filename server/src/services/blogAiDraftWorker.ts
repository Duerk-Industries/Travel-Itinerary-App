// Works through saved AI Draft runs. A press only saves the run; this does the writing.
//
// Cloud Run gives a server little processor time between requests, so work is not left behind after a
// response. With the cloud queue the server calls its own worker address, and the writing happens inside
// that request. If it is cut off, the run is still saved: the timer below, Cloud Scheduler, or the next
// look at the blog picks it up once the day's three-minute hold runs out.
import pLimit from 'p-limit';
import { getBackendUrl, getEnvValue } from '../env';
import { resolveJobQueueMode } from '../ingestion/worker/jobQueue';
import { logError } from '../logger';
import { getRun, listActiveRunTripIds } from '../blog/aiDraftStore';
import { AI_DRAFT_FLAG, type AiDraftRun } from '../blog/aiDraftTypes';
import { draftSetting } from './blogAiDraftDay';
import { draftDay, finishDay, takeNextDay } from './blogAiDraftService';
import { getCachedFeatureFlag } from './entitlementService';

/** Below Cloud Run's five-minute request limit, leaving time to finish days already started. */
const WORK_MS = 120_000;
const SWEEP_MS = 60_000;
/** A run nobody has touched for this long, with days waiting, has lost its worker. */
const QUIET_MS = 20_000;

let slots: ReturnType<typeof pLimit> | null = null;
const working = new Map<string, Promise<void>>();

const workOn = async (tripId: string, until: number): Promise<void> => {
  slots ??= pLimit(Math.max(1, draftSetting('maxConcurrentDrafts', 4)));
  const line = async (): Promise<void> => {
    while (Date.now() < until) {
      // The slot comes first: a day must not use up its hold waiting for one.
      const worked = await slots!(async () => {
        const taken = await takeNextDay(tripId);
        if (!taken) return false;
        const outcome = await draftDay(tripId, taken.localDate, taken.day).catch((error) => {
          logError('[blog-ai-draft] a day stopped unexpectedly', error);
          return { status: 'failed' as const, reason: 'AI_UNAVAILABLE' };
        });
        await finishDay(tripId, taken, outcome);
        return true;
      });
      if (!worked) return;
    }
  };
  await Promise.all([line(), line()]);
};

/** One trip's run. Calls that overlap on this server share the same work. */
export const processAiDraftRun = (tripId: string, workMs = WORK_MS): Promise<void> => {
  const current = working.get(tripId);
  if (current) return current;
  const work = workOn(tripId, Date.now() + workMs).finally(() => working.delete(tripId));
  working.set(tripId, work);
  return work;
};

const isSwitchedOn = async (): Promise<boolean> => (await getCachedFeatureFlag(AI_DRAFT_FLAG))?.enabled === true;

/** Every run with work left. Returns how many trips were worked on. */
export const processAiDraftRuns = async (): Promise<number> => {
  if (!(await isSwitchedOn())) return 0;
  const tripIds = await listActiveRunTripIds();
  await Promise.all(tripIds.map((tripId) => processAiDraftRun(tripId).then(() => continueLater(tripId)).catch((error) => logError('[blog-ai-draft] a run stopped', error))));
  return tripIds.length;
};

/** Starts the work without holding up the response. */
export const kickAiDraftRun = async (tripId: string): Promise<void> => {
  // Tests call the worker themselves, so no work crosses from one test to the next.
  if (getEnvValue('NODE_ENV') === 'test' || working.has(tripId)) return;
  const inProcess = () => { void processAiDraftRun(tripId).catch((error) => logError('[blog-ai-draft] a run stopped', error)); };
  const secret = getEnvValue('INGESTION_WORKER_SHARED_SECRET'), base = getEnvValue('INGESTION_WORKER_BASE_URL') ?? getBackendUrl();
  if (resolveJobQueueMode() !== 'cloud_run' || !secret || !base) { inProcess(); return; }
  const sent = fetch(new URL('/api/internal/blog/ai-drafts', base).toString(), {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Ingestion-Worker-Secret': secret }, body: JSON.stringify({ tripId }),
  }).then((response) => { if (!response.ok) throw new Error(`HTTP ${response.status}`); })
    .catch((error) => logError('[blog-ai-draft] the worker request failed; the run will be picked up later', error instanceof Error ? error.message : 'unknown'));
  // The worker answers when it is done. Wait only long enough for the request to leave this server.
  await Promise.race([sent, new Promise((resolve) => setTimeout(resolve, 400))]);
};

/** A long trip can outlast one worker request; the next one carries on. */
export const continueLater = async (tripId: string): Promise<void> => {
  const run = await getRun(tripId);
  if (run?.state === 'active' && Object.values(run.days).some((day) => day.status === 'queued')) await kickAiDraftRun(tripId);
};

/** Called while someone watches the progress: restarts a run whose worker is gone. */
export const reviveAiDraftRun = async (run: AiDraftRun): Promise<void> => {
  const now = Date.now();
  if (run.state === 'active' && now - run.updatedAt > QUIET_MS && Object.values(run.days).some((day) => day.status === 'queued' || (day.status === 'writing' && day.takenUntil <= now))) await kickAiDraftRun(run.tripId);
};

let timer: ReturnType<typeof setInterval> | null = null;
export const startAiDraftSweep = (): void => {
  if (timer) return;
  const sweep = () => { void processAiDraftRuns().catch((error) => logError('[blog-ai-draft] sweep failed', error)); };
  sweep();
  timer = setInterval(sweep, SWEEP_MS);
  timer.unref();
};
