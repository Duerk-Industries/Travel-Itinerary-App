import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { API_BASE, loginAsUser, openTab, registerUser, showStandInPhotos, type UserCredentials } from './fixtures';

// Step 2 of docs/social-feed-and-stories-plan.md: a traveler reacts to and comments on another
// traveler's photo, and after a block neither sees the other's photo or comment.
const tokenFor = async (request: APIRequestContext, user: UserCredentials): Promise<Record<string, string>> => {
  const login = await request.post(`${API_BASE}/api/web-auth/login`, { data: { email: user.email, password: user.password } });
  expect(login.ok()).toBeTruthy();
  return { Authorization: `Bearer ${(await login.json()).token}` };
};

const openFirstPhoto = async (page: Page) => {
  await openTab(page, 'blog');
  await page.getByRole('button', { name: 'First lookout photo', exact: true }).click();
};

test('travelers react to and comment on a photo, and blocking hides it both ways', async ({ browser, request }) => {
  test.setTimeout(90_000);
  const owner = await registerUser(request, { firstName: 'Photo', lastName: `Owner_${Date.now()}` });
  const traveler = await registerUser(request, { firstName: 'Photo', lastName: `Traveler_${Date.now()}` });
  const ownerHeaders = await tokenFor(request, owner);
  const travelerHeaders = await tokenFor(request, traveler);
  const day = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);

  const created = await request.post(`${API_BASE}/api/trips/wizard`, { headers: ownerHeaders,
    data: { name: `Photo engagement ${Date.now()}`, startDate: day, endDate: day, participants: [] } });
  expect(created.ok()).toBeTruthy();
  const createdBody = await created.json();
  const tripId = createdBody.trip?.id ?? createdBody.id;
  expect((await request.get(`${API_BASE}/api/trips/${tripId}/blog`, { headers: ownerHeaders })).ok()).toBeTruthy();

  // The traveler joins the trip.
  expect((await request.post(`${API_BASE}/api/trips/${tripId}/share/invites`, { headers: ownerHeaders,
    data: { invites: [{ email: traveler.email, role: 'member' }] } })).ok()).toBeTruthy();
  const pending = await (await request.get(`${API_BASE}/api/trips/share/invites/pending`, { headers: travelerHeaders })).json();
  const invite = pending.invites.find((row: any) => row.tripId === tripId);
  expect(invite).toBeTruthy();
  expect((await request.post(`${API_BASE}/api/trips/share/invites/${invite.id}/accept`, { headers: travelerHeaders })).ok()).toBeTruthy();

  // The owner adds a photo. Without cloud storage the dev server completes the upload directly.
  const init = await request.post(`${API_BASE}/api/trips/${tripId}/blog/media/upload-init`, {
    headers: { ...ownerHeaders, 'Idempotency-Key': `photo-${Date.now()}` },
    data: { dayDate: day, mediaKind: 'photo', mimeType: 'image/jpeg', byteSize: 1024, altText: 'First lookout photo' } });
  expect(init.ok()).toBeTruthy();
  const assetId = (await init.json()).asset.id;
  expect((await request.post(`${API_BASE}/api/trips/${tripId}/blog/media/${assetId}/complete`, { headers: ownerHeaders,
    data: { physicalBytes: 1024 } })).ok()).toBeTruthy();

  const captioned = await request.post(`${API_BASE}/api/trips/${tripId}/blog/media/upload-init`, {
    headers: { ...ownerHeaders, 'Idempotency-Key': `captioned-${Date.now()}` },
    data: { dayDate: day, mediaKind: 'photo', mimeType: 'image/jpeg', byteSize: 1024, caption: 'The path to the second lookout' },
  });
  expect(captioned.ok()).toBeTruthy();
  const secondId = (await captioned.json()).asset.id;
  expect((await request.post(`${API_BASE}/api/trips/${tripId}/blog/media/${secondId}/complete`, { headers: ownerHeaders,
    data: { physicalBytes: 1024 } })).ok()).toBeTruthy();

  const travelerContext = await browser.newContext();
  const ownerContext = await browser.newContext();
  try {
    // The traveler reacts and comments.
    const travelerPage = await travelerContext.newPage();
    await showStandInPhotos(travelerPage, /\/api\/trips\/[^/]+\/blog(\?|$)/, ['primaryUrl', 'thumbnailUrl']);
    await loginAsUser(travelerPage, traveler);
    await openTab(travelerPage, 'blog');
    const mosaic = travelerPage.getByTestId(`day-photo-mosaic-${day}`);
    await expect(mosaic.getByRole('button', { name: 'First lookout photo' })).toBeVisible();
    await expect(mosaic.getByText('The path to the second lookout', { exact: true })).toHaveCount(0);
    await travelerPage.getByTestId(`blog-mosaic-reactions-${day}-add`).click();
    await travelerPage.getByTestId(`blog-mosaic-reactions-${day}-pick-heart`).click();
    await expect(travelerPage.getByTestId(`blog-mosaic-reactions-${day}-chip-heart`)).toBeVisible();
    await openFirstPhoto(travelerPage);
    await expect(travelerPage.getByTestId('day-media-full-photo')).toBeVisible();
    await expect(travelerPage.getByTestId(`lightbox-reactions-${assetId}-chip-heart`)).toHaveCount(0);
    const next = travelerPage.getByTestId('day-media-next');
    const direction = await next.isEnabled() ? 'next' : 'previous';
    await travelerPage.getByTestId(`day-media-${direction}`).click();
    await expect(travelerPage.getByTestId(`lightbox-reactions-${secondId}-add`)).toBeVisible();
    await travelerPage.keyboard.press(direction === 'next' ? 'ArrowLeft' : 'ArrowRight');
    const swipe = (forward: boolean) => travelerPage.getByTestId('day-media-swipe-surface').evaluate((surface, moveForward) => {
      const touch = (x: number) => new Touch({ identifier: 1, target: surface, clientX: x, clientY: 70, pageX: x, pageY: 70 });
      const start = touch(moveForward ? 190 : 70);
      const end = touch(moveForward ? 70 : 190);
      surface.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [start], changedTouches: [start] }));
      surface.dispatchEvent(new TouchEvent('touchend', { bubbles: true, touches: [], changedTouches: [end] }));
    }, forward);
    await swipe(direction === 'next');
    await expect(travelerPage.getByTestId(`lightbox-reactions-${secondId}-add`)).toBeVisible();
    await swipe(direction !== 'next');
    await travelerPage.getByTestId(`lightbox-reactions-${assetId}-add`).click();
    await travelerPage.getByTestId(`lightbox-reactions-${assetId}-pick-heart`).click();
    await expect(travelerPage.getByTestId(`lightbox-reactions-${assetId}-chip-heart`)).toBeVisible();
    await travelerPage.getByTestId(`lightbox-comments-${assetId}-composer-input`).fill('What a view from up here');
    await travelerPage.getByTestId(`lightbox-comments-${assetId}-composer-submit`).click();
    await expect(travelerPage.getByText('What a view from up here', { exact: true })).toBeVisible();

    // The owner sees both.
    const ownerPage = await ownerContext.newPage();
    await showStandInPhotos(ownerPage, /\/api\/trips\/[^/]+\/blog(\?|$)/, ['primaryUrl', 'thumbnailUrl']);
    await loginAsUser(ownerPage, owner);
    await openFirstPhoto(ownerPage);
    await expect(ownerPage.getByTestId(`lightbox-reactions-${assetId}-chip-heart`)).toBeVisible();
    await expect(ownerPage.getByText('What a view from up here', { exact: true })).toBeVisible();
    // The owner's notification for the comment is covered by server/__tests__/blog-photo-engagement.test.ts:
    // the in-app inbox ships behind notifications_in_app, which is off by default.

    // The owner blocks the traveler from the comment's menu.
    const comment = ownerPage.locator(`[data-testid^="lightbox-comments-${assetId}-comment-"][data-testid$="-menu"]`).first();
    await comment.click();
    await ownerPage.locator(`[data-testid^="lightbox-comments-${assetId}-comment-"][data-testid$="-block-action"]`).first().click();
    await ownerPage.locator(`[data-testid^="lightbox-comments-${assetId}-comment-"][data-testid$="-block-confirm-action"]`).first().click();
    await expect(ownerPage.getByText('What a view from up here', { exact: true })).toHaveCount(0);

    // The traveler no longer sees the owner's photo at all.
    await travelerPage.reload();
    await openTab(travelerPage, 'blog');
    await expect(travelerPage.getByTestId('blog-masthead-layout')).toBeVisible();
    await expect(travelerPage.locator('[data-testid^="day-media-grid-tile-"]')).toHaveCount(0);
    const media = await (await request.get(`${API_BASE}/api/trips/${tripId}/blog/media`, { headers: travelerHeaders })).json();
    expect(media.media.map((row: any) => row.id)).not.toContain(assetId);
  } finally {
    await travelerContext.close();
    await ownerContext.close();
  }
});

test('two mosaics on one day keep their own captions and reactions, also on the public blog', async ({ page, request, browser }) => {
  test.setTimeout(120_000);
  const owner = await registerUser(request, { firstName: 'Mosaic', lastName: `Owner_${Date.now()}` });
  const headers = await tokenFor(request, owner);
  const day = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
  const created = await (await request.post(`${API_BASE}/api/trips/wizard`, { headers, data: { name: `Mosaics ${Date.now()}`, startDate: day, endDate: day, participants: [] } })).json();
  const base = `${API_BASE}/api/trips/${created.trip?.id ?? created.id}/blog`;
  expect((await request.get(base, { headers })).ok()).toBeTruthy();

  await showStandInPhotos(page, /\/api\/trips\/[^/]+\/blog(\?|$)/, ['primaryUrl', 'thumbnailUrl']);
  await loginAsUser(page, owner);
  await openTab(page, 'blog');
  await page.getByTestId('blog-actions-menu').click();
  await page.getByTestId('blog-edit-toggle').click();
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const files = (count: number) => Array.from({ length: count }, (_, index) => ({ name: `photo-${index}.png`, mimeType: 'image/png', buffer: image }));
  const addMosaic = async (caption: string, count: number) => {
    const chooser = page.waitForEvent('filechooser');
    await page.getByText('+ Photo/Video', { exact: true }).click();
    await (await chooser).setFiles(files(count));
    // These photos carry no capture date, so each one waits for the traveler to choose its day.
    for (let index = 0; index < count; index += 1) await page.getByTestId(`photo-composer-file-f${index}-day-${day}`).click();
    await page.getByTestId(`photo-composer-day-${day}-mosaic`).click();
    await page.getByTestId(`photo-composer-day-${day}-mosaic-caption`).fill(caption);
    await page.getByTestId('photo-composer-audience-public').click();
    page.once('dialog', (dialog) => { void dialog.accept(); });
    await page.getByTestId('photo-composer-commit').click();
    // The caption box still holds the text while uploading, so wait for the composer to close.
    await expect(page.getByTestId('photo-composer-commit')).toHaveCount(0);
    await expect(page.getByText(caption, { exact: true })).toBeVisible();
  };
  await addMosaic('Morning at the harbour', 5);
  await addMosaic('Dinner with friends', 2);

  const read = async () => (await (await request.get(base, { headers })).json()).days[0].items.filter((item: any) => item.kindKey === 'core.gallery');
  const [morning, dinner] = await read();
  if (process.env.MOSAIC_SCREENSHOTS) await page.screenshot({ path: `${process.env.MOSAIC_SCREENSHOTS}/edit.png` });
  expect([morning.assets.length, dinner.assets.length]).toEqual([5, 2]);

  // Editing one caption leaves the other alone.
  await page.getByTestId(`blog-mosaic-caption-${dinner.id}-edit`).click();
  await page.getByTestId(`blog-mosaic-caption-${dinner.id}-input`).fill('Dinner in the old town');
  await page.getByTestId(`blog-mosaic-caption-${dinner.id}-save`).click();
  await expect(page.getByTestId(`blog-mosaic-caption-${dinner.id}`)).toHaveText('Dinner in the old town');

  await page.getByTestId('blog-actions-menu').click();
  await page.getByTestId('blog-edit-toggle').click();
  await page.getByTestId(`blog-mosaic-reactions-${morning.id}-add`).click();
  await page.getByTestId(`blog-mosaic-reactions-${morning.id}-pick-heart`).click();
  await expect(page.getByTestId(`blog-mosaic-reactions-${morning.id}-chip-heart`)).toBeVisible();
  await expect(page.getByTestId(`blog-mosaic-reactions-${dinner.id}-chip-heart`)).toHaveCount(0);

  // The public page shows both, and a signed-out reader can react to one of them.
  expect((await request.patch(`${base}/publication/privacy`, { headers, data: { optIn: true } })).ok()).toBeTruthy();
  expect((await request.post(`${base}/publication/request`, { headers })).ok()).toBeTruthy();
  const { publicPath } = await (await request.get(base, { headers })).json();
  const readerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const reader = await readerContext.newPage();
    await showStandInPhotos(reader, /\/public\/blog\/[^/]+\/[^/?]+(\?|$)/, ['primaryUrl', 'thumbnailUrl']);
    await reader.goto(publicPath, { waitUntil: 'domcontentloaded' });
    await expect(reader.getByTestId(`day-photo-mosaic-${morning.id}`)).toBeVisible();
    await expect(reader.getByText('Dinner in the old town', { exact: true })).toBeVisible();
    const like = reader.getByLabel('React with heart on the mosaic “Dinner in the old town”');
    await like.click();
    await expect(reader.getByLabel('Remove heart on the mosaic “Dinner in the old town”')).toBeVisible();
    if (process.env.MOSAIC_SCREENSHOTS) {
      await reader.getByTestId(`day-photo-mosaic-${morning.id}`).scrollIntoViewIfNeeded();
      await reader.screenshot({ path: `${process.env.MOSAIC_SCREENSHOTS}/public.png` });
      await page.getByTestId(`blog-mosaic-${morning.id}`).scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${process.env.MOSAIC_SCREENSHOTS}/read.png` });
    }
    expect((await read()).map((mosaic: any) => mosaic.engagement.reactionTotal)).toEqual([1, 1]);

    // With more photos than one batch, the Photos view adds the rest while scrolling.
    for (let index = 0; index < 33; index += 1) {
      const init = await request.post(`${base}/media/upload-init`, { headers: { ...headers, 'Idempotency-Key': `more-${index}-${Date.now()}` },
        data: { dayDate: day, mediaKind: 'photo', mimeType: 'image/jpeg', byteSize: 512, audience: 'public' } });
      expect(init.ok()).toBeTruthy();
      expect((await request.post(`${base}/media/${(await init.json()).asset.id}/complete`, { headers, data: { physicalBytes: 512 } })).ok()).toBeTruthy();
    }
    await reader.reload({ waitUntil: 'domcontentloaded' });
    await reader.getByText('Photos', { exact: true }).click();
    const images = reader.getByTestId('public-blog-photos-view').locator('img');
    await expect(images).toHaveCount(24);
    await reader.getByTestId('public-blog-scroll').evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await expect(images).toHaveCount(40);
    await expect(reader.getByText('React to photo mosaic')).toHaveCount(0);
    if (process.env.MOSAIC_SCREENSHOTS) {
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.reload();
      await openTab(page, 'blog');
      await expect(page.getByTestId('blog-masthead-actions')).toBeVisible();
      await page.waitForTimeout(1500);
      await page.screenshot({ path: `${process.env.MOSAIC_SCREENSHOTS}/header.png` });
    }
  } finally { await readerContext.close(); }
});

test('moves two selected blog photos to another day through the editor', async ({ page, request }) => {
  const owner = await registerUser(request, { firstName: 'Batch', lastName: `Owner_${Date.now()}` });
  const headers = await tokenFor(request, owner);
  const day = new Date(Date.now() - 3 * 86400_000).toISOString().slice(0, 10);
  const nextDay = new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10);
  const created = await request.post(`${API_BASE}/api/trips/wizard`, {
    headers, data: { name: `Photo batch ${Date.now()}`, startDate: day, endDate: nextDay, participants: [] },
  });
  expect(created.ok()).toBeTruthy();
  const payload = await created.json(), tripId = payload.trip?.id ?? payload.id;
  const base = `${API_BASE}/api/trips/${tripId}/blog`;
  expect((await request.get(base, { headers })).ok()).toBeTruthy();
  const ids: string[] = [];
  for (const caption of ['First scenic photo', 'Second scenic photo']) {
    const init = await request.post(`${base}/media/upload-init`, {
      headers: { ...headers, 'Idempotency-Key': `${caption}-${Date.now()}` },
      data: { dayDate: day, mediaKind: 'photo', mimeType: 'image/jpeg', byteSize: 512, caption, audience: 'travelers' },
    });
    expect(init.ok()).toBeTruthy();
    const { asset } = await init.json();
    ids.push(asset.id);
    expect((await request.post(`${base}/media/${asset.id}/complete`, { headers, data: { physicalBytes: 512 } })).ok()).toBeTruthy();
  }
  await showStandInPhotos(page, /\/api\/trips\/[^/]+\/blog(\?|$)/, ['primaryUrl', 'thumbnailUrl']);
  await loginAsUser(page, owner);
  await openTab(page, 'blog');
  await page.getByTestId('blog-actions-menu').click();
  await page.getByTestId('blog-edit-toggle').click();
  await page.getByTestId(`blog-select-photos-${day}`).click();
  for (const id of ids) await page.getByTestId(`blog-photo-select-${id}`).click();
  await expect(page.getByText('2 selected', { exact: true })).toBeVisible();
  await page.getByTestId('blog-photos-move').click();
  await page.getByTestId('blog-photos-destination-day').fill(nextDay);
  await page.getByTestId('blog-photos-confirm-move').click();
  await expect(page.getByTestId(`blog-photo-selection-${day}`)).toHaveCount(0);
  await expect(page.getByTestId(`blog-select-photos-${nextDay}`)).toBeVisible();
  const blog = await (await request.get(base, { headers })).json();
  const destination = blog.days.find((entry: { localDate: string }) => entry.localDate === nextDay);
  expect(destination.items.map((photo: { assetId: string }) => photo.assetId).sort()).toEqual(ids.sort());
});
