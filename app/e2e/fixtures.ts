/**
 * Shared E2E test helpers for the Travel Itinerary App.
 *
 * All helpers are thin wrappers around Playwright's Page/Browser APIs and
 * direct HTTP calls to the backend. They are deliberately free of app-specific
 * business logic so they remain stable as the UI evolves.
 */
import { chooseDestination, goHome, openTripWizard, advanceWizardStep } from './ui';
import { type APIRequestContext, type Browser, type BrowserContext, type Page, expect } from '@playwright/test';
export { goHome, openTab, openTripWizard, addTripItem } from './ui';

export const API_BASE = process.env.API_BASE_URL ?? 'http://127.0.0.1:4000';
export const TEST_USER_PASSWORD = 'password123';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type UserCredentials = {
  username: string;
  email: string;
  password: string;
  firstName: string;
  lastName: string;
};

type StoredSession = {
  token: string;
  name: string;
  email?: string;
  role?: 'user' | 'admin';
  page?: string;
  pageHistory?: string[];
  tripId?: string | null;
  expiresAt: number;
};

// ---------------------------------------------------------------------------
// User helpers
// ---------------------------------------------------------------------------

/**
 * Registers a new unique test user via the API and returns their credentials.
 * Does NOT log in via the UI — use loginAsUser() for that step.
 */
export async function registerUser(
  request: APIRequestContext,
  overrides: Partial<UserCredentials> = {},
): Promise<UserCredentials> {
  const id = Date.now() + Math.floor(Math.random() * 10_000);
  const credentials: UserCredentials = {
    username: `testuser_${id}`,
    email: `testuser_${id}@example.com`,
    password: TEST_USER_PASSWORD,
    firstName: 'Test',
    lastName: `User_${id}`,
    ...overrides,
  };

  const res = await request.post(`${API_BASE}/api/web-auth/register`, {
    data: {
      email: credentials.email,
      password: credentials.password,
      passwordConfirm: credentials.password,
      dateOfBirth: '1990-01-01',
      firstName: credentials.firstName,
      lastName: credentials.lastName,
    },
  });

  if (!res.ok()) {
    const body = await res.text();
    throw new Error(
      `registerUser failed (${res.status()}): ${body}`,
    );
  }
  const registrationData = (await res.json().catch(() => ({}))) as { verificationToken?: string };
  const verificationToken = registrationData.verificationToken;
  if (!verificationToken) {
    throw new Error(`registerUser missing verification token for ${credentials.email}`);
  }
  const confirmRes = await request.get(`${API_BASE}/api/web-auth/confirm`, {
    params: { token: verificationToken },
  });
  if (!confirmRes.ok()) {
    const body = await confirmRes.text();
    throw new Error(`registerUser confirmation failed (${confirmRes.status()}): ${body}`);
  }

  return credentials;
}

/**
 * Logs an already-registered user in via the UI and waits for the home screen.
 */
export async function loginAsUser(page: Page, credentials: UserCredentials): Promise<void> {
  // Destination photos are an external-provider boundary, not part of these
  // application journeys. Exercise the app's ordinary no-photo fallback.
  await page.route('**/api/itinerary/images**', route => route.fulfill({
    json: new URL(route.request().url()).pathname.endsWith('/batch')
      ? { images: [] }
      : { url: null, provider: 'placeholder', cached: false, fallbackUsed: true },
  }));
  const authRes = await page.request.post(`${API_BASE}/api/web-auth/login`, {
    data: { email: credentials.email, password: credentials.password },
  });
  if (!authRes.ok()) {
    const body = await authRes.text();
    throw new Error(`loginAsUser failed (${authRes.status()}): ${body}`);
  }
  const data = await authRes.json();
  const session: StoredSession = {
    token: String(data.token),
    name: `${credentials.firstName} ${credentials.lastName}`.trim() || credentials.email,
    email: credentials.email,
    role: data.user?.role === 'admin' ? 'admin' : 'user',
    page: 'home',
    pageHistory: [],
    tripId: null,
    expiresAt: Date.now() + 12 * 60 * 60 * 1000,
  };
  // Seed once per tab, rather than restoring credentials on every navigation.
  // Logout and reload tests must exercise the app's real session persistence.
  const bootstrapKey = `e2e.session.seeded.${Date.now()}.${Math.random()}`;
  await page.addInitScript(({ payload, bootstrapKey }) => {
    if (window.sessionStorage.getItem(bootstrapKey)) return;
    window.sessionStorage.setItem(bootstrapKey, '1');
    window.localStorage.setItem('stp.session', JSON.stringify(payload));
    window.localStorage.setItem('stp.session.token', payload.token);
  }, { payload: session, bootstrapKey });
  await page.goto('/', { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await expect(page.getByTestId('home-nav-overview')).toBeVisible({ timeout: 15_000 });
}

/**
 * Registers a new user AND logs them in. Returns their credentials for later
 * use (e.g. inviting them to a trip from another user's session).
 */
export async function loginAsNewUser(page: Page): Promise<UserCredentials> {
  const credentials = await registerUser(page.request);
  await loginAsUser(page, credentials);
  return credentials;
}

/**
 * Creates an isolated browser context (separate cookie jar / localStorage)
 * for a second user, registers them, and logs them in.
 * Both contexts share the same server, so data is visible across users.
 */
export async function createSecondUserContext(
  browser: Browser,
  overrides: Partial<UserCredentials> = {},
): Promise<{ context: BrowserContext; page: Page; credentials: UserCredentials }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  const credentials = await registerUser(page.request, overrides);
  return { context, page, credentials };
}

// ---------------------------------------------------------------------------
// Trip helpers
// ---------------------------------------------------------------------------

/**
 * Drives the full Create Trip Wizard and returns the trip name.
 * Assumes the user is already logged in.
 */
export async function createTripViaWizard(
  page: Page,
  options: { tripName?: string; participantEmail?: string } = {},
): Promise<string> {
  const tripName = options.tripName ?? `E2E Trip ${Date.now()}`;

  await openTripWizard(page);
  await expect(page.getByText('Create Trip Wizard')).toBeVisible();

  // Step 1: Trip Details
  await page.getByPlaceholder('Trip Name').fill(tripName);
  await chooseDestination(page);

  await advanceWizardStep(page);

  // Step 2: Dates — web renders native <input type="date"> fields, not a
  // calendar grid of clickable day numbers.
  await expect(page.getByText('Dates', { exact: true })).toBeVisible();
  await page.getByText("I know which dates I'm going").click();
  const toIsoDate = (d: Date) => d.toISOString().slice(0, 10);
  const startDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  const endDate = new Date(startDate.getTime() + 2 * 24 * 60 * 60 * 1000);
  await expect(page.getByTitle('Start date')).toBeVisible();
  await page.getByTitle('Start date').fill(toIsoDate(startDate));
  await page.getByTitle('End date').fill(toIsoDate(endDate));

  await advanceWizardStep(page);

  // Step 3: Participants
  await expect(page.getByText('Participants', { exact: true })).toBeVisible();
  if (options.participantEmail) {
    await page.getByPlaceholder('First name').fill('Invited');
    await page.getByPlaceholder('Last name').fill('Friend');
    await page.getByPlaceholder('Email (optional)').fill(options.participantEmail);

    await page.getByText('Add Participant').click();
    await expect(page.getByText(`Invited Friend (${options.participantEmail})`)).toBeVisible();
  }

  await advanceWizardStep(page);

  // Steps 4–9 (Itinerary, Flight Details, Lodging Details, Activities,
  // Car Rentals, Ground Transfers): click through without asserting exact order/labels, since
  // that sequence has changed before and is not what this helper is testing.
  // The Itinerary step gates "Next" behind an explicit Yes/No AI-generation
  // choice — pick "No" to skip it and keep this helper fast and API-key-free.
  const reviewHeading = page.getByText('Review & Confirm', { exact: true });
  for (let i = 0; i < 9 && !(await reviewHeading.isVisible().catch(() => false)); i += 1) {

    const skipAiItinerary = page.getByText('No', { exact: true });
    if (await skipAiItinerary.isVisible().catch(() => false)) {
      await skipAiItinerary.click();
    }
    await advanceWizardStep(page);
  }

  // Step 10: Review & Confirm
  await expect(reviewHeading).toBeVisible();
  await expect(page.getByText(tripName)).toBeVisible();

  await page.getByText('Create Trip', { exact: true }).click();
  // Creation lands on the new itinerary; return via the current desktop or phone navigation.
  await expect(page.getByText(tripName)).toBeVisible({ timeout: 10_000 });
  await goHome(page);
  await expect(page.getByTestId('home-nav-overview')).toBeVisible({ timeout: 10_000 });

  return tripName;
}

// ---------------------------------------------------------------------------
// Performance helper
// ---------------------------------------------------------------------------

/**
 * Measures the elapsed wall-clock time of an async action.
 * Returns elapsed milliseconds.
 */
export async function measureMs(fn: () => Promise<void>): Promise<number> {
  const t0 = Date.now();
  await fn();
  return Date.now() - t0;
}

// ---------------------------------------------------------------------------
// Back-compat re-export for the original create-trip.test.ts
// ---------------------------------------------------------------------------
export { TEST_USER_PASSWORD as TEST_USER_PASSWORD_COMPAT };

/** The e2e server has no photo storage, so its photos have no address. This gives them a picture to show. */
export const showStandInPhotos = (page: Page, url: string | RegExp, fields: string[]) => page.route(url, async (route) => {
  if (route.request().method() !== 'GET') return route.fallback();
  const response = await route.fetch();
  const picture = `"data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600"><rect width="900" height="600" fill="#2a7f9e"/><circle cx="680" cy="170" r="70" fill="#ffd166"/></svg>')}"`;
  return route.fulfill({ response, body: fields.reduce((body, field) => body.replaceAll(`"${field}":null`, `"${field}":${picture}`), await response.text()) });
});
