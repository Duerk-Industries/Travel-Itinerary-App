import { expect, test } from '@playwright/test';
import { API_BASE, loginAsUser, registerUser } from './fixtures';

// AI Draft in a real browser (docs/implementation_plans/ai-draft-trip-blog-plan.md): one press fills the
// blog's days, leaving the page doesn't lose the run, and posting is a separate choice. The AI Draft
// addresses are stood in for here, so nothing is ever sent to an AI. The server's own rules are tested in
// server/__tests__/blog-ai-draft.test.ts.
test('one press drafts each day, survives leaving, and posts only when told to', async ({ page, request }) => {
  test.setTimeout(120000);
  const user = await registerUser(request, { firstName: 'Ida', lastName: `Writer_${Date.now()}` });
  const login = await request.post(`${API_BASE}/api/web-auth/login`, { data: { email: user.email, password: user.password } });
  const headers = { Authorization: `Bearer ${(await login.json()).token}` };
  const day = (offset: number) => new Date(Date.now() + offset * 86400_000).toISOString().slice(0, 10);
  const days = [day(-3), day(-2)];
  const created = await (await request.post(`${API_BASE}/api/trips/wizard`, { headers, data: { name: `Draft trip ${Date.now()}`, startDate: days[0], endDate: day(1), participants: [] } })).json();
  const tripId = created.trip?.id ?? created.id;
  expect((await request.get(`${API_BASE}/api/trips/${tripId}/blog`, { headers })).ok()).toBeTruthy();

  let consent = { allowed: false, useSavedLocations: false, keepLocations: false, lookupPlaces: false };
  let run: any = null;
  const drafts = new Map<string, any>();
  const posts: any[] = [];
  let starts = 0;
  const finish = (date: string) => {
    run.days.find((entry: any) => entry.date === date).status = 'ready';
    drafts.set(date, { date, version: 1, state: 'draft', isRewriting: false, headline: `Morning by the river, ${date}`, body: '<p>We followed the river past pale stone walls and stopped where the path opened onto the water.</p>', sources: [{ title: 'Belém Tower', url: 'https://en.wikipedia.org/wiki/Bel%C3%A9m_Tower' }],
      needsCheck: date === days[1], errorCode: null, itemId: null, editedByPerson: false, canRedraft: true, newPhotoCount: 0 });
  };
  const context = page.context();
  await context.route(/\/blog\/capabilities$/, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, features: { ...body.features, trip_blog_ai_drafts: true } } });
  });
  await context.route(/\/api\/account\/blog-ai-draft$/, async (route) => {
    if (route.request().method() === 'PUT') consent = { ...consent, ...route.request().postDataJSON() };
    await route.fulfill({ json: { available: true, consent } });
  });
  await context.route(/\/blog\/ai-drafts(\/.*)?$/, async (route) => {
    const path = new URL(route.request().url()).pathname.split('/ai-drafts')[1];
    const post = route.request().method() === 'POST';
    if (post && path === '/runs') {
      starts += 1;
      run = { runId: 'r1', state: 'active', days: days.map((date, index) => ({ date, status: index ? 'queued' : 'writing', reason: null })) };
      return route.fulfill({ status: 202, json: { run, nothingToDraft: null } });
    }
    if (post && path.endsWith('/post')) {
      const date = path.split('/')[1];
      const body = route.request().postDataJSON();
      posts.push(body);
      const item = await request.post(`${API_BASE}/api/trips/${tripId}/blog/items`, { headers, data: { kindKey: 'core.text', dayDate: date, body: drafts.get(date).body, audience: body.audience } });
      expect(item.ok()).toBeTruthy();
      drafts.set(date, { ...drafts.get(date), state: 'posted', headline: null, body: null });
      return route.fulfill({ json: { itemId: 'posted', alreadyPosted: false } });
    }
    if (path.startsWith('/runs/')) return route.fulfill({ json: { run } });
    return route.fulfill({ json: { available: true, consent, run, drafts: [...drafts.values()] } });
  });

  await loginAsUser(page, user);
  // The blog has no address of its own: it opens from the Home menu.
  const openBlog = async (returning = false) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    // Coming back, the app opens the itinerary of a trip that is under way.
    if (returning) await page.getByLabel('Home', { exact: true }).first().click();
    await page.getByText('Trip Blog', { exact: true }).first().click();
  };
  await openBlog();
  await page.getByTestId('blog-actions-menu').click();
  await page.getByTestId('blog-ai-draft').click();
  await expect(page.getByText('Let AI draft your blog?')).toBeVisible();
  await expect(page.getByTestId('ai-draft-choice-lookupPlaces')).toHaveAttribute('aria-checked', 'false');
  await page.getByTestId('ai-draft-choice-lookupPlaces').click();
  await expect(page.getByTestId('ai-draft-choice-lookupPlaces')).toHaveAttribute('aria-checked', 'true');
  await page.screenshot({ path: test.info().outputPath('permission.png') });
  await page.getByTestId('ai-draft-allow').click();
  await expect(page.getByText('Drafting 1 of 2')).toBeVisible();
  await expect(page.getByTestId(`ai-draft-card-${days[0]}`)).toBeVisible();

  // Finished while the page is closed: it is there on return, and the run carries on being shown.
  await page.goto('about:blank');
  finish(days[0]);
  run.days[1].status = 'writing';
  await openBlog(true);
  await expect(page.getByText(`Morning by the river, ${days[0]}`)).toBeVisible();
  await expect(page.getByText('Drafting 2 of 2')).toBeVisible();
  finish(days[1]);
  run.state = 'done';
  await expect(page.getByText('2 drafts are ready to review.')).toBeVisible({ timeout: 15000 });
  await expect(page.getByText('Check the place names, and that every photo is from this day.')).toBeVisible();
  expect(starts).toBe(1);
  expect(posts).toEqual([]);
  await page.screenshot({ path: test.info().outputPath('drafts.png'), fullPage: true });

  await page.getByTestId('blog-actions-menu').click();
  await page.getByTestId('blog-ai-draft-post-all').click();
  await page.screenshot({ path: test.info().outputPath('post-all.png') });
  await page.getByTestId('ai-draft-post-all-confirm').click();
  await expect(page.getByText(/^2 entries posted\./)).toBeVisible();
  expect(posts.map((body) => body.audience)).toEqual(['travelers', 'travelers']);
  await expect(page.locator('[data-testid^="ai-draft-card-"]')).toHaveCount(0);
  const blog = await (await request.get(`${API_BASE}/api/trips/${tripId}/blog`, { headers })).json();
  expect(blog.days.flatMap((entry: any) => entry.items).map((item: any) => item.audience)).toEqual(['travelers', 'travelers']);

  await page.setViewportSize({ width: 390, height: 844 });
  await openBlog(true);
  await expect(page.getByTestId('blog-camera-capture')).toBeVisible();
  await page.getByTestId('blog-actions-menu').click();
  await expect(page.getByTestId('blog-ai-draft')).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('phone.png') });
});
