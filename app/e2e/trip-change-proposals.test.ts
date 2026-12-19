import { expect, test } from '@playwright/test';
import { API_BASE, loginAsUser, registerUser } from './fixtures';

// Proposals on the trip overview: new trip dates, and ideas without a day. Same flag as itinerary-drafts.test.ts:
//   STARTUP_FORCE_ENABLE_FEATURE_FLAGS=itinerary_drafts npx playwright test app/e2e/trip-change-proposals.test.ts

const isoDay = (offsetDays: number) => new Date(Date.now() + offsetDays * 86400_000).toISOString().slice(0, 10);

test('accept proposed trip dates and see ideas without a day on the overview', async ({ page }, testInfo) => {
  const features = await (await page.request.get(`${API_BASE}/api/auth/features`)).json();
  test.skip(features.featureItineraryDrafts !== true, 'Start the e2e server with STARTUP_FORCE_ENABLE_FEATURE_FLAGS=itinerary_drafts');

  const user = await registerUser(page.request);
  const login = await page.request.post(`${API_BASE}/api/web-auth/login`, { data: { email: user.email, password: user.password } });
  const headers = { Authorization: `Bearer ${(await login.json()).token}` };
  const [start, end, newEnd] = [isoDay(10), isoDay(12), isoDay(14)];
  const created = await (await page.request.post(`${API_BASE}/api/trips/wizard`, { headers,
    data: { name: `Changes e2e ${Date.now()}`, startDate: start, endDate: end, participants: [] } })).json();
  const tripId = created.trip?.id ?? created.id;
  const propose = async (extra: Record<string, unknown>) => {
    const res = await page.request.post(`${API_BASE}/api/trips/${tripId}/itinerary-drafts`, { headers,
      data: { payload: { schema: 'wb-itinerary/v1', tripId, basedOnRevision: null, days: [], ...extra } } });
    expect(res.status()).toBe(201);
  };
  await propose({ tripChanges: { startDate: start, endDate: newEnd, reason: 'Your return flight is two days later' } });
  await propose({ unscheduled: [{ ref: 'tiles', kind: 'activity', title: 'Tile museum' }] });

  await loginAsUser(page, user);
  await page.goto(`/app/trips/${tripId}/overview`, { waitUntil: 'domcontentloaded' });
  await page.getByText('Itinerary', { exact: true }).first().click();
  await expect(page.getByText('Suggested trip changes')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/return flight is two days later/)).toBeVisible();
  await expect(page.getByText(`Trip ends: ${end} → ${newEnd}`)).toBeVisible();
  await expect(page.getByText('Ideas without a day')).toBeVisible();
  await expect(page.getByText('Tile museum')).toBeVisible();
  await page.getByText('Suggested trip changes').scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('proposals.png') });

  await page.getByText('Change trip', { exact: true }).click();
  await expect(page.getByText('Suggested trip changes')).toBeHidden();
  const trip = await (await page.request.get(`${API_BASE}/api/trips`, { headers })).json();
  const mine = (Array.isArray(trip) ? trip : trip.trips).find((t: { id: string }) => t.id === tripId);
  expect(String(mine.endDate)).toContain(newEnd);
  await page.screenshot({ path: testInfo.outputPath('accepted.png') });

  // The same cards on a phone-sized screen.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByText('Ideas without a day').scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('phone.png') });
});
