import request from 'supertest';
import { randomUUID } from 'crypto';
import { app } from '../src/app';
import { initDb, migrateBlogSummaries, setFeatureFlag } from '../src/db';
import { clearFeatureFlagCacheForTesting } from '../src/services/entitlementService';
import { futureDateString, futureDateStringPlusDays, registerAndLoginWebUser, waitFor } from './helpers';
import {
  addTripMember, firestore, followTripAs, insertPublicAlias, insertPublicEpoch, isFirebase, publishUploadedAsset, setStoredVisibility,
} from './providerRows';

jest.mock('../src/services/blogStorageClient', () => ({
  createBlogReadUrl: jest.fn(async (objectKey: string) => `https://signed.test/${objectKey}`),
  createBlogUploadUrl: jest.fn(async () => null),
  blogRenditionKey: (uploaderUserId: string, assetId: string, rendition: string) => `trip-blog/${uploaderUserId}/${assetId}/${rendition}`,
}));

// Phases 2 to 4 of the blog simplification plan. Built through the API, so it runs on pg-mem and on Firestore.
type Person = { token: string; userId: string };
const DAY1 = futureDateString();
const DAY2 = futureDateStringPlusDays(1);
const DAY3 = futureDateStringPlusDays(2);

describe('trip blog day editor', () => {
  let owner: Person, friend: Person, follower: Person, outsider: Person;
  const person = async (firstName: string): Promise<Person> => registerAndLoginWebUser({
    firstName, lastName: 'Editor', email: `day-editor-${randomUUID().slice(0, 8)}@example.com`, password: 'Password123!',
  });
  const auth = (who: Person) => ({ Authorization: `Bearer ${who.token}` });
  const dayEditor = async (enabled: boolean) => {
    await setFeatureFlag('trip_blog_day_editor', enabled, null);
    clearFeatureFlagCacheForTesting();
  };
  const newTrip = async (): Promise<string> => {
    // A free account may have only a few active trips, so each trip gets its own owner.
    owner = await person('Olive');
    const trip = await request(app).post('/api/trips/wizard').set(auth(owner)).send({ name: 'Day editor', startDate: DAY1, endDate: DAY3, participants: [] }).expect(201);
    const id = trip.body.trip?.id ?? trip.body.id;
    await addTripMember(id, friend.userId);
    await followTripAs(id, follower.userId);
    await request(app).get(`/api/trips/${id}/blog`).set(auth(owner)).expect(200);
    return id;
  };
  const getDay = async (tripId: string, who = owner, date = DAY1): Promise<any> =>
    (await request(app).get(`/api/trips/${tripId}/blog`).set(auth(who)).expect(200)).body.days.find((day: any) => day.localDate === date);
  const texts = (day: any): any[] => day.items.filter((item: any) => item.kindKey === 'core.text');
  const plain = (html: string) => html.replace(/<[^>]*>/g, '');
  const patchDay = async (tripId: string, body: object, who = owner, date = DAY1) =>
    request(app).patch(`/api/trips/${tripId}/blog/days/${date}`).set(auth(who)).send({ updateVersion: (await getDay(tripId, who, date)).updateVersion, ...body });
  const write = async (tripId: string, body: string, extra: object = {}, who = owner): Promise<any> =>
    (await request(app).post(`/api/trips/${tripId}/blog/items`).set(auth(who)).send({ kindKey: 'core.text', dayDate: DAY1, body, ...extra }).expect(201)).body;
  const plan = async (tripId: string, name: string, extra: object = {}): Promise<string> => {
    const made = await request(app).post('/api/activities').set(auth(owner)).send({ tripId, date: DAY1, name, startLocation: 'Rome', startTime: '10:00', duration: '1h', cost: '10', ...extra }).expect(201);
    return made.body.id ?? made.body.activity?.id;
  };
  const photo = async (tripId: string, capturedAt: string, extra: object = {}): Promise<any> => {
    const made = await request(app).post(`/api/trips/${tripId}/blog/media/upload-init`).set(auth(owner)).set('Idempotency-Key', randomUUID())
      .send({ dayDate: DAY1, mediaKind: 'photo', mimeType: 'image/jpeg', byteSize: 1024, capturedAt, ...extra }).expect(201);
    await publishUploadedAsset(made.body.asset.id);
    return made.body.asset;
  };
  const publish = async (tripId: string): Promise<() => Promise<any>> => {
    const slug = `trip-${tripId.slice(0, 8)}`;
    await setStoredVisibility(tripId, 'public');
    await insertPublicEpoch(tripId, owner.userId);
    await insertPublicAlias(tripId, owner.userId, 'dayeditor', slug);
    return async () => (await request(app).get(`/public/blog/dayeditor/${slug}`).expect(200)).body;
  };

  beforeAll(async () => {
    await initDb();
    for (const flag of ['trip_blog', 'trip_blog_photo_uploads', 'trip_blog_authoring_assist', 'trip_blog_day_starter', 'trip_blog_ai_drafts']) await setFeatureFlag(flag, true, null);
    [friend, follower, outsider] = await Promise.all(['Fern', 'Flora', 'Oscar'].map(person));
  });
  beforeEach(() => dayEditor(false));
  afterAll(() => dayEditor(false));

  describe('summary to story', () => {
    it('counts in a dry run, converts once, and changes nothing when run again', async () => {
      const tripId = await newTrip();
      await patchDay(tripId, { headline: 'Rome', summary: 'Rain & <gelato>' }).then(res => expect(res.status).toBe(200));
      await write(tripId, '<p>Already here</p>', { dayDate: DAY2 });
      await patchDay(tripId, { summary: 'Already here' }, owner, DAY2);

      const dry = await migrateBlogSummaries(true);
      expect(dry.converted).toBeGreaterThanOrEqual(1);
      expect(dry.duplicate).toBeGreaterThanOrEqual(1);
      expect(texts(await getDay(tripId))).toHaveLength(0);

      const applied = await migrateBlogSummaries(false);
      expect(applied).toEqual(dry);
      const day = await getDay(tripId);
      expect(texts(day)).toHaveLength(1);
      expect(texts(day)[0]).toMatchObject({ body: '<p>Rain &amp; &lt;gelato&gt;</p>', audience: 'public' });
      expect(day.excerpt).toBe('Rain & <gelato>');
      expect(texts(await getDay(tripId, owner, DAY2))).toHaveLength(1);

      const again = await migrateBlogSummaries(false);
      expect(again).toMatchObject({ converted: 0, duplicate: 0 });
      expect(await getDay(tripId)).toEqual(day);
    });

    it('puts the converted summary before the entries the day already had', async () => {
      const tripId = await newTrip();
      await write(tripId, '<p>Later note</p>');
      await patchDay(tripId, { summary: 'Opening words' });
      await migrateBlogSummaries(false);
      expect(texts(await getDay(tripId)).map(item => plain(item.body))).toEqual(['Opening words', 'Later note']);
    });

    it('keeps a second copy when the matching entry has a different audience', async () => {
      const tripId = await newTrip();
      await write(tripId, '<p>Same words</p>', { audience: 'travelers' });
      await patchDay(tripId, { summary: 'Same words' });
      await migrateBlogSummaries(false);
      expect(texts(await getDay(tripId)).map(item => item.audience).sort()).toEqual(['public', 'travelers']);
      expect(texts(await getDay(tripId, follower)).map(item => plain(item.body))).toEqual(['Same words']);
    });

    it('credits a summary without a recorded author to nobody', async () => {
      const tripId = await newTrip();
      await patchDay(tripId, { summary: 'Unsigned' });
      if (isFirebase()) {
        const rows = await firestore().collection('blog_days').where('tripId', '==', tripId).get();
        for (const row of rows.docs) await row.ref.set({ summaryAuthorUserId: null }, { merge: true });
      }
      await migrateBlogSummaries(false);
      await dayEditor(true);
      const day = await getDay(tripId);
      expect(texts(day)[0]).toMatchObject({ sourceType: 'legacy_summary' });
      expect((day.contributors ?? []).reduce((sum: number, row: any) => sum + row.itemCount, 0)).toBe(0);
    });

    it('turns a summary sent later by an older app into one entry, however often it saves', async () => {
      const tripId = await newTrip();
      await dayEditor(true);
      for (const summary of ['We wal', 'We walked', 'We walked all day']) expect((await patchDay(tripId, { summary }, friend)).status).toBe(200);
      const day = await getDay(tripId);
      expect(texts(day).map(item => plain(item.body))).toEqual(['We walked all day']);
      expect(texts(day)[0].authorUserId).toBe(friend.userId);

      // The same app sends back the summary it loaded with a headline edit.
      await patchDay(tripId, { headline: 'Long walk', summary: 'We walked all day' }, friend);
      expect(texts(await getDay(tripId))).toHaveLength(1);
    });

    it('never overwrites a converted entry that someone has edited since', async () => {
      const tripId = await newTrip();
      await dayEditor(true);
      await patchDay(tripId, { summary: 'From the old app' });
      const [entry] = texts(await getDay(tripId));
      await request(app).patch(`/api/trips/${tripId}/blog/items/${entry.id}`).set(auth(owner)).send({ version: entry.version, body: '<p>Edited by hand</p>' }).expect(200);
      await patchDay(tripId, { summary: 'From the old app, again' });
      expect(texts(await getDay(tripId)).map(item => plain(item.body)).sort()).toEqual(['Edited by hand', 'From the old app, again']);
    });
  });

  it('builds the excerpt only from what the reader may see', async () => {
    const tripId = await newTrip();
    await patchDay(tripId, { headline: 'Quiet day' });
    await write(tripId, '<p>Secret surprise party</p>', { audience: 'travelers' });
    const publicPage = await publish(tripId);
    expect((await getDay(tripId)).excerpt).toBe('Secret surprise party');
    expect((await getDay(tripId, follower)).excerpt).toBe('Quiet day');
    const before = await publicPage();
    expect(before.days.find((day: any) => day.localDate === DAY1).excerpt).toBe('Quiet day');
    expect(JSON.stringify(before)).not.toContain('Secret');

    await write(tripId, `<p>${'word '.repeat(60)}</p>`);
    const excerpt = (await publicPage()).days.find((day: any) => day.localDate === DAY1).excerpt;
    expect(excerpt.length).toBeLessThanOrEqual(160);
    expect(excerpt).toMatch(/word$/);
  });

  describe('copied itinerary text', () => {
    it('is hidden while untouched, and kept once a traveler has edited it', async () => {
      const tripId = await newTrip();
      const itinerary = await request(app).post('/api/itineraries').set(auth(owner)).send({ tripId, destination: 'Rome', days: 3 }).expect(201);
      const itineraryId = itinerary.body.id ?? itinerary.body.itinerary?.id;
      for (const activity of ['Colosseum', 'Metro advice']) {
        await request(app).post(`/api/itineraries/${itineraryId}/details`).set(auth(owner))
          .send({ day: 1, kind: 'place', activity, noteBody: `Location: ${activity}` }).expect(201);
      }
      // The copy is made in the background after the itinerary is saved.
      await waitFor(async () => texts(await getDay(tripId)).length === 2);
      const both = texts(await getDay(tripId));
      expect(both).toHaveLength(2);
      const edited = both.find(item => item.body.includes('Metro'));
      await request(app).patch(`/api/trips/${tripId}/blog/items/${edited.id}`).set(auth(owner)).send({ version: edited.version, body: '<p>We took the metro</p>' }).expect(200);

      const publicPage = await publish(tripId);
      await dayEditor(true);
      expect(texts(await getDay(tripId)).map(item => plain(item.body))).toEqual(['We took the metro']);
      expect(JSON.stringify(await publicPage())).not.toContain('Colosseum');
      expect(await migrateBlogSummaries(true)).toMatchObject({ hiddenFragments: expect.any(Number), keptFragments: expect.any(Number) });

      // Hidden, not deleted.
      await dayEditor(false);
      expect(texts(await getDay(tripId))).toHaveLength(2);
    });
  });

  describe('order', () => {
    const photoIds = (day: any) => day.items.filter((item: any) => item.mediaKind === 'photo').map((item: any) => item.assetId);

    it('sorts photos by time taken until a traveler orders the day, then keeps that order and adds new items last', async () => {
      const tripId = await newTrip();
      await dayEditor(true);
      const late = await photo(tripId, `${DAY1}T18:00:00.000Z`);
      const early = await photo(tripId, `${DAY1}T09:00:00.000Z`);
      expect(photoIds(await getDay(tripId))).toEqual([early.id, late.id]);

      const ids = (await getDay(tripId)).items.map((item: any) => item.id).reverse();
      await request(app).post(`/api/trips/${tripId}/blog/items/reorder`).set(auth(owner)).send({ itemIds: ids }).expect(204);
      expect(photoIds(await getDay(tripId))).toEqual([late.id, early.id]);
      const newest = await photo(tripId, `${DAY1}T07:00:00.000Z`);
      expect(photoIds(await getDay(tripId))).toEqual([late.id, early.id, newest.id]);
    });

    it('refuses to order items of different days, repeated items, and people who are not travelers', async () => {
      const tripId = await newTrip();
      const first = await write(tripId, '<p>One</p>');
      const second = await write(tripId, '<p>Two</p>', { dayDate: DAY2 });
      const reorder = (who: Person, itemIds: string[]) => request(app).post(`/api/trips/${tripId}/blog/items/reorder`).set(auth(who)).send({ itemIds });
      expect((await reorder(owner, [first.id, second.id])).status).toBeGreaterThanOrEqual(400);
      await reorder(owner, [first.id, first.id]).expect(400);
      expect((await reorder(follower, [first.id])).status).toBeGreaterThanOrEqual(400);
      expect((await getDay(tripId)).items.map((item: any) => item.id)).toEqual([first.id]);
    });

    it('leaves capture and upload times out of the public page', async () => {
      const tripId = await newTrip();
      await dayEditor(true);
      await photo(tripId, `${DAY1}T09:12:34.000Z`);
      const page = JSON.stringify(await (await publish(tripId))());
      expect(page).toContain('mediaKind');
      expect(page).not.toMatch(/capturedAt|createdAt|09:12:34/);
    });

    it('files a photo on the day the traveler chose, or by the date it was taken otherwise', async () => {
      const tripId = await newTrip();
      expect((await photo(tripId, `${DAY2}T12:00:00.000Z`)).dayDate).toBe(DAY2);
      expect((await photo(tripId, `${DAY2}T12:00:00.000Z`, { useSelectedDay: true })).dayDate).toBe(DAY1);
    });
  });

  describe('Start with a draft', () => {
    const draft = (tripId: string, who = owner) => request(app).get(`/api/trips/${tripId}/blog/days/${DAY1}/starter?story=1`).set(auth(who));

    it('writes plain past-tense lines without private details, and saves nothing', async () => {
      const tripId = await newTrip();
      await plan(tripId, 'Colosseum');
      await plan(tripId, 'Food tour, booking #AB12');
      await plan(tripId, 'Opera $120');
      expect((await draft(tripId).expect(200)).body.draft).toBe('The plan included Colosseum.');
      await dayEditor(true);
      expect(texts(await getDay(tripId))).toHaveLength(0);
    });

    it('offers no draft to someone who already has a story, but still offers one to the others', async () => {
      const tripId = await newTrip();
      await plan(tripId, 'Colosseum');
      await write(tripId, '<p>My own words</p>');
      await draft(tripId).expect(204);
      await draft(tripId, friend).expect(200);
    });

    it('is the only generated text while the day editor is on', async () => {
      const tripId = await newTrip();
      await dayEditor(true);
      await request(app).post(`/api/trips/${tripId}/blog/ai-drafts/runs`).set(auth(owner)).send({}).expect(409);
    });
  });

  describe('Rate a place', () => {
    const rate = (tripId: string, body: object, who = owner, key = randomUUID() as string) =>
      request(app).post(`/api/trips/${tripId}/blog/days/${DAY1}/ratings`).set(auth(who)).set('Idempotency-Key', key).send(body);
    const itineraryStars = async (tripId: string, id: string, who = owner) => {
      const list = await request(app).get(`/api/activities?tripId=${tripId}`).set(auth(who)).expect(200);
      return (list.body.activities ?? list.body).find((row: any) => row.id === id).userStars;
    };
    const reviews = (day: any) => day.items.filter((item: any) => item.sourceType === 'place_rating');

    it('needs the day editor, a traveler of the trip, and valid input', async () => {
      const tripId = await newTrip();
      const activityId = await plan(tripId, 'Colosseum', { status: 'Completed' });
      await rate(tripId, { activityId, stars: 5 }).expect(404);
      await dayEditor(true);
      await rate(tripId, { activityId, stars: 6 }).expect(400);
      await rate(tripId, { activityId: 'nope', stars: 5 }).expect(400);
      await rate(tripId, { activityId, stars: 5, note: 'x'.repeat(281) }).expect(400);
      await rate(tripId, { activityId: randomUUID(), stars: 5 }).expect(404);
      await rate(tripId, { activityId, stars: 5 }, follower).expect(403);
      await rate(tripId, { activityId, stars: 5 }, outsider).expect(403);
      expect(reviews(await getDay(tripId))).toHaveLength(0);
    });

    it('rates only a Completed activity', async () => {
      const tripId = await newTrip();
      await dayEditor(true);
      const activityId = await plan(tripId, 'Colosseum');
      await rate(tripId, { activityId, stars: 5 }).expect(409);
      expect(reviews(await getDay(tripId))).toHaveLength(0);
    });

    it('saves one review that matches the itinerary, and changes it instead of adding another', async () => {
      const tripId = await newTrip();
      await dayEditor(true);
      const activityId = await plan(tripId, 'Tom & Jerry <Bar>', { status: 'Completed' });
      const key = randomUUID();
      const first = await rate(tripId, { activityId, stars: 4, note: 'Go "early"' }, owner, key).expect(201);
      await rate(tripId, { activityId, stars: 4, note: 'Go "early"' }, owner, key).expect(201);
      expect(first.body.body).toContain('★★★★☆ Tom &amp; Jerry &lt;Bar&gt;');
      expect(await itineraryStars(tripId, activityId)).toBe(4);
      expect(reviews(await getDay(tripId))).toHaveLength(1);

      await rate(tripId, { activityId, stars: 2 }).expect(201);
      const [mine, ...rest] = reviews(await getDay(tripId));
      expect(rest).toHaveLength(0);
      expect(mine).toMatchObject({ id: first.body.id, plannedActivityRef: activityId });
      expect(mine.body).toContain('★★☆☆☆');
      expect(mine.body).not.toContain('early');
      expect(await itineraryStars(tripId, activityId)).toBe(2);

      await rate(tripId, { activityId, stars: 5 }, friend).expect(201);
      expect(reviews(await getDay(tripId))).toHaveLength(2);
    });

    it('shows reviews on the public page, but not itinerary ratings or limited reviews', async () => {
      const tripId = await newTrip();
      await dayEditor(true);
      const [open, limited, planned] = [
        await plan(tripId, 'Open Gallery', { status: 'Completed' }), await plan(tripId, 'Private Garden', { status: 'Completed' }), await plan(tripId, 'Older Vote', { status: 'Completed' })];
      await request(app).post(`/api/activities/${planned}/rating`).set(auth(owner)).send({ stars: 1 }).expect(200);
      await rate(tripId, { activityId: open, stars: 5, note: 'Lovely' }).expect(201);
      const hidden = (await rate(tripId, { activityId: limited, stars: 3 }).expect(201)).body;
      await request(app).put(`/api/trips/${tripId}/blog/items/${hidden.id}/audience`).set(auth(owner)).send({ audience: 'travelers', audienceListIds: [] }).expect(200);

      const page = await (await publish(tripId))();
      const items = page.days.find((day: any) => day.localDate === DAY1).items;
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ sourceType: 'place_rating', body: expect.stringContaining('Open Gallery') });
      expect(JSON.stringify(page)).not.toMatch(/Private Garden|Older Vote/);
    });
  });

  it('credits travelers by name, never by email address', async () => {
    for (const flag of ['trip_blog_social_layer', 'trip_blog_reactions']) await setFeatureFlag(flag, true, null);
    clearFeatureFlagCacheForTesting();
    const tripId = await newTrip();
    await write(tripId, '<p>Hello</p>', {}, friend);
    for (const reader of [owner, follower]) {
      const day = await getDay(tripId, reader);
      expect(day.contributors).toEqual([expect.objectContaining({ userId: friend.userId, displayName: 'Fern Editor' })]);
      expect(JSON.stringify(day.contributors)).not.toContain('@');
    }
  });

  it('does not let a follower write through the API', async () => {
    const tripId = await newTrip();
    await dayEditor(true);
    const entry = await write(tripId, '<p>Mine</p>');
    expect((await request(app).post(`/api/trips/${tripId}/blog/items`).set(auth(follower)).send({ kindKey: 'core.text', dayDate: DAY1, body: 'x' })).status).toBe(403);
    expect((await request(app).patch(`/api/trips/${tripId}/blog/items/${entry.id}`).set(auth(follower)).send({ version: entry.version, body: 'x' })).status).toBeGreaterThanOrEqual(400);
    expect((await patchDay(tripId, { headline: 'x' }, follower)).status).toBe(403);
    expect((await getDay(tripId)).headline).toBeFalsy();
  });

  it('keeps sending the old layout to the public page while the day editor is off', async () => {
    const tripId = await newTrip();
    await write(tripId, '<p>Hello</p>');
    const publicPage = await publish(tripId);
    expect((await publicPage()).days[0].simplified).toBe(false);
    await dayEditor(true);
    expect((await publicPage()).days[0].simplified).toBe(true);
  });
});
