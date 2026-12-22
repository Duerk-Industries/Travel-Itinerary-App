// Counts what the Home feed, Stories row and profile read. Run from server/ with
//   npx tsx scripts/measure-feed-reads.ts
// against a Firestore emulator (FIRESTORE_EMULATOR_HOST, default 127.0.0.1:8080). It uses its own
// project id, so other data in the same emulator is not touched.
import { randomUUID } from 'crypto';
import { spawnSync } from 'child_process';
import type { Firestore } from 'firebase-admin/firestore';

if (require.main === module) {
  const project = 'demo-feed-measure';
  const result = spawnSync(process.execPath, ['scripts/test-firestore.mjs', '__tests__/home-feed.test.ts'], {
    stdio: 'inherit', env: { ...process.env, FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080', TEST_FIRESTORE_PROJECT: project, MEASURE_FEED: '1' },
  });
  process.exit(result.status ?? 1);
}

// Runs inside the normal test bootstrap, which supplies a published blog with an adult author.
export async function measureFeedReads(db: Firestore, author: string, handle: string, publicTrip: string) {
  if (db.projectId !== 'demo-feed-measure') throw Error('Use the measurement emulator project');
  // require, not import(): an imported module object is read-only, so jest could not watch its calls.
  const { getHomeFeed } = require('../src/services/homeFeedService') as typeof import('../src/services/homeFeedService');
  const { getStories } = require('../src/services/storyService') as typeof import('../src/services/storyService');
  const { getPublicProfile } = require('../src/services/blogFollowService') as typeof import('../src/services/blogFollowService');
  const settings = require('../src/config/apiLimits') as typeof import('../src/config/apiLimits');
  const readSetting = settings.getApiCacheSetting;
  const scope = jest.spyOn(settings,'getApiCacheSetting').mockImplementation((group,key) =>
    group === 'homeFeed' && key === 'useFollowersActivity' ? 1 : readSetting(group,key));
  const limiter = jest.spyOn(require('../src/apis/usageLimiter') as typeof import('../src/apis/usageLimiter'),'reserveApiUsageOrThrow');
  const entries = jest.spyOn((require('../src/blog/dayActivity') as typeof import('../src/blog/dayActivity')).homeFeedRepository(),'loadDayEntries');
  const stages = ['selection', 'days', 'entries', 'visibility', 'engagement', 'names', 'stories', 'other'];
  let counts: number[] = [], calls = 0, docs = 0;
  const record = (collection: string, n: number) => {
    const stage = ['trips','groups','group_members','trip_followers','blog_follows','user_blocks','trip_access'].includes(collection) ? 0 :
      collection === 'blog_days' ? 1 : ['blog_items','blog_media_assets'].includes(collection) ? 2 :
      collection === 'trip_blogs' || collection.includes('privacy') ? 3 : /reaction|comment|engagement/.test(collection) ? 4 :
      ['users','web_users'].includes(collection) ? 5 : collection === 'stories' ? 6 : 7;
    counts[stage] += Math.max(1, n);
    calls++; docs += n;
  };
  // Instrument only this isolated SDK instance. DocumentReference.get delegates to getAll.
  const query = Object.getPrototypeOf(db.collection('users').where('a','==',1));
  const get = query.get;
  const sdk = Object.getPrototypeOf(db);
  const getAll = sdk.getAll;
  query.get = async function () {
    const snap = await get.call(this);
    record(this._queryOptions.collectionId ?? 'other', snap.size);
    return snap;
  };
  sdk.getAll = async function (...refs: unknown[]) {
    const rows = await getAll.apply(this, refs);
    record(rows[0]?.ref.parent.id ?? 'other', rows.length);
    return rows;
  };
  const run = async <T>(label: string, fn: () => Promise<T>) => {
    calls = docs = 0; counts = stages.map(() => 0);
    limiter.mockClear();
    entries.mockClear();
    const result = await fn();
    if (!label.endsWith('profile')) {
      const reserved = limiter.mock.calls.reduce((sum,[req]) =>
        sum + (req.caller === 'DATABASE_READ_UNIT' ? (req.units ?? 1) : 0),0);
      expect(reserved).toBeGreaterThanOrEqual(counts.reduce((a,b) => a+b,0));
      expect(entries.mock.calls.length).toBeLessThanOrEqual(readSetting('homeFeed','maxDaysCheckedPerRequest') ?? 60);
    }
    process.stdout.write([label,calls,docs,...counts,counts.reduce((a,b) => a+b,0)].join(' ') + '\n');
    return result;
  };
  try {
    process.stdout.write(['scenario','calls','docs',...stages,'units'].join(' ') + '\n');
    for (const [name, trips, follows] of [['typical',3,10],['limit',60,300],['hidden',3,10]] as const) {
      const viewer = randomUUID();
      const batch = db.batch();
      const put = (collection: string, id: string, data: object) => batch.set(db.collection(collection).doc(id), data);
      const now = new Date().toISOString();
      put('users', viewer, { firstName: 'Reader' });
      for (let i=0; i<follows; i++) put('blog_follows',randomUUID(),{followerUserId:viewer, followedUserId:i ? randomUUID() : author, createdAt:now});
      const ids = Array.from({length:trips}, () => randomUUID());
      for (const id of ids) {
        put('trips',id,{ name:'Measured trip', groupId:id, startDate:now.slice(0,10) });
        put('trip_blogs',id,{lastActivityAt:now,lastFollowersActivityAt:now});
        put('trip_followers',randomUUID(),{followerUserId:viewer,tripId:id});
      }
      await batch.commit();
      const content = db.batch();
      for (let i=0;i<60;i++) {
        const tripId = ids[i%trips], localDate = new Date(Date.now()-i*86400000).toISOString().slice(0,10);
        const createdAt = new Date(Date.now()-i*1000).toISOString();
        content.set(db.collection('blog_days').doc(),{tripId,localDate,feedActivityAt:createdAt,followersActivityAt:createdAt});
        content.set(db.collection('blog_items').doc(),{tripId,localDate,createdAt,kindKey:'core.text',body:'Post',authorUserId:author,audience:name==='hidden' && i<50 ? 'lists':'followers'});
      }
      content.set(db.collection('stories').doc(),{authorUserId:author,tripId:publicTrip,state:'live',photos:[],audience:'public',createdAt:now,expiresAt:new Date(Date.now()+3600000).toISOString()});
      await content.commit();
      const first = await run(name+' cold',()=>getHomeFeed(viewer));
      await run(name+' warm',()=>getHomeFeed(viewer));
      if (first.nextCursor) await run(name+' next',()=>getHomeFeed(viewer,{cursor:first.nextCursor}));
      await run(name+' row',()=>getStories(viewer));
      await run(name+' profile',()=>getPublicProfile(handle,viewer));
    }
  } finally { scope.mockRestore(); limiter.mockRestore(); entries.mockRestore(); query.get = get; sdk.getAll = getAll; }
}
