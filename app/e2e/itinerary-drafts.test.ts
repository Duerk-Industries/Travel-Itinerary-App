import { expect, test } from '@playwright/test';
import { API_BASE, loginAsUser, registerUser } from './fixtures';

// Itinerary drafts (plan task 1.37). The flag is fail-closed and off by default, so this runs only
// when the e2e server starts with it forced on:
//   STARTUP_FORCE_ENABLE_FEATURE_FLAGS=itinerary_drafts npx playwright test app/e2e/itinerary-drafts.test.ts
// It seeds a draft through REST, opens it from a review link, applies part of it, and checks the
// trip: items on the right days as Proposed / Needs Booking, estimates kept off the ledger.

const isoDay = (offsetDays: number) => new Date(Date.now() + offsetDays * 86400_000).toISOString().slice(0, 10);

test('review a draft from its link, apply part of it, and undo', async ({ page }) => {
  const features = await (await page.request.get(`${API_BASE}/api/auth/features`)).json();
  test.skip(features.featureItineraryDrafts !== true, 'Start the e2e server with STARTUP_FORCE_ENABLE_FEATURE_FLAGS=itinerary_drafts');

  const user = await registerUser(page.request);
  const login = await page.request.post(`${API_BASE}/api/web-auth/login`, { data: { email: user.email, password: user.password } });
  expect(login.ok()).toBeTruthy();
  const headers = { Authorization: `Bearer ${(await login.json()).token}` };
  const [day1, day2] = [isoDay(10), isoDay(11)];
  const created = await page.request.post(`${API_BASE}/api/trips/wizard`, { headers,
    data: { name: `Drafts e2e ${Date.now()}`, startDate: day1, endDate: day2, participants: [] } });
  expect(created.ok()).toBeTruthy();
  const createdBody = await created.json();
  const tripId = createdBody.trip?.id ?? createdBody.id;

  const payload = {
    schema: 'wb-itinerary/v1', tripId, basedOnRevision: null, summary: 'Two easy days',
    days: [
      { date: day1, items: [
        { ref: 'museum', kind: 'activity', title: 'City museum', time: '10:00', estimatedCost: 22, estimatedCostCurrency: 'EUR', needsBooking: true },
        { ref: 'walk', kind: 'activity', title: 'Old town walk', time: '15:00' },
      ] },
      { date: day2, items: [{ ref: 'market', kind: 'activity', title: 'Food market', time: '11:00' }] },
    ],
  };
  const draftRes = await page.request.post(`${API_BASE}/api/trips/${tripId}/itinerary-drafts`, { headers, data: { payload } });
  expect(draftRes.status()).toBe(201);
  const draftId = (await draftRes.json()).draft.id;

  await loginAsUser(page, user);
  await page.goto(`/app/trips/${tripId}/drafts/${draftId}`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('draft-review')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('draft-review-summary')).toContainText('3 new');
  await expect(page.getByText(/est\. .*22/).first()).toBeVisible();

  // Leave the walk out, apply the other two.
  const view = await (await page.request.get(`${API_BASE}/api/trips/${tripId}/itinerary-drafts/${draftId}`, { headers })).json();
  const walkOp = view.diff.operations.find((op: { ref: string }) => op.ref === 'walk');
  await page.getByTestId(`draft-op-toggle-${walkOp.id}`).click();
  await expect(page.getByTestId('draft-review-apply')).toContainText('Apply selected (2)');
  await page.getByTestId('draft-review-apply').click();
  await expect(page.getByTestId('draft-review-notice')).toContainText('2 changes applied');

  const activities = await (await page.request.get(`${API_BASE}/api/activities?tripId=${tripId}`, { headers })).json();
  const byName = new Map<string, { status?: string; date?: string; cost?: number; estimatedCost?: number }>(
    (Array.isArray(activities) ? activities : activities.activities ?? []).map((a: { name: string }) => [a.name, a]));
  expect(byName.has('Old town walk')).toBe(false);
  expect(byName.get('City museum')?.status).toBe('Needs Booking');
  expect(byName.get('Food market')?.status).toBe('Proposed');
  expect(String(byName.get('City museum')?.date ?? '')).toContain(day1);
  expect(String(byName.get('Food market')?.date ?? '')).toContain(day2);
  expect(Number(byName.get('City museum')?.cost ?? 0)).toBe(0);

  const expenses = await page.request.get(`${API_BASE}/api/expenses?tripId=${tripId}`, { headers });
  if (expenses.ok()) expect(await expenses.json()).toEqual([]);

  await page.getByTestId('draft-review-undo').click();
  await expect(page.getByTestId('draft-review-notice')).toContainText('Undone');
  const after = await (await page.request.get(`${API_BASE}/api/activities?tripId=${tripId}`, { headers })).json();
  expect((Array.isArray(after) ? after : after.activities ?? []).filter((a: { name: string }) => a.name === 'City museum')).toHaveLength(0);
});
