import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { API_BASE, loginAsUser, openTab, registerUser, showStandInPhotos, type UserCredentials } from './fixtures';

test.use({ launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] } });

// The day editor ships off, so start the server with it on:
//   STARTUP_FORCE_ENABLE_FEATURE_FLAGS=trip_blog_day_editor npx playwright test app/e2e/blog-day-editor.test.ts
const headersFor = async (request: APIRequestContext, user: UserCredentials): Promise<Record<string, string>> => {
  const login = await request.post(`${API_BASE}/api/web-auth/login`, { data: { email: user.email, password: user.password } });
  expect(login.ok()).toBeTruthy();
  return { Authorization: `Bearer ${(await login.json()).token}` };
};
const later = (days: number) => new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10);
const noSidewaysScroll = async (page: Page) => {
  const { wide, viewport } = await page.evaluate(() => ({
    viewport: window.innerWidth,
    wide: [...document.querySelectorAll<HTMLElement>('[data-testid="blog-scroll"], [data-testid="public-blog-scroll"], [data-testid="blog-day-editor-sheet"]')]
      .filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.dataset.testid),
  }));
  expect(wide, `scrolls sideways at ${viewport}px`).toEqual([]);
};

for (const width of [390, 1280]) {
  test(`edit one blog day at ${width}px, then read it signed out`, async ({ page, browser, request }, testInfo) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 844 });
    const user = await registerUser(request, { firstName: 'Day', lastName: `Editor_${width}_${Date.now()}` });
    const headers = await headersFor(request, user);
    const [day, emptyDay] = [later(3), later(4)];
    const created = await (await request.post(`${API_BASE}/api/trips/wizard`, { headers, data: { name: `Day editor ${Date.now()}`, startDate: day, endDate: emptyDay, participants: [] } })).json();
    const tripId = created.trip?.id ?? created.id;
    const base = `${API_BASE}/api/trips/${tripId}/blog`;
    const { features } = await (await request.get(`${base}/capabilities`, { headers })).json();
    if (process.env.REQUIRE_SOCIAL_E2E) expect(features.trip_blog_day_editor).toBe(true);
    test.skip(features.trip_blog_day_editor !== true, 'Start the e2e server with STARTUP_FORCE_ENABLE_FEATURE_FLAGS=trip_blog_day_editor');

    expect((await request.get(base, { headers })).ok()).toBeTruthy();
    const activity = await request.post(`${API_BASE}/api/activities`, { headers, data: { tripId, status: 'Completed', activityType: 'Other', name: 'Harbour walk', date: day, paidBy: [], travelerIds: [] } });
    expect(activity.ok()).toBeTruthy();
    const repeatActivity = await request.post(`${API_BASE}/api/activities`, { headers, data: { tripId, status: 'Completed', activityType: 'Other', name: 'Harbour walk', date: day, startTime: '17:30', paidBy: [], travelerIds: [] } });
    expect(repeatActivity.ok()).toBeTruthy();
    const ratedActivity = await request.post(`${API_BASE}/api/activities`, { headers, data: { tripId, status: 'Completed', activityType: 'Other', name: 'Market visit', date: day, paidBy: [], travelerIds: [] } });
    expect(ratedActivity.ok()).toBeTruthy();
    const { id: ratedActivityId } = await ratedActivity.json();
    expect((await request.post(`${API_BASE}/api/activities/${ratedActivityId}/rating`, { headers, data: { stars: 3 } })).ok()).toBeTruthy();
    const post = async (body: string, extra: object = {}) => {
      const response = await request.post(`${base}/items`, { headers, data: { kindKey: 'core.text', dayDate: day, body, audience: 'public', ...extra } });
      expect(response.ok()).toBeTruthy();
      return response.json();
    };
    const story = await post('We walked along the harbour until the lights came on.');
    await post('Only for us: the hotel surprise.', { audience: 'travelers' });
    for (let index = 0; index < 5; index += 1) {
      const init = await request.post(`${base}/media/upload-init`, { headers: { ...headers, 'Idempotency-Key': `day-${width}-${index}-${Date.now()}` },
        data: { dayDate: day, mediaKind: 'photo', mimeType: 'image/jpeg', byteSize: 1024, altText: `Harbour ${index + 1}`, audience: 'public' } });
      expect(init.ok()).toBeTruthy();
      expect((await request.post(`${base}/media/${(await init.json()).asset.id}/complete`, { headers, data: { physicalBytes: 1024 } })).ok()).toBeTruthy();
    }

    await showStandInPhotos(page, /\/api\/trips\/[^/]+\/blog(\?|$)/, ['primaryUrl', 'thumbnailUrl']);
    await loginAsUser(page, user);
    await openTab(page, 'blog');
    const card = page.getByTestId(`blog-day-${day}`).first();
    await expect(card.getByText('We walked along the harbour until the lights came on.')).toBeVisible();
    await expect(card.getByTestId(/^blog-add-day-/)).toHaveCount(1);
    await expect(card.getByText(/@example\.com/)).toHaveCount(0);
    await noSidewaysScroll(page);
    await page.screenshot({ path: testInfo.outputPath('reading.png') });
    if (width === 390) {
      // Chat sits in the top bar, clear of the blog.
      const [chat, blogTop] = await Promise.all([page.getByTestId('chat-fab').boundingBox(), page.getByTestId('blog-scroll').boundingBox()]);
      expect(chat!.y + chat!.height).toBeLessThanOrEqual(blogTop!.y);
    }
    for (const control of [page.getByTestId(`blog-edit-day-${day}`), page.getByTestId(`blog-add-day-${day}`)]) {
      const box = await control.boundingBox();
      expect(Math.min(box!.width, box!.height)).toBeGreaterThanOrEqual(44);
    }

    // Into the day and back, by keyboard.
    await page.getByTestId(`blog-edit-day-${day}`).focus();
    await page.keyboard.press('Enter');
    const editor = width === 390 ? page.getByTestId('blog-day-editor-sheet') : card;
    const headline = editor.getByTestId(`blog-day-headline-input-${day}`);
    const blogReads: string[] = [];
    const recordRead = (req: import('@playwright/test').Request) => {
      if (req.method() === 'GET' && req.url().split('?')[0] === base) blogReads.push(req.url());
    };
    page.on('request', recordRead);
    const autosave = page.waitForResponse(response => response.url() === `${base}/days/${day}` && response.request().method() === 'PATCH');
    await headline.fill('Harbour lights');
    const scrollTop = () => page.getByTestId('blog-scroll').evaluate(node => node.scrollTop);
    const offset = await scrollTop();
    expect((await autosave).ok()).toBeTruthy();
    await expect(editor.getByText(/^Saved /)).toBeVisible();
    await expect(headline).toBeFocused();
    expect(await scrollTop()).toBe(offset);
    expect(blogReads).toEqual([]);
    page.off('request', recordRead);
    await expect(editor.getByText(/Travelers only/)).toBeVisible();
    await expect(editor.getByLabel('Add a reaction')).toHaveCount(0);
    await noSidewaysScroll(page);
    await page.screenshot({ path: testInfo.outputPath('editing.png') });

    const spokenText = 'We stopped to watch the boats.';
    await page.route(`${base}/transcribe`, async route => {
      const recording = route.request().postDataBuffer();
      expect(recording?.includes(Buffer.from('Content-Type: audio/webm'))).toBe(true);
      expect(recording?.includes(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))).toBe(true);
      await route.fulfill({ json: { text: spokenText } });
    });
    const dictate = editor.getByTestId(`blog-item-editor-${story.id}-dictate`);
    await dictate.click();
    await expect(dictate).toHaveAccessibleName('Stop recording');
    await dictate.click();
    await expect.poll(async () => {
      const blog = await (await request.get(base, { headers })).json();
      return blog.days[0].items.find((item: { id: string }) => item.id === story.id)?.body;
    }).toContain(`We walked along the harbour until the lights came on.</p><p>${spokenText}`);

    // Rate a place: + Add, Rate a place, a star, Save.
    await editor.getByTestId(`blog-add-day-${day}`).click();
    await page.getByTestId('blog-day-add-menu').getByText('Rate a place', { exact: true }).click();
    const dialog = page.getByTestId('blog-rate-place');
    await expect(dialog.getByText('Market visit', { exact: true })).toHaveCount(0);
    await dialog.getByTestId(/^blog-rate-.*-star-4$/).click();
    await dialog.getByTestId('blog-rate-note').fill('Go at sunset');
    await page.screenshot({ path: testInfo.outputPath('rating.png') });
    await dialog.getByTestId('blog-rate-save').click();
    await expect(dialog).toHaveCount(0);
    await expect(editor.getByText('Go at sunset')).toBeVisible();
    await editor.getByTestId(`blog-add-day-${day}`).click();
    const addMenu = page.getByTestId('blog-day-add-menu');
    await expect(addMenu.getByText('Rate a place', { exact: true })).toHaveCount(0);
    await addMenu.getByText('Cancel', { exact: true }).click();

    await editor.getByTestId(`blog-day-editor-done-${day}`).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId(`blog-day-headline-input-${day}`)).toHaveCount(0);
    await expect(page.getByTestId(`blog-edit-day-${day}`)).toBeFocused();
    await expect.poll(async () => (await (await request.get(base, { headers })).json()).days[0].headline).toBe('Harbour lights');

    // Signed out.
    expect((await request.post(`${base}/publication/request`, { headers })).ok()).toBeTruthy();
    const { publicPath } = await (await request.get(base, { headers })).json();
    const raw = await (await request.get(`${API_BASE}/public/blog${publicPath}`)).text();
    expect(raw).not.toContain('hotel surprise');
    const reader = await browser.newPage({ viewport: { width, height: 844 } });
    try {
      await showStandInPhotos(reader, /\/public\/blog\/[^/]+\/[^/?]+$/, ['primaryUrl', 'thumbnailUrl']);
      await reader.goto(`${new URL(page.url()).origin}${publicPath}`, { waitUntil: 'domcontentloaded' });
      await expect(reader.getByText('Harbour lights', { exact: true })).toBeVisible();
      await expect(reader.getByText('★★★★☆ Harbour walk')).toBeVisible();
      await expect(reader.getByText(/hotel surprise/)).toHaveCount(0);
      await expect(reader.getByText(/^(Edit|\+ Add|Add a photo or story)$/)).toHaveCount(0);
      await noSidewaysScroll(reader);
      await reader.screenshot({ path: testInfo.outputPath('public-top.png') });
      await reader.getByTestId(`public-blog-day-${day}`).screenshot({ path: testInfo.outputPath('public-day.png') });
    } finally { await reader.close(); }
  });
}
