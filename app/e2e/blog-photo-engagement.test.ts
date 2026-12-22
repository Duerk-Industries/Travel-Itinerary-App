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
  await page.locator('[data-testid^="day-media-grid-tile-"]').first().click();
  await page.locator('[data-testid^="day-media-tile-"]').first().click();
};

test('travelers react to and comment on a photo, and blocking hides it both ways', async ({ browser, request }) => {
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
    data: { dayDate: day, mediaKind: 'photo', mimeType: 'image/jpeg', byteSize: 1024 } });
  expect(init.ok()).toBeTruthy();
  const assetId = (await init.json()).asset.id;
  expect((await request.post(`${API_BASE}/api/trips/${tripId}/blog/media/${assetId}/complete`, { headers: ownerHeaders,
    data: { physicalBytes: 1024 } })).ok()).toBeTruthy();

  const travelerContext = await browser.newContext();
  const ownerContext = await browser.newContext();
  try {
    // The traveler reacts and comments.
    const travelerPage = await travelerContext.newPage();
    await showStandInPhotos(travelerPage, /\/api\/trips\/[^/]+\/blog(\?|$)/, ['primaryUrl', 'thumbnailUrl']);
    await loginAsUser(travelerPage, traveler);
    await openFirstPhoto(travelerPage);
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
    await expect(travelerPage.getByText('Blog tools')).toBeVisible();
    await expect(travelerPage.locator('[data-testid^="day-media-grid-tile-"]')).toHaveCount(0);
    const media = await (await request.get(`${API_BASE}/api/trips/${tripId}/blog/media`, { headers: travelerHeaders })).json();
    expect(media.media.map((row: any) => row.id)).not.toContain(assetId);
  } finally {
    await travelerContext.close();
    await ownerContext.close();
  }
});
