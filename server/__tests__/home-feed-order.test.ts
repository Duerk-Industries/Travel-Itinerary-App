import type { DayEntry, FeedDay, FeedPosition } from '../src/blog/homeFeedTypes';

// Step 8.3 of docs/social-feed-and-stories-plan.md: every page joined together must equal a list of the
// visible days sorted on its own. The stored rows are a small in-memory model here, so thousands of
// orderings can be tried; home-feed.test.ts covers the same service on the real databases.
type Row = { id: string; tripId: string; localDate: string; entries: DayEntry[] };
type Source = 'traveler' | 'follower' | 'blog';
const model = {
  trips: new Map<string, Source>(), days: new Map<string, Row>(),
  blocked: new Set<string>(), closed: new Set<string>(),
  broken: '', followersDate: 1, perPage: 20, cap: 60, reserved: 0, checked: 0, listed: 0, tripsListed: 0,
};
const VIEWER = 'viewer';
const mockModel = model;
const newest = (entries: DayEntry[]) => entries.reduce<string | null>((best, entry) => (!best || entry.postedAt > best ? entry.postedAt : best), null);
const storedDate = (row: Row, scope: string) =>
  newest(row.entries.filter((entry) => (scope === 'public' ? entry.audience === 'public' : scope === 'followers' ? entry.audience !== 'travelers' : true)));
const feedDay = (row: Row, scope = 'feed'): FeedDay => ({ id: row.id, tripId: row.tripId, localDate: row.localDate, headline: null, coverAssetId: null, activityAt: storedDate(row, scope) ?? '' });
// Written out here, not taken from the service: newest first, then the higher id.
const bySpec = (a: { at: string; id: string }, b: { at: string; id: string }) => (a.at === b.at ? (a.id < b.id ? 1 : -1) : a.at < b.at ? 1 : -1);
const mockRepo = {
  listFeedTrips: async (ids: string[]) => {
    model.tripsListed += 1;
    return ids.map((tripId) => {
    const rows = [...model.days.values()].filter((row) => row.tripId === tripId);
    const latest = (scope: string) => rows.map((row) => storedDate(row, scope)).filter(Boolean).sort().pop() ?? null;
    return { tripId, name: tripId, blogTitle: null, startDate: '2020-01-01', endDate: '2099-01-01', lastActivityAt: latest('feed'), lastFollowersActivityAt: latest('followers'), lastPublicPostAt: latest('public') };
  });
  },
  listPublicTripsOf: async () => [...model.trips].filter(([, source]) => source === 'blog').map(([id]) => id),
  listFeedDays: async (ids: string[], scope: string, before: FeedPosition, limit: number) => {
    model.listed += 1;
    return [...model.days.values()].filter((row) => ids.includes(row.tripId)).map((row) => feedDay(row, scope))
      .filter((row) => row.activityAt && (row.activityAt < before.activityAt || (row.activityAt === before.activityAt && Boolean(before.id) && row.id < before.id!)))
      .sort((a, b) => bySpec({ at: a.activityAt, id: a.id }, { at: b.activityAt, id: b.id })).slice(0, limit);
  },
  daysById: async (ids: string[]) => ids.flatMap((id) => (model.days.has(id) ? [feedDay(model.days.get(id)!)] : [])),
  loadDayEntries: async (day: FeedDay) => {
    model.checked += 1;
    if (day.id === model.broken) throw new Error('unreadable day');
    return model.days.get(day.id)?.entries ?? [];
  },
  authorNames: async (ids: string[]) => new Map(ids.map((id) => [id, id])),
};
const mine = (source: Source) => [...mockModel.trips].filter(([, value]) => value === source).map(([id]) => id);
const mockMine = mine;

jest.mock('../src/blog/dayActivity', () => ({ homeFeedRepository: () => mockRepo }));
jest.mock('../src/db', () => ({
  ensureUserInTrip: async (tripId: string) => mockModel.trips.get(tripId) === 'traveler',
  ensureUserFollowsTrip: async (tripId: string) => mockModel.trips.get(tripId) === 'follower',
  listAudienceMemberships: async () => [],
  listTrips: async () => mockMine('traveler').map((id) => ({ id })),
  listFollowedTrips: async () => mockMine('follower').map((tripId) => ({ tripId })),
  listBlogFollowing: async () => [{ followedUserId: 'blogger' }],
  loadBlogVisibilityContext: async (tripId: string) => ({ tripId, members: [{ userId: 'blogger' }] }),
}));
jest.mock('../src/services/blogVisibilityService', () => ({ evaluateBlogVisibility: async (id: string) => ({ isPublic: !mockModel.closed.has(id) }) }));
jest.mock('../src/services/blogFollowService', () => ({ isBlogFollowingEnabled: async () => true, listPublicTravelers: async () => [] }));
jest.mock('../src/blog/repository', () => ({ blogRepository: () => ({ getPublicPath: async (id: string) => `/${id}` }) }));
jest.mock('../src/blog/engagementRepository', () => ({ blogEngagementRepository: () => ({}) }));
jest.mock('../src/services/blogStorageClient', () => ({ createBlogReadUrl: async () => null, blogRenditionKey: () => '' }));
jest.mock('../src/services/entitlementService', () => ({ isFeatureEnabled: async (key: string) => ['home_feed', 'trip_blog', 'user_blocking', 'content_reports'].includes(key) }));
jest.mock('../src/services/userBlockService', () => ({ getBlockedUserIds: async () => new Set(mockModel.blocked), blockUser: async () => undefined }));
jest.mock('../src/services/contentReportService', () => ({ reportContent: jest.fn(async () => undefined), isContentReportReason: () => true }));
jest.mock('../src/services/httpRateLimitService', () => ({ reserveHomeFeedRateLimit: async () => undefined }));
jest.mock('../src/authConfig', () => ({ getAuthSecret: () => 'test-secret' }));
jest.mock('../src/logger', () => ({ logInfo: jest.fn(), logError: jest.fn() }));
jest.mock('../src/apis/usageLimiter', () => ({
  reserveApiUsageOrThrow: async (req: { caller: string; units?: number }) => { if (req.caller === 'DATABASE_READ_UNIT') mockModel.reserved += req.units ?? 1; },
}));
jest.mock('../src/config/apiLimits', () => ({
  getApiCacheSetting: (_group: string, key: string) => ({ useFollowersActivity: mockModel.followersDate, daysPerPage: mockModel.perPage, maxDaysCheckedPerRequest: mockModel.cap } as Record<string, number>)[key],
}));

import { actOnContribution, clearHomeFeedCacheForTesting, countNewFollowedDays, getContributions, getHomeFeed } from '../src/services/homeFeedService';
import { reportContent } from '../src/services/contentReportService';
import { logInfo } from '../src/logger';

// Second-long steps, so equal times are easy to ask for, starting two days ago.
const START = Date.now() - 2 * 86_400_000;
const time = (step: number) => new Date(START + step * 1000).toISOString();
let serial = 0;
const id = () => `d${String((serial * 7919) % 100_000).padStart(5, '0')}-${String(serial++).padStart(30, '0')}`;
const entry = (step: number, audience = 'followers', author = 'friend'): DayEntry => ({
  itemId: id(), kind: 'text', audience, audienceListIds: [], authorUserId: author, uploaderUserId: null, sortKey: '', postedAt: time(step),
  body: 'Post', assetId: null, mediaKind: null, altText: null, fromItinerary: false,
});
const addDay = (tripId: string, ...entries: DayEntry[]): Row => {
  const row = { id: id(), tripId, localDate: '2026-01-01', entries };
  model.days.set(row.id, row);
  return row;
};
const canSee = (source: Source, item: DayEntry) => !model.blocked.has(item.authorUserId!) &&
  (source === 'traveler' || item.audience === 'public' || (source === 'follower' && item.audience === 'followers'));
const cardId = (row: Row) => (model.trips.get(row.tripId) === 'blog' ? `blog:/${row.tripId}/${row.localDate}` : `trip:${row.id}`);
const expected = (): string[] => [...model.days.values()]
  .filter((row) => !model.closed.has(row.tripId))
  .map((row) => ({ row, id: row.id, at: newest(row.entries.filter((item) => canSee(model.trips.get(row.tripId)!, item))) }))
  .filter((row): row is { row: Row; id: string; at: string } => Boolean(row.at)).sort(bySpec).map(({ row }) => cardId(row));
const page = async (cursor?: string | null) => {
  model.reserved = 0; model.checked = 0;
  const result = await getHomeFeed(VIEWER, { cursor, refresh: !cursor });
  expect(model.checked).toBeLessThanOrEqual(model.cap);
  expect(model.reserved).toBeGreaterThan(model.checked * 8);
  expect(result.days.length).toBeLessThanOrEqual(model.perPage);
  expect((result.nextCursor ?? '').length).toBeLessThan(4096);
  return result;
};
const rest = async (cursor?: string | null) => {
  const seen: string[] = [];
  for (let i = 0; i < 400; i += 1) {
    const result = await page(cursor);
    seen.push(...result.days.map((card) => card.id));
    cursor = result.nextCursor;
    if (!cursor) return seen;
  }
  throw new Error('The feed never ended');
};
const overflowed = () => (logInfo as jest.Mock).mock.calls.some(([text]) => String(text).includes('overflow'));

beforeEach(() => {
  Object.assign(model, { trips: new Map(), days: new Map(), blocked: new Set(), closed: new Set(), broken: '', followersDate: 1, perPage: 20, cap: 60 });
  clearHomeFeedCacheForTesting();
  jest.clearAllMocks();
});

describe.each([0, 1])('home feed order (followers date in use: %i)', (followersDate) => {
  it.each([1, 2, 20])('joins pages of %i into one ordered list, over many shuffled feeds', async (perPage) => {
    let seed = 41 + perPage;
    const random = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
    for (let round = 0; round < 25; round += 1) {
      Object.assign(model, { trips: new Map<string, Source>([['mine', 'traveler'], ['theirs', 'follower'], ['blog-a', 'blog']]), days: new Map(), blocked: new Set(['foe']), followersDate, perPage });
      for (let i = 0; i < 24; i += 1) {
        const tripId = ['mine', 'theirs', 'theirs'][random(3)];
        // Few distinct times, so days often tie, both on what is stored and on what can be seen.
        addDay(tripId, ...Array.from({ length: 1 + random(3) }, () => entry(random(12), ['travelers', 'followers', 'public', 'lists'][random(4)], random(4) ? 'friend' : 'foe')));
      }
      addDay('blog-a', entry(random(12), 'public', 'blogger'), entry(random(12), 'travelers', 'blogger'));
      expect(await rest()).toEqual(expected());
    }
    expect(overflowed()).toBe(false);
  });

  it('gets past more than one batch of hidden days, with an empty page that can be continued', async () => {
    Object.assign(model, { followersDate, cap: 30 });
    model.trips.set('theirs', 'follower');
    addDay('theirs', entry(1));
    for (let i = 0; i < 70; i += 1) addDay('theirs', entry(100 + i, 'lists'));
    const first = await page();
    expect(first.days).toEqual([]);
    expect(first.nextCursor).toBeTruthy();
    expect(await rest(first.nextCursor)).toEqual(expected());
  });
});

describe('home feed held days', () => {
  // Thirty days whose stored date is new only because of a post the viewer cannot see.
  const heldFeed = (held: number, open: number) => {
    model.trips.set('theirs', 'follower');
    const rows = Array.from({ length: held }, (_, i) => addDay('theirs', entry(i), entry(5000 + i, 'lists')));
    return { rows, shown: Array.from({ length: open }, (_, i) => addDay('theirs', entry(1000 + i))) };
  };

  it('keeps the cursor under 4 KB with 40 days held, and shows them all at the end', async () => {
    heldFeed(40, 45);
    model.cap = 60;
    const first = await page();
    const size = (first.nextCursor ?? '').length;
    expect(size).toBeGreaterThan(2500); // 40 days really are inside
    expect([...first.days.map((card) => card.id), ...(await rest(first.nextCursor))]).toEqual(expected());
    expect(overflowed()).toBe(false);
  });

  it('shows the newest held day, and says so in the log, when more than 40 would be held', async () => {
    heldFeed(75, 10);
    const all = await rest();
    expect(overflowed()).toBe(true);
    // Out of order at worst: nothing is lost and nothing comes twice.
    expect([...all].sort()).toEqual([...expected()].sort());
  });

  it('moves a held day that is posted to between pages, once', async () => {
    model.perPage = 2;
    const { rows } = heldFeed(3, 4);
    const first = await page();
    rows[0].entries.push(entry(1000, 'followers')); // now ties with the oldest open day
    expect([...first.days.map((card) => card.id), ...(await rest(first.nextCursor))]).toEqual(expected());
  });

  it('drops held and unread days after a block, or once a blog stops being public', async () => {
    model.perPage = 2;
    const { rows } = heldFeed(3, 3);
    rows[1].entries[0].authorUserId = 'foe';
    model.trips.set('blog-a', 'blog');
    const blog = addDay('blog-a', entry(2, 'public', 'blogger'));
    const first = await page();
    model.blocked.add('foe'); model.closed.add('blog-a');
    const later = await rest(first.nextCursor);
    expect([...first.days.map((card) => card.id), ...later]).toEqual(expected());
    for (const gone of [rows[1], blog]) expect(later).not.toContain(cardId(gone));
  });
});

describe('home feed limits', () => {
  it('leaves out one unreadable day and keeps the rest', async () => {
    model.trips.set('mine', 'traveler');
    const rows = [1, 2, 3].map((step) => addDay('mine', entry(step)));
    model.broken = rows[1].id;
    expect(await rest()).toEqual([rows[2], rows[0]].map(cardId));
  });

  it('counts up to 20 days for the daily summary, past hidden ones, without reading more than the cap', async () => {
    model.trips.set('theirs', 'follower');
    for (let i = 0; i < 25; i += 1) addDay('theirs', entry(200 + i, 'lists'));
    for (let i = 0; i < 6; i += 1) addDay('theirs', entry(100 + i));
    addDay('theirs', entry(1)); // before the period
    expect(await countNewFollowedDays(VIEWER, time(50), time(3000))).toBe(6);
    for (let i = 0; i < 30; i += 1) addDay('theirs', entry(150));
    model.checked = 0;
    expect(await countNewFollowedDays(VIEWER, time(50), time(3000))).toBe(20);
    expect(model.checked).toBeLessThanOrEqual(model.cap);
  });

  it('uses the stored first page until asked to refresh', async () => {
    model.trips.set('mine', 'traveler');
    addDay('mine', entry(1));
    model.listed = 0;
    await getHomeFeed(VIEWER);
    const once = model.listed;
    await getHomeFeed(VIEWER);
    expect(model.listed).toBe(once);
    await getHomeFeed(VIEWER, { refresh: true });
    expect(model.listed).toBe(once * 2);
  });

  it.each([0, 1])('shows the first visible post on a day at once, despite a stored first page (followers date %i)', async (followersDate) => {
    model.followersDate = followersDate;
    model.trips.set('theirs', 'follower');
    const old = addDay('theirs', entry(1));
    expect((await getHomeFeed(VIEWER)).days.map((card) => card.id)).toEqual([cardId(old)]);
    const fresh = addDay('theirs', entry(2));
    expect((await getHomeFeed(VIEWER)).days.map((card) => card.id)).toEqual([fresh, old].map(cardId));
  });

  it('refuses a contribution reference after an hour, resolves directly without scanning all trips, and forwards report detail', async () => {
    model.trips.set('mine', 'traveler');
    addDay('mine', entry(1));
    const ref = (await page()).days[0].contributionRef;
    model.tripsListed = 0;
    const loaded = await getContributions(VIEWER, ref);
    expect(loaded.people).toHaveLength(1);
    expect(model.tripsListed).toBe(0);
    await actOnContribution(VIEWER, loaded.people[0].posts[0].ref, 'report', 'spam', 'Extra context');
    expect(reportContent).toHaveBeenCalledWith(VIEWER, expect.objectContaining({ tripId: 'mine', reason: 'spam', detail: 'Extra context' }));
    const real = Date.now;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => real() + 3_600_000 + 1000);
    try { await expect(getContributions(VIEWER, ref)).rejects.toMatchObject({ status: 404 }); } finally { clock.mockRestore(); }
  });

  it('refuses a cursor after a day, and still reads one from the release before', async () => {
    model.trips.set('mine', 'traveler'); model.perPage = 1;
    const rows = [1, 2].map((step) => addDay('mine', entry(step)));
    const { nextCursor } = await page();
    const real = Date.now;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => real() + 86_400_000 + 1000);
    try { await expect(getHomeFeed(VIEWER, { cursor: nextCursor })).rejects.toMatchObject({ status: 400, code: 'INVALID_CURSOR' }); } finally { clock.mockRestore(); }
    const { createCipheriv, createHmac, randomBytes } = jest.requireActual('crypto') as typeof import('crypto');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', createHmac('sha256', 'test-secret').update(`home-feed:${VIEWER}`).digest(), iv);
    const body = Buffer.concat([cipher.update(JSON.stringify({ activityAt: time(2), id: rows[1].id })), cipher.final()]);
    const old = Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64url');
    expect((await getHomeFeed(VIEWER, { cursor: old })).days.map((card) => card.id)).toEqual([cardId(rows[0])]);
  });
});
