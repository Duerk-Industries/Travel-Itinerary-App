import { expect, test } from '@playwright/test';
import { API_BASE, loginAsUser, openTab, registerUser } from './fixtures';

for (const width of [390, 1280]) {
  test(`R1 personal blog privacy and public reader at ${width}px`, async ({ page, browser }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height: 844 });
    const user = await registerUser(page.request);
    const login = await page.request.post(`${API_BASE}/api/web-auth/login`, { data: { email: user.email, password: user.password } });
    expect(login.ok()).toBeTruthy();
    const { token } = await login.json();
    const headers = { Authorization: `Bearer ${token}` };
    const day = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
    const laterDay = new Date(Date.now() + 5 * 86400_000).toISOString().slice(0, 10);
    const privateDay = new Date(Date.now() + 4 * 86400_000).toISOString().slice(0, 10);
    const created = await page.request.post(`${API_BASE}/api/trips/wizard`, { headers,
      data: { name: `R1 browser ${width} ${Date.now()}`, startDate: day, endDate: laterDay, participants: [] } });
    expect(created.ok()).toBeTruthy();
    const payload = await created.json(), tripId = payload.trip?.id ?? payload.id;
    const item = await page.request.post(`${API_BASE}/api/trips/${tripId}/blog/items`, { headers,
      data: { kindKey: 'core.text', dayDate: day, body: 'A public story for the R1 browser check.', audience: 'public' } });
    expect(item.ok()).toBeTruthy();
    const source = await page.request.post(`${API_BASE}/api/activities`, { headers,
      data:{tripId,status:'Proposed',activityType:'Other',name:'Private itinerary title',date:laterDay,
        reference:'Private booking reference',paidBy:[],travelerIds:[]} });
    expect(source.ok()).toBeTruthy();
    const { id: sourceId } = await source.json();
    for (const [dayDate, body, audience] of [
      [privateDay, 'A private middle day.', 'travelers'],
      [laterDay, 'The final public entry.', 'public'],
    ]) {
      const posted = await page.request.post(`${API_BASE}/api/trips/${tripId}/blog/items`, { headers,
        data: { kindKey: 'core.text', dayDate, body, audience, ...(audience === 'public' ? {journalDetails:{
          recap:true,facts:[{kind:'activity',sourceId,label:'Walk the coast',tip:'Bring water'}],
        }} : {}) } });
      expect(posted.ok()).toBeTruthy();
    }
    expect((await page.request.patch(`${API_BASE}/api/account/blog-defaults`, { headers, data: { publicByDefault: false } })).ok()).toBeTruthy();
    await loginAsUser(page, user);
    await openTab(page, 'blog');
    await page.getByTestId('blog-tools-toggle').click();
    await expect(page.getByTestId('blog-publication-check-start')).toContainText('Goes public on');
    await expect(page.getByTestId('blog-make-public-now')).toBeDisabled();
    await page.getByTestId('blog-trip-opt-in').click();
    await expect(page.getByTestId('blog-make-public-now')).toBeEnabled();
    await page.getByTestId('blog-make-public-now').click();
    await expect(page.getByText('Public viewing is on', { exact: true })).toBeVisible();
    const blog = await (await page.request.get(`${API_BASE}/api/trips/${tripId}/blog`, { headers })).json();
    expect(blog.publicPath).toBeTruthy();
    const publicUrl = `${API_BASE}/public/blog${blog.publicPath}`;
    const publicResult = await page.request.get(publicUrl);
    expect(publicResult.status()).toBe(200);
    expect(publicResult.headers()['cache-control']).toContain('no-store');
    const origin = new URL(page.url()).origin;
    const anonymous = await browser.newPage({ viewport: { width, height: 844 } });
    try {
      await anonymous.goto(`${origin}${blog.publicPath}`, { waitUntil: 'domcontentloaded' });
      await expect(anonymous.getByText('A public story for the R1 browser check.', { exact: true })).toBeVisible();
      await anonymous.getByRole('button', {name:'Map',exact:true}).click();
      await expect(anonymous.getByTestId('public-blog-map-view')).toBeVisible();
      await anonymous.getByRole('button', {name:/Day 3/}).click();
      await expect(anonymous.getByTestId(`public-blog-day-${laterDay}`)).toBeVisible();
      await anonymous.getByRole('button', {name:'Photos',exact:true}).click();
      await expect(anonymous.getByText('No photos have been shared yet.')).toBeVisible();
      await anonymous.getByRole('button', {name:'Itinerary',exact:true}).click();
      await expect(anonymous.getByText('Walk the coast · Planned')).toBeVisible();
      await expect(anonymous.getByText('Private itinerary title')).toHaveCount(0);
      await anonymous.goto(`${origin}${blog.publicPath}?view=recap`, { waitUntil:'domcontentloaded' });
      await expect(anonymous.getByTestId('public-blog-recap-view')).toContainText('The final public entry.');
      await expect(anonymous.getByText('Private booking reference')).toHaveCount(0);
      await anonymous.getByRole('button', {name:'Journal',exact:true}).click();
      const dayLink = anonymous.getByTestId(`public-blog-day-link-${laterDay}`);
      await expect(dayLink).toBeVisible();
      await expect(anonymous.getByTestId(`public-blog-day-link-${privateDay}`)).toHaveCount(0);
      await expect(anonymous.getByText('A private middle day.')).toHaveCount(0);
      await dayLink.focus();
      await anonymous.keyboard.press('Enter');
      await expect(anonymous.locator(`[id="public-blog-day-heading-${laterDay}"]`)).toBeFocused();
      await anonymous.getByTestId(`public-blog-previous-${laterDay}`).click();
      await expect(anonymous.locator(`[id="public-blog-day-heading-${day}"]`)).toBeFocused();
      await page.getByTestId('blog-make-private').click();
      await expect(page.getByTestId('blog-allow-public')).toBeVisible({timeout:15000});
      expect((await page.request.get(publicUrl)).status()).toBe(404);
      await anonymous.reload({ waitUntil: 'domcontentloaded' });
      await expect(anonymous.getByText("This trip's story hasn't been shared publicly yet.", { exact: true })).toBeVisible();
      await page.getByTestId('blog-allow-public').click();
      await expect(page.getByText('Public viewing is on', { exact: true })).toBeVisible();
      const profile = await (await page.request.get(`${API_BASE}/api/account/blog-defaults`, { headers })).json();
      expect(profile.publicByDefault).toBe(false);
    } finally { await anonymous.close(); }
  });
}
