import { expect, test, type APIRequestContext } from '@playwright/test';
import { API_BASE, loginAsUser, registerUser, type UserCredentials } from './fixtures';

// Step 3 of docs/social-feed-and-stories-plan.md: alerts, and blocking a follower. Start the server with
//   STARTUP_FORCE_ENABLE_FEATURE_FLAGS=blog_following,user_blocking,notifications_in_app,planning_notifications
const headersFor = async (request: APIRequestContext, user: UserCredentials): Promise<Record<string, string>> => {
  const login = await request.post(`${API_BASE}/api/web-auth/login`, { data: { email: user.email, password: user.password } });
  expect(login.ok()).toBeTruthy();
  return { Authorization: `Bearer ${(await login.json()).token}` };
};

test('a new follower is announced, can ask for post alerts, and can be blocked', async ({ browser, request }) => {
  test.setTimeout(120000);
  const owner = await registerUser(request, { firstName: 'Olive', lastName: `Owner_${Date.now()}` });
  const reader = await registerUser(request, { firstName: 'Remy', lastName: `Reader_${Date.now()}` });
  const headers = await headersFor(request, owner);
  const readerHeaders = await headersFor(request, reader);
  const available = await request.get(`${API_BASE}/api/account/blog-follows`, { headers });
  const inbox = await request.get(`${API_BASE}/api/notifications`, { headers });
  const ready = available.ok() && inbox.ok();
  if (process.env.REQUIRE_SOCIAL_E2E) expect(ready).toBe(true);
  test.skip(!ready, 'Blog follows or the inbox are switched off');

  const day = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
  const created = await (await request.post(`${API_BASE}/api/trips/wizard`, { headers, data: { name: `Follow trip ${Date.now()}`, startDate: day, endDate: day, participants: [] } })).json();
  const base = `${API_BASE}/api/trips/${created.trip?.id ?? created.id}/blog`;
  expect((await request.post(`${base}/items`, { headers, data: { kindKey: 'core.text', dayDate: day, body: 'Public note', audience: 'public' } })).ok()).toBeTruthy();
  expect((await request.patch(`${base}/publication/privacy`, { headers, data: { optIn: true } })).ok()).toBeTruthy();
  expect((await request.post(`${base}/publication/request`, { headers })).ok()).toBeTruthy();
  const { publicPath } = await (await request.get(base, { headers })).json();
  const { travelers } = await (await request.get(`${API_BASE}/public/blog${publicPath}/travelers`, { headers: readerHeaders })).json();
  const handle = travelers[0].handle;

  const ownerContext = await browser.newContext();
  const readerContext = await browser.newContext();
  try {
    const readerPage = await readerContext.newPage();
    await loginAsUser(readerPage, reader);
    await readerPage.goto(`/people/${handle}`, { waitUntil: 'domcontentloaded' });
    await readerPage.getByTestId('public-profile-follow').click();
    const alerts = readerPage.getByTestId('public-profile-post-alerts');
    await expect(alerts).toHaveAttribute('aria-checked', 'false');
    await alerts.click();
    await expect(alerts).toHaveAttribute('aria-checked', 'true');
    await readerPage.reload({ waitUntil: 'domcontentloaded' });
    await expect(alerts).toHaveAttribute('aria-checked', 'true');
    await readerPage.screenshot({ path: test.info().outputPath('profile.png') });

    const ownerPage = await ownerContext.newPage();
    await loginAsUser(ownerPage, owner);
    await ownerPage.getByRole('button', { name: /^Notifications, [1-9]/ }).click();
    await ownerPage.getByText(/You have a new blog follower/).click();
    const section = ownerPage.getByTestId('blog-follows-section');
    const row = section.locator('[data-testid^="blog-follower-"]').filter({ hasText: 'Remy' }).first();
    await expect(row).toBeVisible();
    await row.scrollIntoViewIfNeeded();
    await ownerPage.screenshot({ path: test.info().outputPath('followers.png') });
    await row.getByRole('button', { name: /^Block Remy/ }).click();
    await expect(ownerPage.getByText(/^Block Remy .*\?$/)).toBeVisible();
    await ownerPage.screenshot({ path: test.info().outputPath('block.png') });
    await ownerPage.getByText('Block', { exact: true }).last().click();
    await expect(section.getByTestId('blog-followers-empty')).toBeVisible();
    // The Blocked people list on the same page shows them without a reload.
    await expect(ownerPage.getByRole('button', { name: /^Unblock Remy/ })).toBeVisible();

    await readerPage.reload({ waitUntil: 'domcontentloaded' });
    await expect(readerPage.getByTestId('public-profile-missing')).toBeVisible();
  } finally {
    await ownerContext.close();
    await readerContext.close();
  }
});
