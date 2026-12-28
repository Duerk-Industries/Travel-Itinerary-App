import { expect, test, type APIRequestContext } from '@playwright/test';
import { API_BASE, loginAsUser, openTab, registerUser, type UserCredentials } from './fixtures';

// Step 5 of docs/social-feed-and-stories-plan.md. Both flags ship off, so start the server with them on:
//   STARTUP_FORCE_ENABLE_FEATURE_FLAGS=home_feed,blog_following npx playwright test app/e2e/home-feed.test.ts
const headersFor = async (request: APIRequestContext, user: UserCredentials): Promise<Record<string, string>> => {
  const login = await request.post(`${API_BASE}/api/web-auth/login`, { data: { email: user.email, password: user.password } });
  expect(login.ok()).toBeTruthy();
  return { Authorization: `Bearer ${(await login.json()).token}` };
};

test('the Feed button sits beside the download button and fits on small phones', async ({ page, request }) => {
  const features = await (await request.get(`${API_BASE}/api/auth/features`)).json();
  if (process.env.REQUIRE_SOCIAL_E2E) expect(features.featureHomeFeed).toBe(true);
  test.skip(features.featureHomeFeed !== true, 'Start the e2e server with STARTUP_FORCE_ENABLE_FEATURE_FLAGS=home_feed,blog_following');
  const user = await registerUser(request, { firstName: 'Feed', lastName: `Bar_${Date.now()}` });
  const day = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
  const created = await request.post(`${API_BASE}/api/trips/wizard`, { headers: await headersFor(request, user), data: { name: 'Top bar trip', startDate: day, endDate: day, participants: [] } });
  expect(created.ok()).toBeTruthy();
  await loginAsUser(page, user);
  const feed = page.getByTestId('topbar-feed');
  const download = page.getByTestId('offline-save-button');
  await expect(download).toBeVisible();
  await expect(page.getByTestId('home-nav-feed')).toHaveCount(0);
  for (const width of [320, 390, 800, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(feed).toBeVisible();
    await expect.poll(async () => {
      const [a, b] = [(await feed.boundingBox())!, (await download.boundingBox())!];
      return { sameRow: Math.abs(a.y + a.height / 2 - b.y - b.height / 2) < 4, touching: b.x >= a.x + a.width && b.x - a.x - a.width <= 24, tall: a.height >= 44, onScreen: a.x >= 0 && b.x + b.width <= width };
    }).toEqual({ sameRow: true, touching: true, tall: true, onScreen: true });
    await page.screenshot({ path: `test-results/feed-button-${width}.png`, clip: { x: 0, y: 0, width, height: 160 } });
  }
  await feed.click();
  await expect(page.getByTestId('home-feed')).toBeVisible();
  await expect(feed).toHaveAttribute('aria-current', 'page');
});

test('a traveler opens their trip from the feed, and a blog follower only ever gets the public page', async ({ browser, request }) => {
  test.setTimeout(120000);
  const features = await (await request.get(`${API_BASE}/api/auth/features`)).json();
  if (process.env.REQUIRE_SOCIAL_E2E) expect(features.featureHomeFeed).toBe(true);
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
  const visitorContext = await browser.newContext();
  try {
    const readerPage = await readerContext.newPage();
    await loginAsUser(readerPage, reader);
    // A sparse response still needs a way forward. Forward the second request to the server.
    await readerPage.route(/\/api\/feed(?:\?.*)?$/, route => route.fulfill({
      json: {days:[],nextCursor:new Date(Date.now()+60000).toISOString()},
    }), {times:1});
    await openTab(readerPage, 'feed');
    // Access goes while they are still scrolling: the next page must not bring the day.
    const sharing = async (choice: object) => expect((await request.patch(`${API_BASE}/api/trips/${tripId}/blog/publication/privacy`, { headers, data: choice })).ok()).toBeTruthy();
    await expect(readerPage.getByTestId('home-feed-more')).toBeVisible();
    await sharing({ optOut: true });
    await readerPage.getByTestId('home-feed-more').click();
    await expect(readerPage.getByTestId('home-feed-empty')).toBeVisible();
    await sharing({ optOut: false, optIn: true });
    await readerPage.getByTestId('home-feed-refresh').click();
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

    // Signing in from a public day comes back to the same day.
    const newcomer = await registerUser(request, { firstName: 'Feed', lastName: `Newcomer_${Date.now()}` });
    const visitorPage = await visitorContext.newPage();
    await visitorPage.goto(`${publicPath}?day=${day}`, { waitUntil: 'domcontentloaded' });
    await visitorPage.getByTestId(`public-blog-follow-${travelers[0].handle}-sign-in`).click();
    await visitorPage.getByRole('button', { name: 'Sign in', exact: true }).first().click();
    await visitorPage.getByPlaceholder(/^Email/).fill(newcomer.email);
    await visitorPage.getByPlaceholder('Password').fill(newcomer.password);
    await visitorPage.getByPlaceholder('Password').press('Enter');
    await expect(visitorPage).toHaveURL(new RegExp(`${publicPath}\\?day=${day}`));
    await expect(visitorPage.getByText('Lunch by the lighthouse', { exact: true })).toBeVisible();

    // A second contributor joins after the first page has been read.
    const mate = await registerUser(request,{firstName:'Joint',lastName:'Contributor'});
    const mateHeaders = await headersFor(request,mate);
    const base = API_BASE + '/api/trips/' + tripId;
    expect((await request.post(base+'/share/invites',{headers,data:{invites:[{email:mate.email,role:'member'}]}})).ok()).toBeTruthy();
    const pending = await (await request.get(API_BASE+'/api/trips/share/invites/pending',{headers:mateHeaders})).json();
    const invitation = pending.invites.find((row:{tripId:string}) => row.tripId === tripId);
    expect((await request.post(API_BASE+'/api/trips/share/invites/'+invitation.id+'/accept',{headers:mateHeaders})).ok()).toBeTruthy();
    expect((await request.patch(base+'/blog/publication/privacy',{headers:mateHeaders,data:{optIn:true}})).ok()).toBeTruthy();
    expect((await request.post(base+'/blog/items',{headers:mateHeaders,data:{kindKey:'core.text',dayDate:day,body:'Another lighthouse',audience:'public'}})).ok()).toBeTruthy();
    await readerPage.getByTestId('home-feed-refresh').click();
    // Refreshing replaces the cards, which would close a menu opened too soon.
    await expect(readerPage.getByTestId('home-feed-refresh')).toBeEnabled();
    await readerPage.getByTestId('feed-more-'+day).click();
    await expect(card.getByText('Block person',{exact:true})).toHaveCount(2);
    await readerPage.keyboard.press('Escape');
    await expect(card.getByText('Block person',{exact:true})).toHaveCount(0);
    await readerPage.getByTestId('feed-more-'+day).click();
    const contributor = card.getByRole('heading',{name:/Joint C/}).locator('..');
    await contributor.getByText('Report post').click();
    await contributor.getByText('Spam').click();
    await expect(contributor).toContainText("Thanks. We'll review it.");
    await contributor.getByText('Block person').click();
    await contributor.getByText('Confirm block').click();
    await expect(card).toContainText('Lunch by the lighthouse');
    await expect(card).not.toContainText('Another lighthouse');
  } finally {
    await ownerContext.close();
    await readerContext.close();
    await visitorContext.close();
  }
});
