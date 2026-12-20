// Fills a reviewer account with a realistic sample trip, for the Claude, ChatGPT and Gemini directory reviews.
//
// Create the account first, the normal way (register, confirm the email, set the date of birth). WanderBunnies passwords
// need no second factor, so a reviewer can then sign in at once. This script only uses the public API as that account: it
// needs no database access, and it does nothing when the sample trip already exists and has not ended.
//
//   $env:REVIEWER_EMAIL='...'; $env:REVIEWER_PASSWORD='...'
//   npm run reviewer:seed -- https://wander-bunnies.com

export const REVIEW_GROUP = 'Directory review';
export const REVIEW_TRIP = 'Lisbon long weekend (sample)';

const addDays = (from: Date, days: number): string => new Date(from.getTime() + days * 86_400_000).toISOString().slice(0, 10);

export const seedReviewerTrip = async (origin: string, email: string, password: string, now = new Date()): Promise<{ tripId: string; created: boolean }> => {
  const call = async (path: string, init: { token?: string; body?: unknown } = {}): Promise<any> => {
    const response = await fetch(`${origin}${path}`, {
      method: init.body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}) },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(`${path} answered ${response.status}: ${data?.error ?? 'no details'}`);
    return data;
  };

  const { token } = await call('/api/web-auth/login', { body: { email, password } });
  const trips = (await call('/api/trips', { token })) as Array<{ id: string; name: string; endDate?: string | null }>;
  const existing = trips.find((trip) => trip.name === REVIEW_TRIP && String(trip.endDate ?? '').slice(0, 10) >= addDays(now, 0));
  if (existing) return { tripId: existing.id, created: false };

  const groups = (await call('/api/groups', { token })) as Array<{ id: string; name: string }>;
  const group = groups.find((item) => item.name === REVIEW_GROUP) ?? (await call('/api/groups', { token, body: { name: REVIEW_GROUP } }));
  const day = (offset: number) => addDays(now, 60 + offset);
  const trip = await call('/api/trips', { token, body: { groupId: group.id, name: REVIEW_TRIP, destination: 'Lisbon, Portugal', startDate: day(0), endDate: day(3) } });
  const tripId = trip.id as string;

  await call('/api/lodgings', { token, body: { tripId, name: 'Sample Hotel Alfama', status: 'Booked', checkInDate: day(0), checkOutDate: day(3), address: 'Alfama, Lisbon, Portugal', totalCost: 540, costPerNight: 180, currency: 'EUR', rooms: 1, paidBy: [], travelerIds: [] } });
  for (const activity of [
    { name: 'Walk through Alfama', date: day(0), startTime: '16:00', status: 'Proposed' },
    { name: 'Belém Tower', date: day(1), startTime: '10:00', status: 'Needs Booking' },
    { name: 'Day trip to Sintra', date: day(2), startTime: '09:00', status: 'Proposed' },
  ]) await call('/api/activities', { token, body: { tripId, ...activity } });
  return { tripId, created: true };
};

const main = async (): Promise<void> => {
  const origin = (process.argv[2] ?? '').replace(/\/+$/, '');
  const { REVIEWER_EMAIL: email, REVIEWER_PASSWORD: password } = process.env;
  const url = URL.canParse(origin) ? new URL(origin) : null;
  if (!url || (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname))) throw new Error('Give the site address, e.g. https://wander-bunnies.com');
  if (!email || !password) throw new Error('Set REVIEWER_EMAIL and REVIEWER_PASSWORD.');
  const result = await seedReviewerTrip(origin, email, password);
  console.log(result.created ? `Created "${REVIEW_TRIP}" (${result.tripId}).` : `"${REVIEW_TRIP}" already exists (${result.tripId}).`);
};

if (/seed-reviewer-trip\.ts$/.test(process.argv[1] ?? '')) {
  main().catch((error) => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
}
