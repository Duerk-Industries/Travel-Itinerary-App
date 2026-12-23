// Step 8.1 of docs/social-feed-and-stories-plan.md: who sees what, on every way of reading it, on pg-mem
// and on Firestore. The expected results are written out by hand from the table in the plan. They must
// not come from viewerAccess.ts, or a mistake there would change both sides.
//
// Every post, photo, Story, comment and booking holds its own marker, "Marker<trip><kind><audience>".
// Trip 0 has a public blog, trip 1 a private one. Audiences: 0 travelers, 1 followers, 2 a list, 3 public.
//
// Not checked here, with the reason:
//   - Export (keepsake): built in the app from a response checked here. See app/tests/keepsake.test.ts.
//   - Recap: one is written per audience, not per person, so lists and blocks cannot apply to it. The
//     two versions are checked below; blog-recap.test.ts covers who gets which.
//   - Story reactions, photo links after expiry and Story clean-up: stories.test.ts.
//   - A signed-out visitor to the feed, Stories, trip blog, media or search: these need an account (401).
//   - A blog follower's or stranger's notifications about a trip: none are ever made for them.
import request from 'supertest';
import { randomUUID } from 'crypto';
import { app } from '../src/app';
import * as db from '../src/db';
import { addTripMember, addTripMemberWithId, firestore, followTripAs, isFirebase, sql, setDateOfBirth, canonicalAlias } from './providerRows';
import { registerAndLoginWebUser } from './helpers';
import { clearFeatureFlagCacheForTesting } from '../src/services/entitlementService';
import { synchronizeBlogVisibility } from '../src/services/blogVisibilityService';
import { notificationRepository } from '../src/services/notificationRepository';
import { deliverPush, deliverEmail, drainNotificationOutbox } from '../src/services/notificationOutboxWorker';
import { clearUserBlockCacheForTesting, getBlockedUserIds } from '../src/services/userBlockService';
import { blogMediaRepository } from '../src/blog/repository';
import { changeDraft } from '../src/blog/aiDraftStore';
import { EMPTY_DRAFT_CONTENTS } from '../src/blog/aiDraftTypes';
import { blogRecapRepository } from '../src/blog/recapRepository';
import { loadVisibleDayMedia } from '../src/blog/dayMedia';
import { resolveBlogViewer } from '../src/blog/viewerAccess';
import { resolveReportedTarget } from '../src/services/contentReportService';
import * as socket from '../src/socket';

const mockReadUrl = jest.fn(async (..._args: any[]): Promise<string | null> => null);
jest.mock('../src/services/blogStorageClient', () => ({
  ...jest.requireActual('../src/services/blogStorageClient'),
  createBlogUploadUrl: async () => null, createBlogReadUrl: (...args: unknown[]) => mockReadUrl(...args),
}));
jest.mock('../src/apis/expoPushApi', () => ({ sendExpoPushNotifications: jest.fn() }));
jest.mock('../src/mailer', () => ({ ...jest.requireActual('../src/mailer'), sendNotificationEmail: jest.fn() }));

const roles = ['author','mate','listed','plain','blog','stranger','blocked','blocker','leaver','mateBlocked','mateBlocker'] as const;
type Role = typeof roles[number];
const users = {} as Record<Role, {token:string;userId:string}>;
const headers = (role: Role) => ({Authorization:'Bearer '+users[role].token});
const date = (offset: number) => new Date(Date.now()+offset*86400000).toISOString().slice(0,10);
const kinds = ['travelers','followers','list','public'];
const all = [0,1,2,3];
let listId: string, handle: string;
const trips: string[] = [];
const photos: string[][] = [[],[]];
const stories: string[][] = [[],[]];
let leaverMemberId = '';
const items: string[][] = [[],[]];
const comments: string[][] = [[],[]];
const matrix: Array<[Role, number[], number[]]> = [
  ['mate',all,all], ['listed',[1,2,3],[1,2,3]], ['plain',[1,3],[1,3]],
  ['blog',[3],[]], ['stranger',[],[]], ['blocked',[],[]], ['blocker',[],[]],
  ['leaver',all,all], ['mateBlocked',[],[]], ['mateBlocker',[],[]],
];
const markers = (text:string, prefix:string) => all.filter(i=>text.includes(prefix+i));
const read = (role:Role, url:string) => request(app).get(url).set(headers(role));

beforeAll(async () => {
  jest.spyOn(require('../src/env'), 'isLocalEnv').mockReturnValue(true);
  await db.initDb();
  for (const key of ['notifications_in_app','notifications_email','notifications_outbox_enabled','content_reports','trip_blog_recap','trip_blog','trip_blog_search','trip_blog_social_layer','trip_blog_comments','trip_blog_reactions','trip_blog_photo_uploads','trip_blog_public_sharing','user_blocking','blog_following','blog_audience_lists','home_feed','trip_stories']) await db.setFeatureFlag(key,true,null);
  clearFeatureFlagCacheForTesting();
  await Promise.all(roles.map(async role=>{
    users[role] = await registerAndLoginWebUser({firstName:role+'Casey',lastName:'Matrix',email:randomUUID()+'@example.com',password:'secret123'});
    await setDateOfBirth(users[role].userId,'1990-01-01');
  }));
  const author = users.author.userId;
  handle = String((await db.getUserById(author))?.username);
  await db.createBlogFollow(users.blog.userId,author);
  for (const n of [0,1]) {
    const created = await request(app).post('/api/trips/wizard').set(headers('author')).send({name:'Matrix Coast '+n,startDate:date(-3),endDate:date(0),participants:[]}).expect(201);
    const id = created.body.trip?.id ?? created.body.id;
    trips.push(id);
    const base = '/api/trips/'+id+'/blog';
    await read('author',base).expect(200);
    for (const role of ['mate','mateBlocked','mateBlocker'] as const) await addTripMember(id,users[role].userId);
    const left = await addTripMemberWithId(id,users.leaver.userId);
    if (!n) leaverMemberId = left.memberId;
    await request(app).post('/api/lodgings').set(headers('author')).send({tripId:id,name:'Marker'+n+'booking',checkInDate:date(-3),checkOutDate:date(0),status:'Booked'}).expect(201);
    for (const role of ['plain','listed','blocked','blocker'] as const) await followTripAs(id,users[role].userId);
    if (!n) {
      listId = (await request(app).post('/api/account/audience-lists').set(headers('author')).send({name:'Family'}).expect(201)).body.id;
      for (const role of ['listed','blog'] as const) await db.addAudienceListMember(author,listId,users[role].userId,200);
    } else await db.writeBlogPrivacyChoice(id,users.mate.userId,{optOut:true});
    await synchronizeBlogVisibility(id);
    for (const i of all) {
      const scope = i===2 ? {audience:'followers',audienceListIds:[listId]} : {audience:kinds[i]};
      const dayDate = date(i-3);
      const note = await request(app).post(base+'/items').set(headers('author')).set('Idempotency-Key',randomUUID()).send({...scope,dayDate,kindKey:'core.text',body:'Marker'+n+'text'+i}).expect(201);
      items[n].push(note.body.id);
      const comment = await request(app).post(base+'/item/'+note.body.id+'/comments').set(headers('mate')).set('Idempotency-Key',randomUUID()).send({body:'Marker'+n+'reply'+i}).expect(201);
      comments[n].push(comment.body.comment?.id ?? comment.body.id);
      const upload = await request(app).post(base+'/media/upload-init').set(headers('author')).set('Idempotency-Key',randomUUID()).send({...scope,dayDate,mediaKind:'photo',byteSize:1024,mimeType:'image/jpeg',caption:'Marker'+n+'photo'+i}).expect(201);
      await blogMediaRepository().completeUpload(author,upload.body.asset.id,1024);
      photos[n].push(upload.body.asset.id);
      const story = await request(app).post('/api/stories').set(headers('author')).send({...scope,tripId:id,localDate:dayDate,caption:'Marker'+n+'story'+i,photos:[{mimeType:'image/jpeg',byteSize:1024}]}).expect(201);
      stories[n].push(story.body.id);
      await request(app).post('/api/stories/'+story.body.id+'/publish').set(headers('author')).expect(200);
      await request(app).post('/api/stories/'+story.body.id+'/keep').set(headers('author')).expect(200);
    }
  }
  await db.createUserBlock(author,users.blocked.userId);
  await db.createUserBlock(users.blocker.userId,author);
  await db.createUserBlock(author,users.mateBlocked.userId);
  await db.createUserBlock(users.mateBlocker.userId,author);
  clearUserBlockCacheForTesting();
},180000);

// Posting starts work that carries on after the response, such as alerts. Let it finish.
afterAll(()=>new Promise(done=>setTimeout(done,1000)));

it.each(matrix)('%s sees exactly their markers',async(role,open,closed)=>{
  const feed = await read(role,'/api/feed').expect(200);
  const row = await read(role,'/api/stories').expect(200);
  const member = !['blog','stranger'].includes(role);
  for (const n of [0,1]) {
    const expected = n ? closed : open;
    const prefix = 'Marker'+n;
    expect(markers(feed.text,prefix+'text')).toEqual(expected);
    expect(markers(row.text,prefix+'story')).toEqual(expected);
    for (const response of [feed,row]) {
      expect(response.text).not.toContain(listId);
      expect(response.text).not.toContain(users.author.userId);
      if (!member) expect(response.text).not.toContain(trips[n]);
    }
    const base = '/api/trips/'+trips[n]+'/blog';
    // Bookings and costs are for people with the trip, and a block never hides them.
    const bookings = await read(role,'/api/lodgings').query({tripId:trips[n]});
    const traveler = ['mate','leaver','mateBlocked','mateBlocker'].includes(role);
    if (traveler) expect(bookings.text).toContain(prefix+'booking');
    if (!member) {
      expect(bookings.text).not.toContain(prefix+'booking');
      for (const url of ['/api/trips/'+trips[n],'/api/transfers?tripId='+trips[n],'/api/activities?tripId='+trips[n],'/api/expenses?tripId='+trips[n],
        base+'/media',base+'/search?q='+prefix,base+'/comments?dayDate='+date(0),base+'/maps',base+'/recap',base+'/days/'+date(0)+'/facts']) {
        const refused = await read(role,url);
        // Lists of plans answer with nothing; everything else is refused.
        expect([url,refused.status >= 400 || refused.text === '[]']).toEqual([url,true]);
      }
      await read(role,base).expect(403);
      continue; // Trip-only endpoints require membership even for a public blog.
    }
    const page = await read(role,base).expect(200);
    const media = await read(role,base+'/media').expect(200);
    expect(markers(page.text,prefix+'text')).toEqual(expected);
    for (const type of ['photo','story']) expect(markers(media.text,prefix+type)).toEqual(expected);
    expect(page.text).not.toContain(listId);
    expect(media.text).not.toContain(listId);
    const search = await read(role,base+'/search').query({q:prefix}).expect(200);
    expect(all.filter(i=>search.text.includes(items[n][i]))).toEqual(expected);
    for (const i of all) {
      const thread = await read(role,base+'/comments').query({dayDate:date(i-3)}).expect(200);
      expect(thread.text.includes(prefix+'reply'+i)).toBe(expected.includes(i));
      await read(role,base+'/item/'+items[n][i]+'/reactions').expect(expected.includes(i)?200:404);
      await read(role,base+'/comments/'+comments[n][i]+'/replies').expect(expected.includes(i)?200:404);
      // Day facts and maps are worked out from these photos and nothing else.
      const onMap = await loadVisibleDayMedia(trips[n],date(i-3),await resolveBlogViewer(trips[n],users[role].userId));
      expect(onMap.some(photo=>photo.id===photos[n][i])).toBe(expected.includes(i));
    }
    await read(role,base+'/maps').expect(200);
    // The counts under each post are sent only with posts this person can see.
    const engaged = page.body.days.flatMap((day:any)=>day.items).filter((item:any)=>item.engagement?.commentCount).map((item:any)=>item.id);
    expect(items[n].map((id,i)=>engaged.includes(id)?i:-1).filter(i=>i>=0)).toEqual(expected);
  }
  const profile = await read(role,'/api/people/'+handle).expect(/^(blocked|blocker|mateBlocked|mateBlocker)$/.test(role)?404:200);
  if (profile.status===200) expect(profile.body.trips).toHaveLength(1);
},90000);

it('shows an unposted AI draft to travelers only, and nowhere but its own address',async()=>{
  await db.setFeatureFlag('trip_blog_ai_drafts',true,null);
  clearFeatureFlagCacheForTesting();
  const now = new Date().toISOString();
  await changeDraft(trips[0],date(-1),()=>({...EMPTY_DRAFT_CONTENTS,tripId:trips[0],localDate:date(-1),state:'draft',requestedBy:users.author.userId,editedBy:null,itemId:null,
    version:1,leaseToken:null,leaseUntil:0,resumeState:'draft',errorCode:null,redrafts:0,purgeAt:null,createdAt:now,updatedAt:now,headline:'Marker0draft',body:'<p>Marker0draft</p>'}));
  const base = '/api/trips/'+trips[0]+'/blog';
  for (const role of roles) {
    const traveler = ['author','mate','leaver','mateBlocked','mateBlocker'].includes(role);
    const own = await read(role,base+'/ai-drafts');
    expect([role,own.status,own.text.includes('Marker0draft')]).toEqual([role,traveler?200:403,traveler]);
  }
  // The blog and its search answer from posted entries only, even for the traveler who drafted it.
  for (const url of ['/api/feed',base,base+'/media',base+'/search?q=Marker0draft']) expect([url,(await read('author',url).expect(200)).text.includes('Marker0draft<')]).toEqual([url,false]);
},90000);

it('keeps anonymous public pages separate from authenticated feed and Story requests',async()=>{
  const alias = await canonicalAlias(trips[0]);
  const page = await request(app).get('/public/blog/'+alias!.usernameSlug+'/'+alias!.tripSlug).expect(200);
  for (const kind of ['text','photo','story']) expect(markers(page.text,'Marker0'+kind)).toEqual([3]);
  for (const secret of ['Marker0booking','reply','Marker1',listId]) expect(page.text).not.toContain(secret);
  // The same page for everyone, whoever is signed in. A private blog has no page at all.
  for (const role of ['blog','stranger','blocked','blocker'] as const) {
    const signedIn = await read(role,'/public/blog/'+alias!.usernameSlug+'/'+alias!.tripSlug).expect(200);
    expect(markers(signedIn.text,'Marker0text')).toEqual([3]);
  }
  const maps = await request(app).get('/public/blog/'+alias!.usernameSlug+'/'+alias!.tripSlug+'/maps').expect(200);
  expect(maps.text).not.toContain(trips[0]);
  const hidden = await canonicalAlias(trips[1]);
  if (hidden) await request(app).get('/public/blog/'+hidden.usernameSlug+'/'+hidden.tripSlug).expect(404);
  // Following is refused either side of a block, even from the public page.
  for (const role of ['blocked','blocker'] as const) {
    const follow = await request(app).post('/api/account/blog-follows').set(headers(role)).send({handle});
    expect(follow.status).toBeGreaterThanOrEqual(400);
  }
  await request(app).get('/api/feed').expect(401);
  await request(app).get('/api/stories').expect(401);
});

it('writes one recap for followers, from posts every follower can see',async()=>{
  for (const n of [0,1]) {
    const [followers,travelers] = await Promise.all((['followers','travelers'] as const).map(async audience=>JSON.stringify(await blogRecapRepository().getRecapSource(trips[n],audience))));
    expect(all.filter(i=>followers.includes(photos[n][i]))).toEqual([1,3]);
    expect(all.filter(i=>travelers.includes(photos[n][i]))).toEqual(all);
  }
});

it('sends live updates to people shown the post, and to neither side of a block',async()=>{
  const present: Record<string,Role[]> = {travelers:['mate','mateBlocked','mateBlocker'],followers:['listed','plain','blocked','blocker']};
  const got = new Map<Role,string[]>();
  const connect = (role:Role) => ({data:{user:{id:users[role].userId,role:'user'},sessionIssuedAtMs:Date.now()+1000,sessionExpiresAtMs:Date.now()+600000},
    emit:(_event:string,payload:unknown)=>{ got.set(role,[...(got.get(role) ?? []),JSON.stringify(payload)]); }, leave:async()=>undefined, disconnect:()=>undefined});
  const io = {in:(room:string)=>({fetchSockets:async()=>(present[room.split(':').pop()!] ?? []).map(connect)})};
  const spy = jest.spyOn(socket,'getIo').mockReturnValue(io as any);
  try {
    for (const i of all) {
      const sent = await request(app).post('/api/trips/'+trips[0]+'/blog/item/'+items[0][i]+'/comments').set(headers('author')).set('Idempotency-Key',randomUUID()).send({body:'Live'+i}).expect(201);
      comments[0].push(sent.body.comment?.id ?? sent.body.id);
    }
    for (let tries=0;tries<50 && !got.get('mate')?.some(text=>text.includes('Live3'));tries++) await new Promise(done=>setTimeout(done,50));
    await new Promise(done=>setTimeout(done,300));
  } finally { spy.mockRestore(); }
  const live = (role:Role) => all.filter(i=>(got.get(role) ?? []).some(text=>text.includes('Live'+i)));
  expect(live('mate')).toEqual(all);
  expect(live('listed')).toEqual([1,2,3]);
  expect(live('plain')).toEqual([1,3]);
  for (const role of ['mateBlocked','mateBlocker','blocked','blocker'] as const) expect(live(role)).toEqual([]);
},60000);

it('makes no new photo link for either side of a block',async()=>{
  // The one delay: a link already given out works until it runs out, at most an hour (stories.test.ts).
  mockReadUrl.mockClear();
  await read('mate','/api/feed').expect(200);
  expect(mockReadUrl).toHaveBeenCalled();
  mockReadUrl.mockClear();
  await read('mateBlocked','/api/stories').expect(200);
  await read('mateBlocked','/api/feed').expect(200);
  expect(mockReadUrl).not.toHaveBeenCalled();
});

it('rechecks an alert after a remote block, including external channels and inbox open',async()=>{
  const userId = users.listed.userId, actor = users.mate.userId;
  const id = await notificationRepository().createNotificationWithOutbox({userId,actorUserId:actor,tripId:trips[0],category:'blog_mention',
    title:'PrivateAlert',body:'SecretMessage',deepLink:'trip/'+trips[0]+'/blog?comment='+comments[0][2]}, ['push','email']);
  expect((await read('listed','/api/notifications').expect(200)).text).toContain('SecretMessage');
  await db.createUserBlock(actor,userId);
  expect((await getBlockedUserIds(userId)).has(actor)).toBe(false);
  expect(await deliverPush({notificationId:id})).toBe(false);
  expect(await deliverEmail({notificationId:id})).toBe(false);
  const leased = await notificationRepository().claimOutboxBatch('matrix',50,60);
  const jobs = leased.filter(job => (job.notificationId ?? job.notification_id) === id);
  expect(jobs).toHaveLength(2);
  for (const job of jobs) await notificationRepository().updateOutboxState(job.id,'suppressed',{leaseOwner:'matrix'});
  expect((await read('listed','/api/notifications').expect(200)).text).not.toContain('SecretMessage');
  await read('listed','/api/notifications/'+id+'/open').expect(404);
  expect(require('../src/mailer').sendNotificationEmail).not.toHaveBeenCalled();
  expect(require('../src/apis/expoPushApi').sendExpoPushNotifications).not.toHaveBeenCalled();
});

const expireStory = (id:string, at:string) => isFirebase() ? firestore().collection('stories').doc(id).update({expiresAt:at})
  : sql('UPDATE stories SET expires_at=$2 WHERE id=$1',[id,at]);
const seen = async(role:Role) => ({
  feed: markers((await read(role,'/api/feed').expect(200)).text,'Marker0text'),
  row: markers((await read(role,'/api/stories').expect(200)).text,'Marker0story'),
});
const blogOf = async(role:Role) => {
  const [page,media] = [await read(role,'/api/trips/'+trips[0]+'/blog').expect(200),await read(role,'/api/trips/'+trips[0]+'/blog/media').expect(200)];
  return {text:markers(page.text,'Marker0text'),photo:markers(media.text,'Marker0photo'),story:markers(media.text,'Marker0story')};
};
const alertFor = async(role:Role, extra:object) => notificationRepository().createNotificationWithOutbox({userId:users[role].userId,actorUserId:users.author.userId,tripId:trips[0],
  title:'Alert',body:'QueuedText',...extra} as any,['email']);
const inbox = async(role:Role) => (await read(role,'/api/notifications').expect(200)).text;
const mail = () => require('../src/mailer').sendNotificationEmail as jest.Mock;

// Each change starts from pages that were just read, so anything kept in memory is warm.
describe('after access changes',()=>{
  it('sends a queued alert only while its post can still be seen',async()=>{
    for (const role of ['listed','plain'] as const) await notificationRepository().updatePreferences(users[role].userId,
      ['blog_comment','blog_photos_added'].map(category=>({category,inApp:true,push:false,email:true})));
    // The author's own comments, added in the live-update test, one for each audience.
    const queue = (role:Role,i:number) => alertFor(role,{category:'blog_comment',deepLink:'trip/'+trips[0]+'/blog?comment='+comments[0][4+i]});
    mail().mockClear();
    const allowed = await queue('listed',2);
    expect(await deliverEmail({notificationId:allowed})).toBe(true);
    expect(mail()).toHaveBeenCalledTimes(1);
    expect((await read('listed','/api/notifications/'+allowed+'/open').expect(200)).body.page).toBe('blog');

    mail().mockClear();
    const audience = (i:number,body:object) => request(app).put('/api/trips/'+trips[0]+'/blog/items/'+items[0][i]+'/audience').set(headers('author')).send(body).expect(200);
    const narrowed = await queue('plain',1);
    expect(await inbox('plain')).toContain('QueuedText');
    await audience(1,{audience:'travelers'});
    expect(await deliverEmail({notificationId:narrowed})).toBe(false);
    expect(await inbox('plain')).not.toContain('QueuedText');
    await read('plain','/api/notifications/'+narrowed+'/open').expect(404);
    await audience(1,{audience:'followers'});

    const hidden = await queue('plain',3);
    const admin = {userId:users.mate.userId};
    await resolveReportedTarget(admin,{targetKind:'comment',targetId:comments[0][7],tripId:trips[0],action:'hide',reason:'test'});
    expect(await deliverEmail({notificationId:hidden})).toBe(false);
    await read('plain','/api/notifications/'+hidden+'/open').expect(404);

    const photo = await alertFor('plain',{category:'blog_photos_added',payload:{photoAssetIds:[photos[0][3]]}});
    await resolveReportedTarget(admin,{targetKind:'asset',targetId:photos[0][3],tripId:trips[0],action:'hide',reason:'test'});
    expect(await deliverEmail({notificationId:photo})).toBe(false);
    expect((await blogOf('plain')).photo).toEqual([1]);
    const alias = await canonicalAlias(trips[0]);
    const pub = await request(app).get('/public/blog/'+alias!.usernameSlug+'/'+alias!.tripSlug).expect(200);
    expect([markers(pub.text,'Marker0photo'),markers(pub.text,'Marker0story')]).toEqual([[],[3]]);
    expect(JSON.stringify(await blogRecapRepository().getRecapSource(trips[0],'followers'))).not.toContain(photos[0][3]);
    await resolveReportedTarget(admin,{targetKind:'asset',targetId:photos[0][3],tripId:trips[0],action:'restore',reason:'test'});
    expect((await blogOf('plain')).photo).toEqual([1,3]);
    expect(mail()).not.toHaveBeenCalled();
    // The worker records what it held back, so it is neither counted as sent nor tried again.
    await drainNotificationOutbox();
    const state = isFirebase() ? (await firestore().collection('notification_outbox').where('notificationId','==',hidden).get()).docs[0].data().state
      : (await sql('SELECT state FROM notification_outbox WHERE notification_id=$1',[hidden])).rows[0].state;
    expect(state).toBe('suppressed');
  },60000);

  it('sends the daily summary only while the feed is on and a day in it can be seen',async()=>{
    await notificationRepository().updatePreferences(users.plain.userId,[{category:'feed_digest',inApp:true,push:false,email:true}]);
    const summary = (role:Role,count:number) => notificationRepository().createNotificationWithOutbox({userId:users[role].userId,category:'feed_digest',title:'New',body:count+' new days',
      payload:{count,since:new Date(Date.now()-3600000).toISOString(),until:new Date(Date.now()+30000).toISOString()}} as any,['email']);
    const {countNewFollowedDays} = require('../src/services/homeFeedService') as typeof import('../src/services/homeFeedService');
    const count = (role:Role) => countNewFollowedDays(users[role].userId,new Date(Date.now()-3600000).toISOString(),new Date(Date.now()+30000).toISOString());
    // Two trips, two of the four days each; a blog follower gets the one public day; a blocked person none.
    expect([await count('plain'),await count('listed'),await count('blog'),await count('blocked'),await count('mate')]).toEqual([4,6,1,0,0]);
    mail().mockClear();
    // One of the days it counted is gone by now. That is no reason to drop the rest.
    expect(await deliverEmail({notificationId:await summary('plain',5)})).toBe(true);
    expect(mail()).toHaveBeenCalledTimes(1);
    await notificationRepository().updatePreferences(users.blocked.userId,[{category:'feed_digest',inApp:true,push:false,email:true}]);
    expect(await deliverEmail({notificationId:await summary('blocked',2)})).toBe(false);
    const late = await summary('plain',4);
    await db.setFeatureFlag('home_feed',false,null); clearFeatureFlagCacheForTesting();
    try {
      expect(await deliverEmail({notificationId:late})).toBe(false);
      expect(await inbox('plain')).not.toContain('4 new days');
    } finally { await db.setFeatureFlag('home_feed',true,null); clearFeatureFlagCacheForTesting(); }
    expect(mail()).toHaveBeenCalledTimes(1);
  },60000);

  it('follows a removal from a list',async()=>{
    expect(await seen('listed')).toEqual({feed:[1,2,3],row:[1,2,3]});
    await request(app).delete('/api/account/audience-lists/'+listId+'/people/'+users.listed.userId).set(headers('author')).expect(204);
    expect(await seen('listed')).toEqual({feed:[1,3],row:[1,3]});
    expect(await blogOf('listed')).toEqual({text:[1,3],photo:[1,3],story:[1,3]});
  },30000);

  it('hides a Story and its kept photo on an admin\'s say, before and after it ends',async()=>{
    const admin = {userId:users.mate.userId};
    const target = {targetKind:'story' as const,targetId:stories[0][3],reason:'test'};
    const check = async(row:number[],kept:number[]) => {
      expect((await seen('plain')).row).toEqual(row);
      expect((await seen('blog')).row).toEqual(row.filter(i=>i===3));
      expect((await blogOf('plain')).story).toEqual(kept);
      const alias = await canonicalAlias(trips[0]);
      expect(markers((await request(app).get('/public/blog/'+alias!.usernameSlug+'/'+alias!.tripSlug).expect(200)).text,'Marker0story')).toEqual(kept.filter(i=>i===3));
    };
    await check([1,3],[1,3]);
    await resolveReportedTarget(admin,{...target,action:'hide'});
    await check([1],[1]);
    await resolveReportedTarget(admin,{...target,action:'restore'});
    // It ends: gone from the row at once, before any clean-up runs, while the kept photo stays.
    await expireStory(stories[0][3],new Date(Date.now()-1000).toISOString());
    await check([1],[1,3]);
    const {runStoryExpiryJob} = require('../src/services/storyService') as typeof import('../src/services/storyService');
    await runStoryExpiryJob();
    await resolveReportedTarget(admin,{...target,action:'hide'});
    await check([1],[1]);
    await resolveReportedTarget(admin,{...target,action:'restore'});
    await check([1],[1,3]);
  },60000);

  it('follows an opt-out, an unfollow, and leaving the trip',async()=>{
    expect((await seen('blog')).feed).toEqual([3]);
    const choose = (choice:object) => request(app).patch('/api/trips/'+trips[0]+'/blog/publication/privacy').set(headers('mate')).send(choice).expect(200);
    await choose({optOut:true});
    expect(await seen('blog')).toEqual({feed:[],row:[]});
    expect((await read('blog','/api/people/'+handle).expect(200)).body.trips).toHaveLength(0);
    expect((await seen('plain')).feed).toEqual([1,3]);
    await choose({optOut:false,optIn:true});
    await synchronizeBlogVisibility(trips[0]);
    expect((await seen('blog')).feed).toEqual([3]);
    await request(app).delete('/api/account/blog-follows/'+handle).set(headers('blog')).expect(res=>expect(res.status).toBeLessThan(300));
    expect(await seen('blog')).toEqual({feed:[],row:[]});

    expect((await seen('leaver')).feed).toEqual(all);
    await request(app).delete('/api/account/trips/'+trips[0]+'/members/'+leaverMemberId).set(headers('author')).expect(res=>expect(res.status).toBeLessThan(300));
    expect(await seen('leaver')).toEqual({feed:[],row:[]});
    await read('leaver','/api/trips/'+trips[0]+'/blog').expect(403);

    const alert = await alertFor('plain',{category:'blog_comment',deepLink:'trip/'+trips[0]+'/blog?comment='+comments[0][5]});
    await request(app).delete('/api/trips/'+trips[0]+'/follow').set(headers('plain')).expect(res=>expect(res.status).toBeLessThan(300));
    expect(await seen('plain')).toEqual({feed:[],row:[]});
    expect(await deliverEmail({notificationId:alert})).toBe(false);
    await read('plain','/api/notifications/'+alert+'/open').expect(403);
  },60000);

  it('applies a block at once here, and within 30 seconds on another server',async()=>{
    // A second copy of the block service, with its own memory, over the same database.
    let other!: typeof import('../src/services/userBlockService');
    jest.isolateModules(()=>{
      jest.doMock('../src/db',()=>db);
      other = require('../src/services/userBlockService');
    });
    jest.dontMock('../src/db');
    const mate = users.mate.userId, author = users.author.userId;
    expect((await seen('mate')).feed).toEqual(all);
    expect((await other.getBlockedUserIds(mate)).has(author)).toBe(false);
    const start = Date.now();
    await request(app).post('/api/safety/blocks').set(headers('mate')).send({userId:author}).expect(201);
    expect(await seen('mate')).toEqual({feed:[],row:[]});
    expect(await blogOf('mate')).toEqual({text:[],photo:[],story:[]});
    expect((await read('mate','/api/lodgings').query({tripId:trips[0]}).expect(200)).text).toContain('Marker0booking');
    const clock = jest.spyOn(Date,'now');
    try {
      clock.mockReturnValue(start+20000);
      expect((await other.getBlockedUserIds(mate)).has(author)).toBe(false);
      clock.mockReturnValue(start+30001);
      expect((await other.getBlockedUserIds(mate)).has(author)).toBe(true);
    } finally { clock.mockRestore(); }
    // The other way round: the author blocks a follower whose pages were just read.
    expect((await seen('listed')).feed).toEqual([1,3]);
    await request(app).post('/api/safety/blocks').set(headers('author')).send({userId:users.listed.userId}).expect(201);
    expect(await seen('listed')).toEqual({feed:[],row:[]});
    // Blocking a Trip Follower of your own trip also ends the follow, so the blog itself is refused.
    await read('listed','/api/trips/'+trips[0]+'/blog').expect(403);
  },60000);
});
