import { expect, test, type APIRequestContext } from '@playwright/test';
import { API_BASE, loginAsUser, registerUser, type UserCredentials } from './fixtures';

// Step 6 of docs/social-feed-and-stories-plan.md. The flag ships off, so start the server with it on:
//   STARTUP_FORCE_ENABLE_FEATURE_FLAGS=save_to_trip npx playwright test app/e2e/save-to-trip.test.ts
const headersFor = async (request: APIRequestContext, user: UserCredentials): Promise<Record<string, string>> => {
  const login = await request.post(`${API_BASE}/api/web-auth/login`, { data: { email: user.email, password: user.password } });
  expect(login.ok()).toBeTruthy();
  return { Authorization: `Bearer ${(await login.json()).token}` };
};

test('a signed-in reader saves a place from a public blog to their own trip', async ({ page, request }) => {
  const owner = await registerUser(request, { firstName: 'Save', lastName: `Owner_${Date.now()}` });
  const reader = await registerUser(request, { firstName: 'Save', lastName: `Reader_${Date.now()}` });
  const headers = await headersFor(request, owner);
  const readerHeaders = await headersFor(request, reader);
  const probe = await request.get(`${API_BASE}/api/account/saved-places`, { headers });
  test.skip(probe.status() === 404, 'Start the e2e server with STARTUP_FORCE_ENABLE_FEATURE_FLAGS=save_to_trip');

  const day = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
  const createTrip = async (as: Record<string, string>, name: string): Promise<string> => {
    const created = await request.post(`${API_BASE}/api/trips/wizard`, { headers: as, data: { name, startDate: day, endDate: day, participants: [] } });
    expect(created.ok()).toBeTruthy();
    const body = await created.json();
    return body.trip?.id ?? body.id;
  };
  const tripId = await createTrip(headers, `Save source ${Date.now()}`);
  const mine = await createTrip(readerHeaders, 'My next trip');
  const itinerary = await (await request.post(`${API_BASE}/api/itineraries`, { headers, data: { tripId, destination: 'Harbour', days: 1 } })).json();
  expect((await request.post(`${API_BASE}/api/itineraries/${itinerary.id}/details`, { headers, data: { day: 1, kind: 'place', activity: 'Old Lighthouse', noteBody: 'the view is lovely' } })).ok()).toBeTruthy();
  expect((await request.patch(`${API_BASE}/api/trips/${tripId}/blog/publication/privacy`, { headers, data: { optIn: true } })).ok()).toBeTruthy();
  expect((await request.post(`${API_BASE}/api/trips/${tripId}/blog/publication/request`, { headers })).ok()).toBeTruthy();
  const { publicPath } = await (await request.get(`${API_BASE}/api/trips/${tripId}/blog`, { headers })).json();

  // Signed out, there is nothing to save to.
  await page.goto(publicPath, { waitUntil: 'domcontentloaded' });
  await expect(page.getByText(/Old Lighthouse/).first()).toBeVisible();
  await expect(page.locator('[data-testid^="public-blog-save-"]')).toHaveCount(0);

  await loginAsUser(page, reader);
  await page.goto(publicPath, { waitUntil: 'domcontentloaded' });
  await page.locator('[data-testid^="public-blog-save-"][data-testid$="-open"]').click();
  await page.getByText('My next trip', { exact: true }).click();
  await expect(page.getByText('Saved from a trip you follow.', { exact: true })).toBeVisible();
  const activities = await (await request.get(`${API_BASE}/api/activities?tripId=${mine}`, { headers: readerHeaders })).json();
  expect(activities.map((activity: any) => [activity.name, activity.status])).toEqual([['Old Lighthouse', 'Proposed']]);
});
