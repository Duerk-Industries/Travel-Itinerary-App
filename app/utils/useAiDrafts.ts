// State for AI Draft on the trip blog (docs/implementation_plans/ai-draft-trip-blog-plan.md): which days
// have a draft, how the current run is going, and every request. The drafting itself happens on the server,
// so closing the page never stops it; this only shows where it is. Server: blogAiDraftRoutes.ts.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Platform } from 'react-native';
import type { BlogAudienceChoice } from '../tabs/audienceLists';

/** Raise with AI_DRAFT_NOTICE_VERSION on the server whenever the permission text changes in meaning. */
export const AI_DRAFT_NOTICE_VERSION = 1;
const POLL_MS = 4000;

export type AiDraftChoices = { useSavedLocations: boolean; keepLocations: boolean; lookupPlaces: boolean };
export type AiDraftConsent = AiDraftChoices & { allowed: boolean };
export type AiDraft = {
  date: string; version: number; state: 'writing' | 'draft' | 'failed' | 'posted' | 'deleted' | 'expired'; isRewriting: boolean;
  headline: string | null; body: string | null; sources: Array<{ title: string; url: string }>; needsCheck: boolean;
  errorCode: string | null; itemId: string | null; editedByPerson: boolean; canRedraft: boolean; newPhotoCount: number;
};
export type AiDraftRunDay = { date: string; status: 'queued' | 'writing' | 'ready' | 'skipped' | 'failed' | 'limited'; reason: string | null };
export type AiDraftRun = { runId: string; state: 'active' | 'stopped' | 'done'; days: AiDraftRunDay[] };
type Overview = { available: boolean; consent: AiDraftConsent; run: AiDraftRun | null; drafts: AiDraft[] };
type RequestError = Error & { code?: string; status?: number };
const draftAccessEnded = (error: RequestError) => error.status === 401 || error.status === 403 || error.code === 'NOT_ENABLED';

export type ReadyAiDraft = AiDraft & { body: string };
export const isReadyDraft = (draft: AiDraft | undefined): draft is ReadyAiDraft => Boolean(draft?.body && (draft.state === 'draft' || draft.isRewriting));

const REASONS: Record<string, string> = {
  AI_UNAVAILABLE: 'The AI service didn’t answer. Try again in a few minutes.',
  CHECKS_FAILED: 'We couldn’t tell enough about this day to write it. Add a photo caption saying where you were, or mark activities as Completed, then try again.',
  PHOTOS_CHANGED: 'The photos changed while this was being written.',
  PHOTOS_UNAVAILABLE: 'The photos couldn’t be opened.',
  INTERRUPTED: 'Drafting was interrupted.',
  NOTHING_TO_USE: 'There was nothing on this day to write about.',
  DAILY_LIMIT: 'You’ve reached today’s limit. You can draft more days tomorrow.',
  MONTHLY_LIMIT: 'You’ve reached this month’s limit. You can draft more days next month.',
  BUDGET: 'AI Draft has reached its limit for this month. Try again next month.',
  REDRAFT_LIMIT: 'This day has been redrafted as often as allowed. You can still edit it.',
};
export const aiDraftReason = (code: string | null | undefined): string => REASONS[code ?? ''] ?? 'Something went wrong.';

const count = (total: number, one: string, many: string) => `${total} ${total === 1 ? one : many}`;
export const describeFinishedRun = (run: AiDraftRun): string => {
  const having = (status: AiDraftRunDay['status']) => run.days.filter((day) => day.status === status);
  const ready = having('ready').length, failed = having('failed').length, limited = having('limited')[0];
  return [
    ready ? `${count(ready, 'draft is', 'drafts are')} ready to review.` : '',
    failed ? `${count(failed, 'day', 'days')} couldn’t be drafted.` : '',
    limited ? aiDraftReason(limited.reason) : '',
    run.state === 'stopped' ? 'Stopped. Press AI Draft to continue.' : '',
  ].filter(Boolean).join(' ') || 'No new drafts were needed.';
};

type Options = { backendUrl: string; headers: Record<string, string>; tripId: string | null | undefined; enabled: boolean; offline: boolean; onPosted: () => void | Promise<void>;
  /** Whether the page is showing only what the public can see, where a post for fewer people would seem to vanish. */
  publicView?: () => boolean };

export const useAiDrafts = ({ backendUrl, headers, tripId, enabled, offline, onPosted, publicView }: Options) => {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [notice, setNoticeText] = useState('');
  const [starting, setStarting] = useState(false);
  const [posting, setPosting] = useState(false);
  const [permissionOpen, setPermissionOpen] = useState(false);
  const afterPermission = useRef<(() => Promise<void>) | null>(null);
  const scope = `${backendUrl}|${tripId}|${headers.Authorization ?? ''}`;
  const latest = useRef({ scope, headers, onPosted });
  latest.current = { scope, headers, onPosted };
  const live = enabled && Boolean(tripId);

  const setNotice = useCallback((text: string) => {
    setNoticeText(text);
    // iOS has no live regions; elsewhere the notice itself is announced.
    if (text && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(text);
  }, []);

  const send = useCallback(async (path: string, method = 'GET', body?: unknown): Promise<any> => {
    if (latest.current.scope !== scope) throw new Error('This trip is no longer open.');
    const response = await fetch(`${backendUrl}${path}`, {
      method, cache: 'no-store',
      headers: { ...latest.current.headers, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (response.status === 204) return null;
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data.error || 'AI Draft isn’t available right now. Please try again.'), { code: data.code, status: response.status }) as RequestError;
    return data;
  }, [backendUrl, scope]);
  const base = `/api/trips/${tripId}/blog/ai-drafts`;

  const reload = useCallback(async () => {
    const data = await send(base) as Overview;
    if (latest.current.scope === scope) setOverview(data);
    return data;
  }, [send, base, scope]);

  useEffect(() => { afterPermission.current = null; setOverview(null); setNoticeText(''); setPermissionOpen(false); }, [scope]);
  // On opening the page and after coming back online, pick up wherever the server is.
  useEffect(() => { if (live && !offline) void reload().catch(() => undefined); }, [live, offline, reload]);

  const run = overview?.run ?? null;
  const active = run?.state === 'active';
  useEffect(() => {
    if (!live || offline || !active || !run) return undefined;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let seen = run;
    const settled = (value: AiDraftRun) => value.days.filter((day) => day.status !== 'queued' && day.status !== 'writing').length;
    const poll = async () => {
      try {
        const next = (await send(`${base}/runs/${run.runId}`)).run as AiDraftRun;
        if (stopped) return;
        // The drafts are only read again when a day finishes.
        const reread = next.state !== 'active' || settled(next) !== settled(seen);
        if (reread) await reload(); else setOverview((current) => (current ? { ...current, run: next } : current));
        seen = next;
        if (stopped) return;
        if (next.state !== 'active') { setNotice(describeFinishedRun(next)); return; }
      } catch (error) {
        if (stopped) return;
        const failure = error as RequestError;
        if (draftAccessEnded(failure)) { setOverview(null); return; }
        // Another traveler's newer run may have replaced this one.
        if (failure.code === 'RUN_NOT_FOUND') {
          try {
            await reload();
            return;
          } catch (refreshError) {
            if (stopped) return;
            if (draftAccessEnded(refreshError as RequestError)) { setOverview(null); return; }
          }
        }
      }
      if (!stopped) timer = setTimeout(poll, POLL_MS);
    };
    timer = setTimeout(poll, POLL_MS);
    return () => { stopped = true; clearTimeout(timer); };
  }, [live, offline, active, run?.runId, send, base, reload, setNotice]);

  /** Runs a request, showing what went wrong. A conflict also brings in what changed. */
  const attempt = async (work: () => Promise<void>): Promise<RequestError | null> => {
    try { await work(); return null; } catch (error) {
      const failure = error as RequestError;
      if (latest.current.scope !== scope) return failure;
      if (failure.code === 'CONSENT_REQUIRED') { afterPermission.current = async () => { await attempt(work); }; setPermissionOpen(true); return failure; }
      if (failure.code) await reload().catch(() => undefined);
      if (latest.current.scope === scope && failure.code !== 'PHOTOS_CHANGED') setNotice(failure.message);
      return failure;
    }
  };

  const showRun = (next: AiDraftRun) => {
    if (latest.current.scope === scope) setOverview((current) => (current ? { ...current, run: next } : current));
  };

  const begin = async () => {
    setStarting(true);
    setNotice('');
    try {
      await attempt(async () => {
        const result = await send(`${base}/runs`, 'POST', {});
        if (latest.current.scope !== scope) return;
        if (!result.run) {
          setNotice(result.nothingToDraft === 'ALL_DONE' ? 'Every day with something to write about already has a draft or a post.' : 'There’s nothing to draft yet. Add photos, or mark activities as Completed.');
          return;
        }
        showRun(result.run);
      });
    } finally { setStarting(false); }
  };

  const withPermission = async <T,>(work: () => Promise<T>): Promise<T | null> => {
    if (!overview?.consent?.allowed) { afterPermission.current = async () => { await work(); }; setPermissionOpen(true); return null; }
    return work();
  };

  const drafts = useMemo(() => new Map((overview?.drafts ?? []).map((draft) => [draft.date, draft])), [overview?.drafts]);
  const runDays = useMemo(() => new Map((active ? run?.days ?? [] : []).map((day) => [day.date, day])), [active, run]);
  const readyDrafts = useMemo(() => [...drafts.values()].filter((draft) => isReadyDraft(draft) && !draft.isRewriting), [drafts]);

  const whereItWent = (audience: BlogAudienceChoice) => (audience.audience !== 'public' && publicView?.() ? ' This view shows only public posts. Press Edit blog to see everything.' : '');
  const postOne = (draft: AiDraft, audience: BlogAudienceChoice, acceptChangedPhotos = false) =>
    send(`${base}/${draft.date}/post`, 'POST', { version: draft.version, ...audience, ...(acceptChangedPhotos ? { acceptChangedPhotos } : {}) });

  return {
    available: live && overview?.available === true,
    consent: overview?.consent ?? null, run, active, drafts, runDays, readyDrafts, notice, starting, posting, offline, permissionOpen, setNotice,
    start: () => withPermission(begin),
    closePermission: () => { afterPermission.current = null; setPermissionOpen(false); },
    allow: async (choices: AiDraftChoices): Promise<string | null> => {
      try {
        const { consent } = await send('/api/account/blog-ai-draft', 'PUT', { allowed: true, noticeVersion: AI_DRAFT_NOTICE_VERSION, ...choices });
        if (latest.current.scope !== scope) return null;
        setOverview((current) => (current ? { ...current, consent } : current));
      } catch (error) { return (error as Error).message; }
      const next = afterPermission.current;
      afterPermission.current = null;
      setPermissionOpen(false);
      await next?.();
      return null;
    },
    stop: async () => { if (run) await attempt(async () => { await send(`${base}/runs/${run.runId}/stop`, 'POST', {}); const { run: stopped } = await reload(); if (stopped) setNotice(describeFinishedRun(stopped)); }); },
    draftDay: (date: string) => withPermission(() => {
      setNotice('');
      return attempt(async () => {
        const { run: next } = await send(`${base}/${date}`, 'POST', { version: isReadyDraft(drafts.get(date)) ? drafts.get(date)!.version : null });
        showRun(next);
      });
    }),
    save: (date: string, version: number, headline: string, body: string) => attempt(async () => { await send(`${base}/${date}`, 'PATCH', { version, headline, body }); await reload(); }),
    remove: (date: string, version: number) => attempt(async () => { await send(`${base}/${date}`, 'DELETE', { version }); await reload(); }),
    post: async (draft: AiDraft, audience: BlogAudienceChoice, acceptChangedPhotos = false) => {
      setPosting(true);
      try {
        return await attempt(async () => { await postOne(draft, audience, acceptChangedPhotos); await Promise.all([reload(), latest.current.onPosted()]); setNotice(`Posted.${whereItWent(audience)}`); });
      } finally { setPosting(false); }
    },
    /** One at a time, so a draft that can't be posted never holds back the others. */
    postAll: async (audience: BlogAudienceChoice) => {
      setPosting(true);
      let posted = 0;
      try {
        for (const draft of readyDrafts) {
          try { await postOne(draft, audience); posted += 1; } catch { /* It stays as a draft, and is counted below. */ }
        }
        await Promise.all([reload().catch(() => undefined), latest.current.onPosted()]);
        const left = readyDrafts.length - posted;
        setNotice(`${count(posted, 'entry', 'entries')} posted.${left ? ` ${count(left, 'draft', 'drafts')} couldn’t be posted. Open ${left === 1 ? 'it' : 'them'} to see why.` : ''}${posted ? whereItWent(audience) : ''}`);
      } finally { setPosting(false); }
    },
  };
};
export type AiDrafts = ReturnType<typeof useAiDrafts>;
