import { expect, test, type Locator, type Page } from '@playwright/test';
import { API_BASE, loginAsUser, openTab, registerUser } from './fixtures';

const later = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const LENGTH = 24;
const TODAY = 12; // The trip's day that the browser believes is today.

/** Drags with the mouse and stops halfway, so what is shown during the drag can be checked. */
const pickUp = async (page: Page, handle: Locator) => {
  await handle.scrollIntoViewIfNeeded();
  await handle.hover();
  await page.mouse.down();
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2 + 12, box.y + box.height / 2 + 4, { steps: 4 });
};
const dropOn = async (page: Page, target: Locator) => {
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
  await page.mouse.move(box.x + box.width / 2 + 1, box.y + box.height / 2 + 1);
  await page.mouse.up();
};

for (const width of [390, 1280]) {
  test(`opens on today, and drags activities between days at ${width}px`, async ({ page, request }, testInfo) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height: 844 });
    const user = await registerUser(request, { firstName: 'Drag', lastName: `Day_${width}_${Date.now()}` });
    const login = await (await request.post(`${API_BASE}/api/web-auth/login`, { data: { email: user.email, password: user.password } })).json();
    const headers = { Authorization: `Bearer ${login.token}` };
    const day = (number: number) => later(4 + number); // day(1) is the first day of the trip
    const created = await (await request.post(`${API_BASE}/api/trips/wizard`, { headers, data: { name: `Drag ${width} ${Date.now()}`, startDate: day(1), endDate: day(LENGTH), participants: [] } })).json();
    const tripId = created.trip?.id ?? created.id;
    const add = async (name: string, date: string) => {
      const res = await request.post(`${API_BASE}/api/activities`, { headers, data: { tripId, date, name, startLocation: 'Pier', startTime: '10:00', duration: '1h', cost: '0', status: 'Proposed' } });
      expect(res.ok(), await res.text()).toBeTruthy();
      return (await res.json()).id as string;
    };
    const museum = await add('Museum', day(TODAY));
    const boat = await add('Boat trip', day(3));
    const dateOf = async (id: string) => ((await (await request.get(`${API_BASE}/api/activities?tripId=${tripId}`, { headers })).json()) as any[]).find((item) => item.id === id).date;

    await loginAsUser(page, user);
    // Sign-ins last hours, so this one is stretched past the day the browser is moved to.
    await page.evaluate(() => {
      const session = JSON.parse(localStorage.getItem('stp.session')!);
      localStorage.setItem('stp.session', JSON.stringify({ ...session, expiresAt: Date.now() + 90 * 86_400_000 }));
    });
    await page.clock.setSystemTime(new Date(`${day(TODAY)}T12:00:00`));
    await page.reload();
    await page.getByTestId('home-nav-overview').click();
    await expect(page.getByTestId('day-details-back')).toBeVisible();
    const todayPill = page.getByTestId(`overview-day-pill-${TODAY}`);
    await expect(todayPill).toHaveAttribute('aria-selected', 'true');
    await expect.poll(async () => {
      const bar = (await page.getByTestId('overview-day-bar-scroll').boundingBox())!;
      const pill = (await todayPill.boundingBox())!;
      return Math.abs(pill.x + pill.width / 2 - (bar.x + bar.width / 2));
    }).toBeLessThan(8); // The gap after each button counts towards its width.
    await page.screenshot({ path: testInfo.outputPath('today.png') });

    await pickUp(page, page.getByTestId(`day-order-drag-${museum}`));
    await expect(page.getByTestId('day-drop-bar')).toBeVisible();
    await expect(page.getByTestId(`day-drop-${TODAY}`)).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('dragging.png') });
    await dropOn(page, page.getByTestId(`day-drop-${TODAY + 2}`));
    await expect(page.getByTestId('day-move-notice')).toContainText('Moved Museum to');
    await expect(page.getByTestId('day-drop-bar')).toHaveCount(0);
    await expect(page.getByTestId(`day-details-activity-${museum}`)).toHaveCount(0);
    expect(await dateOf(museum)).toBe(day(TODAY + 2));
    await page.getByTestId('day-move-undo').click();
    await expect(page.getByTestId(`day-details-activity-${museum}`)).toBeVisible();
    expect(await dateOf(museum)).toBe(day(TODAY));

    // The day bar itself takes an activity too, while it is on screen.
    const barPill = page.getByTestId(`overview-day-pill-${TODAY + 1}`);
    await page.setViewportSize({ width, height: 2400 });
    await pickUp(page, page.getByTestId(`day-order-drag-${museum}`));
    await expect(page.getByTestId('day-drop-bar')).toBeVisible();
    const covered = await page.getByTestId('day-drop-bar').boundingBox();
    const pillBox = (await barPill.boundingBox())!;
    if (pillBox.y > covered!.y + covered!.height || pillBox.y + pillBox.height < covered!.y) {
      await dropOn(page, barPill);
    } else {
      await dropOn(page, page.getByTestId(`day-drop-${TODAY + 1}`));
    }
    await expect.poll(() => dateOf(museum)).toBe(day(TODAY + 1));
    await page.setViewportSize({ width, height: 844 });

    if (width < 700) return; // Phones list activities as cards; the table is for wider screens.
    await openTab(page, 'tours');
    await pickUp(page, page.getByTestId(`activity-drag-${museum}`));
    await dropOn(page, page.getByTestId(`activity-row-${boat}`));
    await expect(page.getByTestId('activity-move-notice')).toContainText('Moved Museum to');
    await page.screenshot({ path: testInfo.outputPath('table.png') });
    await expect.poll(() => dateOf(museum)).toBe(day(3));
    await expect(page.getByTestId('activity-details-modal')).toHaveCount(0);
    await page.getByTestId('activity-move-undo').click();
    await expect.poll(() => dateOf(museum)).toBe(day(TODAY + 1));
  });
}

test('an itinerary opened while Home is still loading shows its activities', async ({ page, request }) => {
  const user = await registerUser(request, { firstName: 'Quick', lastName: `Tap_${Date.now()}` });
  const login = await (await request.post(`${API_BASE}/api/web-auth/login`, { data: { email: user.email, password: user.password } })).json();
  const headers = { Authorization: `Bearer ${login.token}` };
  const created = await (await request.post(`${API_BASE}/api/trips/wizard`, { headers, data: { name: `Quick ${Date.now()}`, startDate: later(5), endDate: later(6), participants: [] } })).json();
  const activity = await (await request.post(`${API_BASE}/api/activities`, { headers, data: { tripId: created.trip?.id ?? created.id, date: later(5), name: 'Harbour walk', startLocation: 'Pier', startTime: '10:00', duration: '1h', cost: '0', status: 'Proposed' } })).json();
  await loginAsUser(page, user);
  // Home's refresh waits on this reply for as long as the test needs.
  let release = () => undefined as void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/trips/followed', async (route) => { await held; await route.continue(); });
  const waiting = page.waitForRequest('**/api/trips/followed');
  await page.reload();
  await waiting;
  await page.getByTestId('home-nav-overview').click();
  await page.getByTestId('overview-day-pill-1').click();
  release();
  await expect(page.getByTestId(`day-details-activity-${activity.id}`)).toBeVisible();
});
