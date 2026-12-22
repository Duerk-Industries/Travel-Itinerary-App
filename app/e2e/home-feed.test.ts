import { expect, test, type APIRequestContext } from '@playwright/test';
import { API_BASE, loginAsUser, openTab, registerUser, type UserCredentials } from './fixtures';

// Step 5 of docs/social-feed-and-stories-plan.md. Both flags ship off, so start the server with them on:
//   STARTUP_FORCE_ENABLE_FEATURE_FLAGS=home_feed,blog_following npx playwright test app/e2e/home-feed.test.ts
const headersFor = async (request: APIRequestContext, user: UserCredentials): Promise<Record<string, string>> => {
  const login = await request.post(`${API_BASE}/api/web-auth/login`, { data: { email: user.email, password: user.password } });
  expect(login.ok()).toBeTruthy();
  return { Authorization: `Bearer ${(await login.json()).token}` };
};

test('a traveler opens their trip from the feed, and a blog follower only ever gets the public page', async ({ browser, request }) => {
  const features = await (await request.get(`${API_BASE}/api/auth/features`)).json();
  test.skip(features.featureHomeFeed !== true, 'Start the e2e server with STARTUP_FORCE_ENABLE_FEATURE_FLAGS=home_feed,blog_following');

  const owner = await registerUser(request, { firstName: 'Feed', lastName: `Owner_${Date.now()}` });
  const reader = await registerUser(request, { firstName: 'Feed', lastName: `Reader_${Date.now()}` });
  const headers = await headersFor(request, owner);
  const readerHeaders = await headersFor(request, reader);
  const day = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
  const created = await request.post(`${API_BASE}/api/trips/wizard`, { headers, data: { name: `Feed trip ${Date.now()}`, startDate: day, endDate: day, participants: [] } });
  expect(created.ok()).toBeTruthy();
  const createdBody = await created.json();
  const tripId = createdBody.trip?.id ?? createdBody.id;
  for (const [body, audience] of [['Lunch by the lighthouse', 'public'], ['A private note for travelers', 'travelers']]) {
    expect((await request.post(`${API_BASE}/api/trips/${tripId}/blog/items`, { headers, data: { kindKey: 'core.text', dayDate: day, body, audience } })).ok()).toBeTruthy();
  }
  expect((await request.patch(`${API_BASE}/api/trips/${tripId}/blog/publication/privacy`, { headers, data: { optIn: true } })).ok()).toBeTruthy();
  expect((await request.post(`${API_BASE}/api/trips/${tripId}/blog/publication/request`, { headers })).ok()).toBeTruthy();
  const { publicPath } = await (await request.get(`${API_BASE}/api/trips/${tripId}/blog`, { headers })).json();
  expect(publicPath).toBeTruthy();
  const { travelers } = await (await request.get(`${API_BASE}/public/blog${publicPath}/travelers`, { headers: readerHeaders })).json();
  const follow = await request.post(`${API_BASE}/api/account/blog-follows`, { headers: readerHeaders, data: { handle: travelers[0].handle } });
  expect(follow.ok()).toBeTruthy();

  const ownerContext = await browser.newContext();
  const readerContext = await browser.newContext();
  try {
    const readerPage = await readerContext.newPage();
    await loginAsUser(readerPage, reader);
    await openTab(readerPage, 'feed');
    const card = readerPage.getByTestId(`feed-card-${day}`);
    await expect(card).toContainText('Lunch by the lighthouse');
    await expect(card).not.toContainText('A private note');
    await readerPage.getByTestId(`feed-reactions-${day}-add`).click();
    await readerPage.getByTestId(`feed-reactions-${day}-pick-heart`).click();
    await expect(readerPage.getByTestId(`feed-reactions-${day}-chip-heart`)).toBeVisible();
    const opened = readerContext.waitForEvent('page');
    await readerPage.getByTestId(`feed-open-${day}`).click();
    const publicPage = await opened;
    await expect(publicPage).toHaveURL(new RegExp(`${publicPath}\\?day=${day}`));
    await expect(publicPage.getByText('Lunch by the lighthouse', { exact: true })).toBeVisible();
    await expect(publicPage.getByText('A private note for travelers')).toHaveCount(0);

    const ownerPage = await ownerContext.newPage();
    await loginAsUser(ownerPage, owner);
    await openTab(ownerPage, 'feed');
    await ownerPage.getByTestId(`feed-open-${day}`).click();
    await expect(ownerPage.getByText('A private note for travelers').first()).toBeVisible();
  } finally {
    await ownerContext.close();
    await readerContext.close();
  }
});
