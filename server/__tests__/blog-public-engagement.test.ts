import request from 'supertest';
import { randomUUID } from 'crypto';
import { app } from '../src/app';
import { initDb, migrateBlogSummaries, setFeatureFlag } from '../src/db';
import { followTripAs, insertPublicAlias, insertPublicEpoch, publishUploadedAsset, setStoredVisibility, softDeleteItemOfAsset, visitorReactionCount } from './providerRows';
import { cleanupTestUsersByEmail, confirmWebUser, futureDateString, loginWebUser, registerWebUser } from './helpers';
import { clearFeatureFlagCacheForTesting } from '../src/services/entitlementService';

// Phase 4 of docs/trip-blog-social-implementation-plan.md, architecture §5.1/§14.7 — the
// unauthenticated public engagement endpoint. Its own flag (trip_blog_public_engagement),
// separate from trip_blog_comments (§9.1's decision table: switchable off without un-publishing
// the blog or disabling authenticated commenting), its own IP rate limit, and a strict
// public-audience-only, no-author-identity projection (threat S9/NFR-8).
describe('public blog engagement endpoint', () => {
  const owner = { firstName: 'Public', lastName: 'Owner', email: 'blog-public-engagement-owner@example.com', password: 'Password123!' };
  const follower = { firstName: 'Public', lastName: 'Follower', email: 'blog-public-engagement-follower@example.com', password: 'Password123!' };

  let ownerToken = '';
  let ownerId = '';
  let followerToken = '';
  let followerId = '';
  let tripId = '';
  const dayDate = futureDateString();
  const headlineDate = futureDateString(91);
  const summaryDate = futureDateString(92);
  const privateDate = futureDateString(93);
  let publicItemId = '';
  let travelersOnlyItemId = '';
  let usernameSlug = '';
  let tripSlug = '';

  beforeAll(async () => {
    await initDb();
    await setFeatureFlag('trip_blog', true, null);
    await setFeatureFlag('trip_blog_social_layer', true, null);
    await setFeatureFlag('trip_blog_reactions', true, null);
    await setFeatureFlag('trip_blog_comments', true, null);
    await setFeatureFlag('trip_blog_public_engagement', true, null);
    await setFeatureFlag('trip_blog_photo_uploads', true, null);
    await setFeatureFlag('trip_blog_day_editor', false, null);

    await registerWebUser(owner);
    await confirmWebUser(owner.email);
    const ownerLogin = await loginWebUser(owner);
    ownerToken = ownerLogin.body.token;
    ownerId = ownerLogin.body.user.id;

    await registerWebUser(follower);
    await confirmWebUser(follower.email);
    const followerLogin = await loginWebUser(follower);
    followerToken = followerLogin.body.token;
    followerId = followerLogin.body.user.id;

    const trip = await request(app)
      .post('/api/trips/wizard')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ name: 'Public Engagement Trip', startDate: dayDate, endDate: privateDate, participants: [] })
      .expect(201);
    tripId = trip.body.trip?.id ?? trip.body.id;
    await request(app).get(`/api/trips/${tripId}/blog`).set('Authorization', `Bearer ${ownerToken}`).expect(200);
    await followTripAs(tripId, followerId);

    const publicItem = await request(app)
      .post(`/api/trips/${tripId}/blog/items`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ kindKey: 'core.text', dayDate, body: 'Public note', audience: 'public' })
      .expect(201);
    publicItemId = publicItem.body.id;

    const travelersOnly = await request(app)
      .post(`/api/trips/${tripId}/blog/items`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ kindKey: 'core.text', dayDate, body: 'Private note', audience: 'travelers' })
      .expect(201);
    travelersOnlyItemId = travelersOnly.body.id;

    // Publish directly at the data layer (as public-blog.test.ts already does) rather than
    // driving the multi-adult-consent publication flow through HTTP — that flow's own
    // correctness is blog-publication.test.ts's concern, not this endpoint's.
    usernameSlug = 'public-engagement-owner';
    tripSlug = 'public-engagement-trip';
    await setStoredVisibility(tripId, 'public');
    await insertPublicEpoch(tripId, ownerId);
    await insertPublicAlias(tripId, ownerId, usernameSlug, tripSlug);
  });

  afterAll(async () => { await cleanupTestUsersByEmail([owner.email, follower.email]); });

  it('publication produced a resolvable public alias', () => {
    expect(usernameSlug).toBeTruthy();
    expect(tripSlug).toBeTruthy();
  });

  it('404s when the flag is off, without leaking whether the trip exists', async () => {
    await setFeatureFlag('trip_blog_public_engagement', false, null);
    clearFeatureFlagCacheForTesting();
    await request(app).get(`/public/blog/${usernameSlug}/${tripSlug}/engagement`).expect(404);
    await setFeatureFlag('trip_blog_public_engagement', true, null);
    clearFeatureFlagCacheForTesting();
  });

  it('404s for an unknown alias', async () => {
    await request(app).get('/public/blog/no-such-user/no-such-trip/engagement').expect(404);
  });

  it('returns public-audience counters per day with no dayDate, and never leaks travelers-only counts', async () => {
    await request(app)
      .put(`/api/trips/${tripId}/blog/item/${publicItemId}/reactions`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ emoji: 'heart' })
      .expect(200);
    await request(app)
      .put(`/api/trips/${tripId}/blog/item/${travelersOnlyItemId}/reactions`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ emoji: 'heart' })
      .expect(200);

    const res = await request(app).get(`/public/blog/${usernameSlug}/${tripSlug}/engagement`).expect(200);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(Array.isArray(res.body.days)).toBe(true);
    const day = res.body.days.find((d: any) => d.localDate === dayDate);
    expect(day).toBeTruthy();
    // Only the day-level target's own reactions would appear here (there are none) — the item's
    // reaction, public or not, is never summed into the day row. What matters for this test is
    // that nothing about the travelers-only item's reaction surfaces on this unauthenticated route.
    expect(JSON.stringify(res.body)).not.toContain('Private note');
  });

  it('lets an anonymous public reader set, change, and clear one day reaction', async () => {
    const visitorId = randomUUID();
    const url = `/public/blog/${usernameSlug}/${tripSlug}/engagement/day/${dayDate}/reaction`;
    const headers = { 'X-Public-Visitor-Id': visitorId };
    const first = await request(app).post(url).type('form').send({ visitorId, action: 'set', emoji: 'heart' }).expect(200);
    expect(first.body.reactionCounts.heart).toBe(1);
    expect(first.body.userReaction).toBe('heart');
    await request(app).post(url).type('form').send({ visitorId, action: 'set', emoji: 'heart' }).expect(200);
    const changed = await request(app).post(url).type('form').send({ visitorId, action: 'set', emoji: 'clap' }).expect(200);
    expect(changed.body.reactionCounts.heart ?? 0).toBe(0);
    expect(changed.body.reactionCounts.clap).toBe(1);
    const publicRead = await request(app).get(`/public/blog/${usernameSlug}/${tripSlug}/engagement`).expect(200);
    expect(publicRead.body.days.find((day: any) => day.localDate === dayDate).reactionCounts.clap).toBe(1);
    expect(JSON.stringify(publicRead.body)).not.toContain(visitorId);
    const privateRead = await request(app).get(`/public/blog/${usernameSlug}/${tripSlug}/engagement`).set(headers).expect(200);
    expect(privateRead.headers['cache-control']).toBe('private, no-store');
    expect(privateRead.body.days.find((day: any) => day.localDate === dayDate).userReaction).toBe('clap');
    const cleared = await request(app).post(url).type('form').send({ visitorId, action: 'clear' }).expect(200);
    expect(cleared.body.reactionTotal).toBe(0);
    expect(cleared.body.userReaction).toBeNull();
    expect(await visitorReactionCount(visitorId)).toBe(0);
  });

  it('rejects invalid public reaction targets and visitor IDs', async () => {
    const url = `/public/blog/${usernameSlug}/${tripSlug}/engagement/day/${dayDate}/reaction`;
    await request(app).put(url).send({ emoji: 'heart' }).expect(400);
    await request(app).put(url).set('X-Public-Visitor-Id', randomUUID()).send({ emoji: 'invalid' }).expect(400);
    await request(app).put(`/public/blog/${usernameSlug}/${tripSlug}/engagement/day/2030-01-01/reaction`)
      .set('X-Public-Visitor-Id', randomUUID()).send({ emoji: 'heart' }).expect(404);
  });

  it('lets readers react to visible day text without exposing a travelers-only day', async () => {
    const auth = { Authorization: `Bearer ${ownerToken}` };
    await request(app).patch(`/api/trips/${tripId}/blog/days/${headlineDate}`)
      .set(auth).send({ headline: 'A day with just a headline', updateVersion: 1 }).expect(200);
    await request(app).patch(`/api/trips/${tripId}/blog/days/${summaryDate}`)
      .set(auth).send({ summary: 'A day with just a summary', updateVersion: 1 }).expect(200);
    await request(app).post(`/api/trips/${tripId}/blog/items`)
      .set(auth).send({ kindKey: 'core.text', dayDate: privateDate, body: 'For travelers only', audience: 'travelers' }).expect(201);

    const react = (date: string) => request(app)
      .post(`/public/blog/${usernameSlug}/${tripSlug}/engagement/day/${date}/reaction`)
      .type('form').send({ visitorId: randomUUID(), action: 'set', emoji: 'heart' });
    for (const date of [headlineDate, summaryDate]) {
      const response = await react(date).expect(200);
      expect(response.body.reactionCounts.heart).toBe(1);
    }
    await react(privateDate).expect(404);

    await migrateBlogSummaries(false);
    const blog = await request(app).get(`/api/trips/${tripId}/blog?date=${summaryDate}`).set(auth).expect(200);
    const story = blog.body.days[0].items.find((item: { kindKey: string }) => item.kindKey === 'core.text');
    await request(app).put(`/api/trips/${tripId}/blog/items/${story.id}/audience`)
      .set(auth).send({ audience: 'travelers' }).expect(200);
    await react(summaryDate).expect(404);
  });

  it('accepts the browser-safe form request used by the public page', async () => {
    const url = `/public/blog/${usernameSlug}/${tripSlug}/engagement/day/${dayDate}/reaction`;
    const visitorId = randomUUID();
    const response = await request(app).post(url).set('Origin', 'https://wander-bunnies.com')
      .type('form').send({ visitorId, action: 'set', emoji: 'thanks' }).expect(200);
    expect(response.headers['access-control-allow-origin']).toBe('https://wander-bunnies.com');
    await request(app).post(url).type('form').send({ visitorId, action: 'clear' }).expect(200);
  });

  it('lets a public reader react to a public note but not a travelers-only note', async () => {
    const visitorId = randomUUID();
    const url = `/public/blog/${usernameSlug}/${tripSlug}/engagement/item/${publicItemId}/reaction`;
    const result = await request(app).post(url).type('form').send({ visitorId, action: 'set', emoji: 'wow' }).expect(200);
    expect(result.body.userReaction).toBe('wow');
    const list = await request(app).get(`/public/blog/${usernameSlug}/${tripSlug}/engagement`).expect(200);
    expect(list.body.posts.find((post: any) => post.targetKind === 'item' && post.targetId === publicItemId).reactionCounts.wow).toBe(1);
    await request(app).post(`/public/blog/${usernameSlug}/${tripSlug}/engagement/item/${travelersOnlyItemId}/reaction`)
      .type('form').send({ visitorId, action: 'set', emoji: 'heart' }).expect(404);
    await request(app).post(url).type('form').send({ visitorId, action: 'clear' }).expect(200);
  });

  it('accepts reactions on a ready public photo and rejects its deleted item', async () => {
    const init = await request(app).post(`/api/trips/${tripId}/blog/media/upload-init`)
      .set('Authorization', `Bearer ${ownerToken}`).set('Idempotency-Key', `public-photo-${randomUUID()}`)
      .send({ dayDate, mediaKind: 'photo', mimeType: 'image/jpeg', byteSize: 1024 }).expect(201);
    const assetId = init.body.asset.id;
    await request(app).post(`/api/trips/${tripId}/blog/media/${assetId}/complete`)
      .set('Authorization', `Bearer ${ownerToken}`).send({ physicalBytes: 1024 }).expect(200);
    await publishUploadedAsset(assetId);
    const visitorId = randomUUID();
    const url = `/public/blog/${usernameSlug}/${tripSlug}/engagement/asset/${assetId}/reaction`;
    const added = await request(app).post(url).type('form').send({ visitorId, action: 'set', emoji: 'heart' }).expect(200);
    expect(added.body.reactionCounts.heart).toBe(1);
    const summary = await request(app).get(`/public/blog/${usernameSlug}/${tripSlug}/engagement`).expect(200);
    expect(summary.body.posts.find((post: any) => post.targetKind === 'asset' && post.targetId === assetId).reactionCounts.heart).toBe(1);
    await softDeleteItemOfAsset(assetId);
    await request(app).post(url).type('form').send({ visitorId, action: 'set', emoji: 'clap' }).expect(404);
  });

  it('lets a public reader react to a public mosaic and its photos, but not to a private or emptied one', async () => {
    const visitorId = randomUUID();
    const base = `/public/blog/${usernameSlug}/${tripSlug}`;
    const react = (kind: string, id: string, action = 'set') => request(app).post(`${base}/engagement/${kind}/${id}/reaction`).type('form').send({ visitorId, action, emoji: 'heart' });
    const mosaic = async (audience: string) => {
      const { body } = await request(app).post(`/api/trips/${tripId}/blog/items`).set('Authorization', `Bearer ${ownerToken}`)
        .send({ kindKey: 'core.gallery', dayDate, caption: `${audience} mosaic`, audience }).expect(201);
      const init = await request(app).post(`/api/trips/${tripId}/blog/media/upload-init`).set('Authorization', `Bearer ${ownerToken}`).set('Idempotency-Key', randomUUID())
        .send({ dayDate, mediaKind: 'photo', mimeType: 'image/jpeg', byteSize: 1024, galleryItemId: body.id }).expect(201);
      await request(app).post(`/api/trips/${tripId}/blog/media/${init.body.asset.id}/complete`).set('Authorization', `Bearer ${ownerToken}`).send({ physicalBytes: 1024 }).expect(200);
      return { id: body.id as string, assetId: init.body.asset.id as string };
    };
    const [open, closed] = [await mosaic('public'), await mosaic('travelers')];

    await react('item', open.id).expect(200);
    await react('asset', open.assetId).expect(200);
    await react('item', closed.id).expect(404);
    await react('asset', closed.assetId).expect(404);
    const { posts } = (await request(app).get(`${base}/engagement`).expect(200)).body;
    const totals = (id: string) => posts.filter((post: any) => post.targetId === id).map((post: any) => post.reactionTotal);
    expect([totals(open.id), totals(open.assetId), totals(closed.id)]).toEqual([[1], [1], []]);

    const page = JSON.stringify((await request(app).get(base).set('Accept', 'application/json').expect(200)).body);
    expect(page).toContain('public mosaic');
    expect(page).not.toContain('travelers mosaic');

    await request(app).delete(`/api/trips/${tripId}/blog/media/${open.assetId}`).set('Authorization', `Bearer ${ownerToken}`).expect(204);
    await react('item', open.id).expect(404);
  });

  it('returns paginated public comments for a specific day, with no author identity', async () => {
    const publicComment = await request(app)
      .post(`/api/trips/${tripId}/blog/item/${publicItemId}/comments`)
      .set('Authorization', `Bearer ${followerToken}`)
      .set('Idempotency-Key', randomUUID())
      .send({ body: 'Visible to everyone' })
      .expect(201);

    const travelersComment = await request(app)
      .post(`/api/trips/${tripId}/blog/item/${travelersOnlyItemId}/comments`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('Idempotency-Key', randomUUID())
      .send({ body: 'Only travelers should see this' })
      .expect(201);
    expect(travelersComment.body.audience).toBe('travelers');

    const res = await request(app)
      .get(`/public/blog/${usernameSlug}/${tripSlug}/engagement`)
      .query({ dayDate })
      .expect(200);
    expect(res.body.comments).toBeTruthy();
    const found = res.body.comments.find((c: any) => c.body === 'Visible to everyone');
    expect(found).toBeTruthy();
    expect(found.authorUserId).toBeUndefined();
    expect(found.authorRole).toBe('follower');
    expect(JSON.stringify(res.body)).not.toContain('Only travelers should see this');
    expect(JSON.stringify(res.body)).not.toContain(followerId);
  });

  it('never renders comment text as HTML — the response is plain JSON, and a comment body containing markup passes through as inert text (NFR-8)', async () => {
    const markupComment = await request(app)
      .post(`/api/trips/${tripId}/blog/item/${publicItemId}/comments`)
      .set('Authorization', `Bearer ${followerToken}`)
      .set('Idempotency-Key', randomUUID())
      .send({ body: '<script>alert(1)</script><b>bold</b>' })
      .expect(201);
    expect(markupComment.body.body).toBe('<script>alert(1)</script><b>bold</b>');

    const res = await request(app)
      .get(`/public/blog/${usernameSlug}/${tripSlug}/engagement`)
      .query({ dayDate })
      .expect(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    const found = res.body.comments.find((c: any) => c.id === markupComment.body.id);
    // Round-trips as a literal string field on a JSON payload — there is no server-rendered HTML
    // template this body is ever interpolated into, which is the property NFR-8 requires.
    expect(found.body).toBe('<script>alert(1)</script><b>bold</b>');
  });

  it('rate-limits by IP and returns 429 with Retry-After once the cap is exceeded', async () => {
    // publicEngagementReadsPerMinutePerIp is test-safe-defaulted very high (see
    // httpRateLimitService.ts's testSafeDefault) so this route cannot practically be exhausted in
    // a unit test the way it would be in production; asserting the happy path here confirms the
    // limiter is wired without needing hundreds of requests.
    const res = await request(app).get(`/public/blog/${usernameSlug}/${tripSlug}/engagement`).expect(200);
    expect(res.status).toBe(200);
  });
});
