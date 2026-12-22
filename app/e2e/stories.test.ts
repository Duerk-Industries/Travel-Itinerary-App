import { expect, test, type APIRequestContext } from '@playwright/test';
import { API_BASE, loginAsUser, openTab, registerUser, showStandInPhotos, type UserCredentials } from './fixtures';

// Step 7 of docs/social-feed-and-stories-plan.md. The flags ship off, so start the server with them on:
//   STARTUP_FORCE_ENABLE_FEATURE_FLAGS=home_feed,blog_following,trip_stories npx playwright test app/e2e/stories.test.ts
const headersFor = async (request: APIRequestContext, user: UserCredentials): Promise<Record<string, string>> => {
  const login = await request.post(`${API_BASE}/api/web-auth/login`, { data: { email: user.email, password: user.password } });
  expect(login.ok()).toBeTruthy();
  return { Authorization: `Bearer ${(await login.json()).token}` };
};
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test('a traveler posts a public Story, and a blog follower sees it, reacts, and gets only the public page', async ({ browser, request }) => {
  const features = await (await request.get(`${API_BASE}/api/auth/features`)).json();
  if (process.env.REQUIRE_SOCIAL_E2E) expect(features.featureHomeFeed).toBe(true);
  test.skip(features.featureHomeFeed !== true, 'Start the e2e server with STARTUP_FORCE_ENABLE_FEATURE_FLAGS=home_feed,blog_following,trip_stories');

  const owner = await registerUser(request, { firstName: 'Story', lastName: `Owner_${Date.now()}` });
  const reader = await registerUser(request, { firstName: 'Story', lastName: `Reader_${Date.now()}` });
  const headers = await headersFor(request, owner);
  const readerHeaders = await headersFor(request, reader);
  const day = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
  const created = await request.post(`${API_BASE}/api/trips/wizard`, { headers, data: { name: `Story trip ${Date.now()}`, startDate: day, endDate: day, participants: [] } });
  expect(created.ok()).toBeTruthy();
  const createdBody = await created.json();
  const tripId = createdBody.trip?.id ?? createdBody.id;
  expect((await request.patch(`${API_BASE}/api/trips/${tripId}/blog/publication/privacy`, { headers, data: { optIn: true } })).ok()).toBeTruthy();
  expect((await request.post(`${API_BASE}/api/trips/${tripId}/blog/publication/request`, { headers })).ok()).toBeTruthy();
  const { publicPath } = await (await request.get(`${API_BASE}/api/trips/${tripId}/blog`, { headers })).json();
  const { travelers } = await (await request.get(`${API_BASE}/public/blog${publicPath}/travelers`, { headers: readerHeaders })).json();
  expect((await request.post(`${API_BASE}/api/account/blog-follows`, { headers: readerHeaders, data: { handle: travelers[0].handle } })).ok()).toBeTruthy();

  const ownerContext = await browser.newContext();
  const readerContext = await browser.newContext();
  try {
    const ownerPage = await ownerContext.newPage();
    await loginAsUser(ownerPage, owner);
    await openTab(ownerPage, 'feed');
    await ownerPage.getByTestId('stories-add').click();
    const chooser = ownerPage.waitForEvent('filechooser');
    await ownerPage.getByTestId('story-composer-add-photos').click();
    await (await chooser).setFiles({ name: 'beach.png', mimeType: 'image/png', buffer: PIXEL });
    await ownerPage.getByTestId('story-composer-caption').fill('Lunch by the lighthouse');
    await ownerPage.getByTestId('story-audience-public').click();
    await ownerPage.getByTestId('story-composer-post').click();
    await expect(ownerPage.getByTestId('stories-mine')).toBeVisible({ timeout: 20_000 });

    const readerPage = await readerContext.newPage();
    await readerPage.clock.install();
    await showStandInPhotos(readerPage, '**/api/stories', ['url', 'thumbnailUrl']);
    await loginAsUser(readerPage, reader);
    await openTab(readerPage, 'feed');
    await readerPage.getByLabel(/Story O\.'s Story/).click();
    await readerPage.getByTestId('story-pause').click();
    await expect(readerPage.getByTestId('story-photo')).toBeVisible();
    await expect(readerPage.getByTestId('story-caption')).toHaveText('Lunch by the lighthouse');
    await readerPage.getByTestId('story-react-heart').click();
    await expect(readerPage.getByLabel('Remove heart')).toBeVisible();
    await readerPage.screenshot({ path: 'test-results/story-viewer.png' });
    // On its own, the last photo closes the viewer after its five seconds.
    await readerPage.getByTestId('story-pause').click();
    await expect(readerPage.getByTestId('story-viewer')).toHaveCount(0, { timeout: 8_000 });
    await readerPage.screenshot({ path: 'test-results/story-row.png' });
    await readerPage.getByLabel("Story O.'s Story, seen").click();
    await readerPage.getByTestId('story-pause').click();
    await readerPage.getByTestId('story-more').click();
    const opened = readerContext.waitForEvent('page');
    await readerPage.getByTestId('story-open-day').click();
    await expect(await opened).toHaveURL(new RegExp(`${publicPath}\\?day=${day}`));

    await readerPage.getByLabel("Story O.'s Story, seen").click();
    await readerPage.getByTestId('story-pause').click();
    await readerPage.clock.fastForward(25 * 3600000);
    await expect(readerPage.getByTestId('story-viewer')).toHaveCount(0);
    await expect(readerPage.getByLabel(/Story O\.'s Story/)).toHaveCount(0);

    await openTab(ownerPage, 'feed');
    await ownerPage.getByTestId('home-feed-refresh').click();
    await ownerPage.getByTestId('stories-mine').click();
    await ownerPage.getByTestId('story-pause').click();
    await expect(ownerPage.getByTestId('story-reactions')).toContainText('Story R.');
    await ownerPage.getByTestId('story-keep').click();
    await expect(ownerPage.getByTestId('story-kept')).toBeVisible();
    await ownerPage.getByTestId('story-delete').click();
    await ownerPage.getByTestId('story-delete-confirm').click();
    await expect(ownerPage.getByTestId('story-viewer')).toHaveCount(0);
    const { media } = await (await request.get(`${API_BASE}/api/trips/${tripId}/blog/media`, { headers })).json();
    expect(media).toHaveLength(1);
    expect((await (await request.get(`${API_BASE}/api/stories`, { headers: readerHeaders })).json()).people).toEqual([]);
  } finally {
    await ownerContext.close();
    await readerContext.close();
  }
});
