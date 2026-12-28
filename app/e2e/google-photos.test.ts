import { expect, test } from '@playwright/test';
import { API_BASE, loginAsUser, openTab, registerUser } from './fixtures';

// A real 1×1 JPEG is enough: the composer shows it and the dev server accepts it.
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');

// Google itself is faked; the tab that returns from Google, the hand-over between tabs and the composer are real.
for (const way of ['menu', 'link']) test(`photos chosen in Google Photos (${way}) open in the add-photos dialog on the day they were taken`, async ({ page, context, request }) => {
  test.setTimeout(90_000);
  const user = await registerUser(request, { firstName: 'Google', lastName: `Photos_${Date.now()}` });
  const { token } = await (await request.post(`${API_BASE}/api/web-auth/login`, { data: { email: user.email, password: user.password } })).json();
  const day = (offset: number) => new Date(Date.now() + offset * 86400_000).toISOString().slice(0, 10);
  const created = await request.post(`${API_BASE}/api/trips/wizard`, { headers: { Authorization: `Bearer ${token}` }, data: { name: 'Google Photos trip', startDate: day(3), endDate: day(4), participants: [] } });
  expect(created.ok()).toBeTruthy();
  const trip = await created.json();
  const tripId = trip.trip?.id ?? trip.id;

  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Expose-Headers': 'X-Photo-Metadata' };
  await context.route('**/blog/capabilities', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, features: { ...body.features, google_photos_picker: true, trip_blog_photo_composer: true } } });
  });
  let returnTo = '', checks = 0;
  await context.route('**/api/photos/google/**', async (route) => {
    const path = new URL(route.request().url()).pathname.split('/').pop();
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (path === 'connect') { returnTo = route.request().postDataJSON().redirectUri; return route.fulfill({ headers: cors, json: { authUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=st' } }); }
    if (path === 'start') { expect(route.request().postDataJSON()).toEqual({ code: 'one', state: 'st' }); return route.fulfill({ status: 201, headers: cors, json: { session: 's', pickerUri: 'https://photos.google.com/picker/abc', pollSeconds: 1, maxPhotos: 30 } }); }
    if (path === 'check') { checks += 1; return route.fulfill({ headers: cors, json: checks < 2 ? { done: false, pollSeconds: 1 } : { done: true, skippedVideos: 0, photos: ['p'] } }); }
    if (path === 'photo') return route.fulfill({ headers: { ...cors, 'X-Photo-Metadata': encodeURIComponent(JSON.stringify({ name: 'beach.jpg', capturedAt: `${day(4)}T09:30:00` })) }, contentType: 'image/jpeg', body: JPEG });
    return route.fulfill({ status: 204, headers: cors });
  });
  await context.route('https://accounts.google.com/**', (route) => route.fulfill({ status: 302, headers: { Location: `${returnTo}#google_photos_code=one&google_photos_state=st` } }));
  await context.route('https://photos.google.com/**', (route) => route.fulfill({ contentType: 'text/html', body: 'Google Photos' }));

  await loginAsUser(page, user);
  // The link an assistant gives when it can't send the photo files itself.
  if (way === 'link') await page.goto(`/app/trips/${tripId}/photos`);
  else {
    await openTab(page, 'blog');
    await page.getByTestId('blog-camera-capture').click();
    await page.getByTestId('blog-photo-google').click();
  }
  const google = context.waitForEvent('page');
  await page.getByTestId('google-photos-connect').click();
  // Google's tab comes back to the app, hands its answer over and closes.
  await (await google).waitForEvent('close', { timeout: 30_000 }).catch(() => undefined);
  await expect(page.getByTestId('google-photos-open')).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/google-open.png` });
  const picker = context.waitForEvent('page');
  await page.getByTestId('google-photos-open').click();
  expect((await picker).url()).toBe('https://photos.google.com/picker/abc/autoclose');
  await expect(page.getByTestId('photo-composer-commit')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('google-photos-dialog')).toHaveCount(0);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/google-composer.png` });
  const upload = page.waitForRequest((sent) => sent.url().endsWith('/blog/media/upload-init'));
  await page.getByTestId('photo-composer-commit').click();
  expect((await upload).postDataJSON()).toMatchObject({ dayDate: day(4), capturedAt: `${day(4)}T09:30:00`, mimeType: 'image/jpeg' });
});
