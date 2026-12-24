/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
/// <reference types="node" />
// AI Draft in the trip blog: the button, permission, progress, the day's card, Post all and the account
// setting. The server is a small stand-in here; its rules are tested in server/__tests__/blog-ai-draft.test.ts.
import React from 'react';
import { chooseBlogAction, openBlogActions } from './blogActions';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import TripBlogTab from '../tabs/tripBlog';
import BlogAiDraftSection from '../components/BlogAiDraftSection';
import { describeFinishedRun } from '../utils/useAiDrafts';

const styles: Record<string, any> = { card: {}, sectionTitle: {}, button: {}, buttonText: {}, linkText: {} };
const backendUrl = 'https://wanderbunnies.test';
const headers = { Authorization: 'Bearer test-token' };
const tripId = 'trip-1';
const D = ['2026-09-01', '2026-09-02', '2026-09-03'];
const json = (body: unknown, status = 200) => Promise.resolve({ ok: status < 300, status, json: async () => body } as Response);
const blogDay = (localDate: string, items: unknown[] = []) => ({ id: `day-${localDate}`, tripId, localDate, headline: null, summary: null, coverItemId: null, coverIsExplicit: false, items, activities: [] });
const draft = (date: string, more: Record<string, unknown> = {}) => ({ date, version: 1, state: 'draft', isRewriting: false, headline: `Headline ${date}`, body: '<p>We walked by the water.</p>', sources: [], needsCheck: false,
  errorCode: null, itemId: null, editedByPerson: false, canRedraft: true, newPhotoCount: 0, ...more });

describe('AI Draft in the trip blog', () => {
  let overview: any, run: any, features: Record<string, boolean>, visibilityState: string;
  let items: Record<string, unknown[]>;
  let answers: Record<string, () => Promise<Response>>;
  let calls: Array<{ method: string; path: string; body: any }>;

  beforeEach(() => {
    features = { trip_blog_ai_drafts: true, trip_blog_day_starter: true };
    visibilityState = 'private';
    items = {}; answers = {}; calls = []; run = null;
    overview = { available: true, consent: { allowed: true, useSavedLocations: false, keepLocations: false, lookupPlaces: false }, run: null, drafts: [] };
    (global as any).fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace(backendUrl, ''), method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      if (/ai-draft/.test(path)) calls.push({ method, path: path.replace(`/api/trips/${tripId}/blog/ai-drafts`, ''), body });
      const answer = answers[`${method} ${path.replace(`/api/trips/${tripId}/blog/ai-drafts`, '')}`];
      if (answer) return answer();
      if (path === '/api/account/blog-ai-draft') {
        if (method === 'PUT') overview.consent = { ...overview.consent, ...body };
        return json({ available: overview.available, consent: overview.consent });
      }
      if (path.endsWith('/blog/ai-drafts')) return json(overview);
      if (/ai-drafts\/runs\/[^/]+$/.test(path)) return json({ run });
      if (path.includes('/blog/capabilities')) return json({ features, limits: {} });
      if (method === 'GET' && path.includes(`/api/trips/${tripId}/blog?`)) return json({ id: 'b', tripId, title: 'Lisbon', contentRevision: 1, visibilityState, visibilityEpoch: 0, publicPath: null, days: D.map((date) => blogDay(date, items[date])) });
      return json({}, 404);
    });
  });
  afterEach(() => jest.useRealTimers());

  const tab = (more: Record<string, unknown> = {}) => <TripBlogTab backendUrl={backendUrl} headers={headers} activeTripId={tripId} styles={styles} theme={{ colors: {} }} readOnly={false} {...more} />;
  const made = (method: string, path: string) => calls.filter((call) => call.method === method && call.path === path);
  const startsRun = (days: any[]) => { answers['POST /runs'] = () => { run = { runId: 'r1', state: 'active', days }; overview = { ...overview, run }; return json({ run, nothingToDraft: null }, 202); }; };

  it('asks once, explains the location choices, then drafts from the same press', async () => {
    overview.consent.allowed = false;
    startsRun([{ date: D[0], status: 'writing', reason: null }, { date: D[1], status: 'queued', reason: null }]);
    const view = render(tab());
    await chooseBlogAction(view, 'blog-ai-draft');
    expect(await view.findByText('Let AI draft your blog?')).toBeTruthy();
    expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);
    // Nothing about locations is agreed to unless it is chosen.
    for (const key of ['useSavedLocations', 'keepLocations', 'lookupPlaces']) expect(view.getByTestId(`ai-draft-choice-${key}`).props.accessibilityState.checked).toBe(false);
    fireEvent.press(view.getByTestId('ai-draft-choice-useSavedLocations'));
    fireEvent.press(view.getByTestId('ai-draft-allow'));
    expect(await view.findByText('Drafting 1 of 2')).toBeTruthy();
    expect(calls.find((call) => call.method === 'PUT')!.body).toEqual({ allowed: true, noticeVersion: 1, useSavedLocations: true, keepLocations: false, lookupPlaces: false });
    expect(made('POST', '/runs')).toHaveLength(1);
    expect(view.queryByText('Let AI draft your blog?')).not.toBeOnTheScreen();
    expect(view.getByText('AI draft: writing…')).toBeTruthy();
    expect(view.getByText('AI draft: waiting its turn')).toBeTruthy();
  });

  it('sends nothing after Not now', async () => {
    overview.consent.allowed = false;
    const view = render(tab());
    await chooseBlogAction(view, 'blog-ai-draft');
    fireEvent.press(await view.findByTestId('ai-draft-not-now'));
    await waitFor(() => expect(view.queryByText('Let AI draft your blog?')).not.toBeOnTheScreen());
    expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);
  });

  it('shows a new run immediately and continues polling after a rate limit', async () => {
    jest.useFakeTimers();
    startsRun([{ date: D[0], status: 'queued', reason: null }]);
    const view = render(tab());
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    answers['GET '] = () => json({ error: 'Unavailable' }, 503);
    fireEvent.press(view.getByTestId('blog-actions-menu'));
    await act(async () => { fireEvent.press(view.getByTestId('blog-ai-draft')); });
    expect(view.getByText('AI draft: waiting its turn')).toBeTruthy();
    answers['GET /runs/r1'] = () => json({ error: 'Busy', code: 'BUSY' }, 429);
    await act(async () => { await jest.advanceTimersByTimeAsync(4000); });
    delete answers['GET /runs/r1'];
    run = { ...run, state: 'done', days: [{ date: D[0], status: 'ready', reason: null }] };
    overview = { ...overview, run, drafts: [draft(D[0])] };
    await act(async () => { await jest.advanceTimersByTimeAsync(4000); });
    delete answers['GET '];
    await act(async () => { await jest.advanceTimersByTimeAsync(4000); });
    expect(view.getByText(`Headline ${D[0]}`)).toBeTruthy();
    expect(made('POST', '/runs')).toHaveLength(1);
    expect(made('GET', '/runs/r1')).toHaveLength(3);
  });

  it('picks up a run already going, shows each finished day and says how it ended', async () => {
    jest.useFakeTimers();
    run = { runId: 'r1', state: 'active', days: [{ date: D[0], status: 'writing', reason: null }, { date: D[1], status: 'queued', reason: null }] };
    overview.run = run;
    const view = render(tab());
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    expect(view.getByText('Drafting 1 of 2')).toBeTruthy();
    const reads = made('GET', '').length;
    await act(async () => { await jest.advanceTimersByTimeAsync(4000); });
    // Nothing finished, so the drafts were not read again.
    expect(made('GET', '')).toHaveLength(reads);
    run = { ...run, state: 'done', days: [{ date: D[0], status: 'ready', reason: null }, { date: D[1], status: 'failed', reason: 'AI_UNAVAILABLE' }] };
    overview = { ...overview, run, drafts: [draft(D[0]), draft(D[1], { state: 'failed', headline: null, body: null, errorCode: 'AI_UNAVAILABLE' })] };
    await act(async () => { await jest.advanceTimersByTimeAsync(4000); });
    expect(view.getByText('1 draft is ready to review. 1 day couldn’t be drafted.')).toBeTruthy();
    expect(view.getByText(`Headline ${D[0]}`)).toBeTruthy();
    expect(view.getByTestId(`ai-draft-retry-${D[1]}`)).toBeTruthy();
    const total = calls.length;
    await act(async () => { await jest.advanceTimersByTimeAsync(20_000); });
    expect(calls).toHaveLength(total);
    fireEvent.press(view.getByTestId('blog-actions-menu'));
    expect(view.getByText('AI Draft')).toBeTruthy();
  });

  it('stops a run', async () => {
    run = { runId: 'r1', state: 'active', days: [{ date: D[0], status: 'queued', reason: null }] };
    overview.run = run;
    answers['POST /runs/r1/stop'] = () => { overview = { ...overview, run: { ...run, state: 'stopped' } }; return json({ run: overview.run }); };
    const view = render(tab());
    await chooseBlogAction(view, 'blog-ai-draft-stop');
    expect(await view.findByText('Stopped. Press AI Draft to continue.')).toBeTruthy();
    await openBlogActions(view);
    expect(view.queryByTestId('blog-ai-draft-stop')).not.toBeOnTheScreen();
  });

  it('posts one draft to travelers only unless another audience is chosen', async () => {
    overview.drafts = [draft(D[0], { needsCheck: true, sources: [{ title: 'Belém Tower', url: 'https://en.wikipedia.org/wiki/x' }], version: 3 })];
    answers[`POST /${D[0]}/post`] = () => { overview = { ...overview, drafts: [draft(D[0], { state: 'posted', headline: null, body: null })] }; items[D[0]] = [{ id: 'i1', kindKey: 'core.text', body: '<p>Posted text</p>', sourceType: 'ai_draft', version: 1 }]; return json({ itemId: 'i1', alreadyPosted: false }); };
    const view = render(tab());
    expect(await view.findByText('Check the place names, and that every photo is from this day.')).toBeTruthy();
    expect(view.getByText('Belém Tower')).toBeTruthy();
    fireEvent.press(view.getByTestId(`ai-draft-post-${D[0]}`));
    fireEvent.press(await view.findByTestId('ai-draft-post-confirm'));
    expect(await view.findByText('Written with AI help')).toBeTruthy();
    expect(made('POST', `/${D[0]}/post`)[0].body).toEqual({ version: 3, audience: 'travelers', audienceListIds: [] });
    expect(view.queryByTestId(`ai-draft-card-${D[0]}`)).not.toBeOnTheScreen();
  });

  it('asks again before posting when a photo behind the draft has gone', async () => {
    overview.drafts = [draft(D[0])];
    answers[`POST /${D[0]}/post`] = () => json({ error: 'changed', code: 'PHOTOS_CHANGED' }, 409);
    const view = render(tab());
    fireEvent.press(await view.findByTestId(`ai-draft-post-${D[0]}`));
    fireEvent.press(await view.findByTestId('ai-draft-post-confirm'));
    expect(await view.findByText('Post anyway')).toBeTruthy();
    answers[`POST /${D[0]}/post`] = () => json({ itemId: 'i1' });
    fireEvent.press(view.getByTestId('ai-draft-post-confirm'));
    await waitFor(() => expect(made('POST', `/${D[0]}/post`)).toHaveLength(2));
    expect(made('POST', `/${D[0]}/post`)[1].body.acceptChangedPhotos).toBe(true);
  });

  it('posts all ready drafts after one confirmation, and keeps the one that fails', async () => {
    overview.drafts = [draft(D[0]), draft(D[1], { needsCheck: true }), draft(D[2], { state: 'failed', body: null, headline: null, errorCode: 'CHECKS_FAILED' })];
    answers[`POST /${D[0]}/post`] = () => json({ itemId: 'i1' });
    answers[`POST /${D[1]}/post`] = () => json({ error: 'No', code: 'VERSION_CONFLICT' }, 409);
    const view = render(tab());
    await chooseBlogAction(view, 'blog-ai-draft-post-all');
    expect(await view.findByText('Post 2 drafts?')).toBeTruthy();
    expect(view.getByText('One draft has place names to check first.')).toBeTruthy();
    expect(calls.filter((call) => call.method === 'POST')).toEqual([]);
    fireEvent.press(view.getByTestId('ai-draft-post-all-confirm'));
    expect(await view.findByText('1 entry posted. 1 draft couldn’t be posted. Open it to see why.')).toBeTruthy();
    expect(calls.filter((call) => call.method === 'POST').map((call) => [call.path, call.body.audience])).toEqual([[`/${D[0]}/post`, 'travelers'], [`/${D[1]}/post`, 'travelers']]);
  });

  it('never replaces someone else\'s change without saying so', async () => {
    overview.drafts = [draft(D[0])];
    answers[`PATCH /${D[0]}`] = () => { overview = { ...overview, drafts: [draft(D[0], { version: 2, headline: 'Theirs' })] }; return json({ error: 'Changed', code: 'VERSION_CONFLICT' }, 409); };
    const view = render(tab());
    fireEvent.press(await view.findByTestId(`ai-draft-edit-${D[0]}`));
    fireEvent.changeText(view.getByTestId(`ai-draft-headline-${D[0]}`), 'Mine');
    fireEvent.press(view.getByTestId(`ai-draft-save-${D[0]}`));
    expect(await view.findByText(/Someone else changed this draft/)).toBeTruthy();
    expect(view.getByTestId(`ai-draft-headline-${D[0]}`).props.value).toBe('Mine');
    answers[`PATCH /${D[0]}`] = () => json({ draft: draft(D[0], { version: 3, headline: 'Mine' }) });
    fireEvent.press(view.getByTestId(`ai-draft-save-${D[0]}`));
    await waitFor(() => expect(made('PATCH', `/${D[0]}`).map((call) => [call.body.version, call.body.headline])).toEqual([[1, 'Mine'], [2, 'Mine']]));
  });

  it('confirms before replacing an edited draft or deleting one', async () => {
    overview.drafts = [draft(D[0], { editedByPerson: true, newPhotoCount: 2 })];
    startsRun([]);
    answers[`POST /${D[0]}`] = () => json({ run: { runId: 'r2', state: 'active', days: [] } }, 202);
    answers[`DELETE /${D[0]}`] = () => { overview = { ...overview, drafts: [draft(D[0], { state: 'deleted', body: null, headline: null })] }; return json(null, 204); };
    const view = render(tab());
    expect(await view.findByText('2 new photos since this was written.')).toBeTruthy();
    fireEvent.press(view.getByTestId(`ai-draft-redraft-${D[0]}`));
    expect(await view.findByText('Replace this draft?')).toBeTruthy();
    expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);
    fireEvent.press(view.getAllByText('Redraft').pop()!);
    await waitFor(() => expect(made('POST', `/${D[0]}`)[0]?.body).toEqual({ version: 1 }));
    fireEvent.press(view.getByTestId(`ai-draft-delete-${D[0]}`));
    expect(await view.findByText('Delete this draft?')).toBeTruthy();
    fireEvent.press(view.getAllByText('Delete').pop()!);
    await waitFor(() => expect(view.queryByTestId(`ai-draft-card-${D[0]}`)).not.toBeOnTheScreen());
    expect(made('DELETE', `/${D[0]}`)[0]?.body).toEqual({ version: 1 });
  });

  it('is hidden from followers and without the feature, and stays visible to travelers when the blog is public', async () => {
    overview.drafts = [draft(D[0])];
    items[D[1]] = [{ id: 'i1', kindKey: 'core.text', body: '<p>Public words</p>', audience: 'public', version: 1 }];
    const follower = render(tab({ readOnly: true }));
    await follower.findByTestId('blog-item-view-i1');
    expect(follower.queryByTestId('blog-ai-draft')).toBeNull();
    expect(calls).toEqual([]);
    follower.unmount();
    features.trip_blog_ai_drafts = false;
    const off = render(tab());
    await off.findByTestId('blog-item-view-i1');
    await openBlogActions(off);
    expect(off.queryByTestId('blog-ai-draft')).toBeNull();
    expect(calls).toEqual([]);
    off.unmount();
    features.trip_blog_ai_drafts = true;
    visibilityState = 'public';
    const open = render(tab());
    await openBlogActions(open);
    expect(await open.findByTestId('blog-ai-draft')).toBeTruthy();
    fireEvent.press(open.getByTestId('blog-actions-menu-dismiss'));
    expect(await open.findByTestId(`ai-draft-card-${D[0]}`)).toBeTruthy();
    expect(open.getByText('AI draft · Only travelers on this trip can see it')).toBeTruthy();
    // A travelers-only post isn't part of that view, so say where it went.
    answers[`POST /${D[0]}/post`] = () => { overview = { ...overview, drafts: [] }; return json({ itemId: 'i2' }); };
    fireEvent.press(open.getByTestId(`ai-draft-post-${D[0]}`));
    fireEvent.press(await open.findByTestId('ai-draft-post-confirm'));
    expect(await open.findByText('Posted. This view shows only public posts. Press Edit blog to see everything.')).toBeTruthy();
  });

  it('drafts one day by name, for a day that was deleted before', async () => {
    overview.drafts = [draft(D[1], { state: 'deleted', headline: null, body: null })];
    answers[`POST /${D[1]}`] = () => { overview = { ...overview, run: { runId: 'r2', state: 'active', days: [{ date: D[1], status: 'queued', reason: null }] } }; return json({ run: overview.run }, 202); };
    const view = render(tab());
    await chooseBlogAction(view);
    fireEvent.press(await view.findByTestId(`blog-ai-draft-day-${D[1]}`));
    expect(await view.findByText('AI draft: waiting its turn')).toBeTruthy();
    expect(made('POST', `/${D[1]}`)[0].body).toEqual({ version: null });
  });

  it('describes how a run ended', () => {
    const day = (status: any, reason: string | null = null) => ({ date: D[0], status, reason });
    expect(describeFinishedRun({ runId: 'r', state: 'done', days: [day('ready'), day('ready'), day('limited', 'DAILY_LIMIT')] })).toBe('2 drafts are ready to review. You’ve reached today’s limit. You can draft more days tomorrow.');
    expect(describeFinishedRun({ runId: 'r', state: 'done', days: [day('skipped', 'HAS_TEXT')] })).toBe('No new drafts were needed.');
  });

  it('lets someone change their location choices or withdraw in account settings', async () => {
    const view = render(<BlogAiDraftSection backendUrl={backendUrl} headers={headers} styles={styles} />);
    fireEvent.press(await view.findByTestId('ai-draft-choice-lookupPlaces'));
    await waitFor(() => expect(view.getByTestId('ai-draft-choice-lookupPlaces').props.accessibilityState.checked).toBe(true));
    // Withdrawing works while the feature is off.
    fireEvent.press(view.getByTestId('account-ai-draft-withdraw'));
    await waitFor(() => expect(view.queryByTestId('account-ai-draft-withdraw')).not.toBeOnTheScreen());
    expect(calls.filter((call) => call.method === 'PUT').map((call) => call.body)).toEqual([
      { noticeVersion: 1, allowed: true, useSavedLocations: false, keepLocations: false, lookupPlaces: true }, { noticeVersion: 1, allowed: false }]);
  });
});
