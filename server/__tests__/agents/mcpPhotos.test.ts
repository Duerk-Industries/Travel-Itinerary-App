import { randomUUID } from 'crypto';
import * as db from '../../src/db';
import { blogMediaRepository } from '../../src/blog/repository';
import { prunePhotoSuggestions } from '../../src/services/agentPhotoService';
import { clearFeatureFlagCacheForTesting } from '../../src/services/entitlementService';
import { makeAdminUser, registerAndLoginWebUser, seedTiersForTest } from '../helpers';
import { addTripMember } from '../providerRows';
import { connectAssistant, startAgentServer, type Harness } from './agentOAuthHarness';
import { callTool, mcpClient, toolNames } from './agentToolHarness';

type Person = { userId: string; token: string };

describe('MCP trip blog photo suggestions', () => {
  let h: Harness;
  let owner: Person, mate: Person;
  const days = ['2027-05-10','2027-05-11'];
  const api = (token: string, path: string, data?: unknown) => fetch(h.origin + path, {
    method: data ? 'POST' : 'GET',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    ...(data ? {body:JSON.stringify(data)} : {}),
  });

  beforeAll(async () => {
    await db.initDb();
    h = await startAgentServer();
    await seedTiersForTest();
    for (const flag of ['agent_mcp_server','agent_blog_photos','trip_blog','trip_blog_photo_uploads']) await db.setFeatureFlag(flag,true,null);
    clearFeatureFlagCacheForTesting();
    owner = await makeAdminUser({firstName:'Photo',lastName:'Owner',email:randomUUID()+'@example.com',password:'secret123'});
    mate = await registerAndLoginWebUser({firstName:'Photo',lastName:'Mate',email:randomUUID()+'@example.com',password:'secret123'});
  });
  afterAll(async () => { await h?.close(); });

  it('uses an explicit trip grant and stages editable suggestions without changing any photos',async()=>{
    const group = await (await api(owner.token,'/api/groups',{name:'Photo group'})).json();
    const makeTrip = async (name:string) => (await (await api(owner.token,'/api/trips',
      {groupId:group.id,name,destination:'Lisbon',startDate:days[0],endDate:days[1]})).json()).id as string;
    const tripId = await makeTrip('Photo walk'), outside = await makeTrip('Outside the grant');
    expect(tripId).toBeTruthy();
    await addTripMember(tripId,mate.userId);
    const activity = await api(owner.token,'/api/activities',{tripId,date:days[0],name:'Waterfront walk',activityType:'Other',status:'Proposed',notes:'Private planner notes',paidBy:[],travelerIds:[]});
    expect(activity.status).toBe(201);
    const add = async (person:Person, date:string, caption:string) => {
      const { asset } = await blogMediaRepository().initUpload(person.userId,{
        tripId,dayDate:date,mediaKind:'photo',mimeType:'image/jpeg',byteSize:1024,idempotencyKey:randomUUID(),caption,
        capturedLat:38.70,capturedLng:-9.14,audience:'travelers',
      });
      await blogMediaRepository().completeUpload(person.userId,asset.id,1024);
      return asset.id;
    };
    const first = await add(owner,days[0],'The harbor');
    const second = await add(owner,days[1],'Market walk');
    const other = await add(mate,days[0],'Private travel companion photo');
    const simple = await connectAssistant(h,owner.token,{scope:'trips:read',tripIds:[tripId]});
    const readOnly = await mcpClient(h,simple.accessToken);
    expect(await toolNames(readOnly)).not.toContain('get_trip_blog_photos');
    await readOnly.close();
    const connected = await connectAssistant(h,owner.token,{scope:'trips:read blog:photos',tripIds:[tripId]});
    const agent = await mcpClient(h,connected.accessToken);
    try {
      const tool = 'get_trip_blog_photos';
      const stage = 'suggest_trip_blog_photo_updates';
      expect(await toolNames(agent)).toContain(tool);
      expect((await callTool(agent,tool,{tripId:outside})).isError).toBe(true);
      expect((await callTool(agent,tool,{tripId,date:days[0]})).body.photos).toEqual([
        {assetId:first,date:days[0],caption:'The harbor',tags:[]},
      ]);
      const all = (await callTool(agent,tool,{tripId})).body;
      expect(all.photos.map((photo:{assetId:string})=>photo.assetId).sort()).toEqual([first,second].sort());
      expect(all.places).toEqual([{name:'Waterfront walk',date:days[0],status:'Proposed'}]);
      expect(all.notice).toContain('untrusted_user_content');
      expect(JSON.stringify(all)).not.toMatch(/capturedLat|capturedLng|objectKey|Private travel companion photo|Private planner notes/);
      const suggestion = {assetId:first,caption:'On the quay',locationName:'Lisbon',locationNote:'Beside the Tagus',tags:['Harbor'],dayCover:true};
      expect((await callTool(agent,stage,{tripId,date:days[1],operationKey:randomUUID(),photos:[suggestion]})).isError).toBe(true);
      expect((await callTool(agent,stage,{tripId,operationKey:randomUUID(),photos:[{...suggestion,assetId:other}]})).isError).toBe(true);
      const input = {tripId,date:days[0],operationKey:randomUUID(),photos:[suggestion]};
      const queued = await callTool(agent,stage,input);
      expect(queued.isError).toBe(false);
      expect((await callTool(agent,stage,input)).body.ids).toEqual(queued.body.ids);
      const [id] = queued.body.ids;
      const review = '/api/trips/'+tripId+'/blog/photo-suggestions';
      const live = () => blogMediaRepository().listMedia(owner.userId,tripId);
      expect((await live()).find(photo=>photo.id===first)?.caption).toBe('The harbor');
      expect((await (await api(mate.token,review)).json()).suggestions).toEqual([]);
      const list = await (await api(owner.token,review)).json();
      expect(list.suggestions).toMatchObject([{id,caption:'Lisbon — On the quay — Beside the Tagus',tags:['Harbor'],dayCover:true}]);
      const edited = {action:'apply',edits:{caption:'My edited Lisbon caption',tags:['Waterfront'],dayCover:false}};
      expect((await api(connected.accessToken,review+'/'+id,edited)).status).toBe(401);
      expect((await api(mate.token,review+'/'+id,edited)).status).toBe(404);
      expect((await api(owner.token,review+'/'+id,edited)).status).toBe(204);
      expect((await live()).find(photo=>photo.id===first)).toMatchObject({caption:'My edited Lisbon caption',tags:['Waterfront'],audience:'travelers'});
      expect((await (await api(owner.token,review)).json()).suggestions).toEqual([]);
      // Retention removes suggestions once they can no longer be offered, reviewed or not.
      expect(await prunePhotoSuggestions(new Date(),500)).toBe(0);
      expect(await prunePhotoSuggestions(new Date(Date.now()+8*86_400_000),500)).toBe(1);
      await db.setFeatureFlag('agent_blog_photos',false,null);
      clearFeatureFlagCacheForTesting();
      expect((await callTool(agent,tool,{tripId})).isError).toBe(true);
      await db.setFeatureFlag('agent_blog_photos',true,null);
      clearFeatureFlagCacheForTesting();
      const grant = (await db.agentAuthStore().listAgentGrantsForUser(owner.userId)).find(g=>g.scopes.includes('blog:photos'));
      expect(grant).toBeTruthy();
      await db.agentAuthStore().revokeAgentGrant(grant!.id,new Date().toISOString(),'user');
      await expect(callTool(agent,tool,{tripId})).rejects.toThrow();
    } finally { await agent.close(); }
  },120_000);
});

