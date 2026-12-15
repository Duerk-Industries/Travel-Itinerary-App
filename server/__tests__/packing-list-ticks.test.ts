import request from 'supertest';
import { app } from '../src/app';
import {
  closePool,
  createTripWithGroupAndMembers,
  getPackingListV2,
  initDb,
  replaceUserPackingPreferencesV2,
  setFeatureFlag,
  syncPackingPresetCatalogV2,
  updatePackingPresetV2,
} from '../src/db';
import { parsePackingPresetDirectory } from '../src/services/packingListCatalogService';
import { cleanupTestUsersByEmail, registerAndLoginWebUser, seedTiersForTest } from './helpers';

// Runs on pg-mem and on Firestore (npm run test:firestore), so it only uses the db facade.
describe('packing list checkmarks', () => {
  const owner = { email: 'packing-ticks-owner@example.com', firstName: 'Tick', lastName: 'Owner', password: 'testtest' };
  const personalItem = { category: 'Personal', label: 'Lucky travel coin' };
  let ownerId = '';
  let token = '';
  let tripId = '';
  let travelerId = '';

  const find = async (label: string) => {
    const list = await getPackingListV2(ownerId, tripId);
    const item = list.groups.flatMap((group) => group.items).find((candidate) => candidate.label === label);
    if (!item) throw new Error(`Missing packing item ${label}`);
    return item;
  };
  const tick = (itemId: string) => request(app)
    .patch(`/api/trips/${tripId}/packing-list/checks`)
    .set('Authorization', `Bearer ${token}`)
    .send({ itemId, travelerId, packed: true });

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    await closePool();
    await initDb();
    await syncPackingPresetCatalogV2(parsePackingPresetDirectory());
    await seedTiersForTest();
    await cleanupTestUsersByEmail([owner.email]);
    const login = await registerAndLoginWebUser(owner);
    ownerId = login.userId;
    token = login.token;
    await setFeatureFlag('packing_lists_v2', true, null);
    await replaceUserPackingPreferencesV2(ownerId, ['general'], [personalItem]);
    tripId = (await createTripWithGroupAndMembers({ ownerId, tripName: 'Tick trip', members: [] })).trip.id;
    travelerId = (await getPackingListV2(ownerId, tripId)).travelers.find((traveler) => traveler.userId === ownerId)!.id;
  });

  afterAll(async () => {
    await closePool();
  });

  it('keeps ticks on preset and personal items when both lists are rewritten', async () => {
    const general = parsePackingPresetDirectory().find((preset) => preset.key === 'general')!;
    const presetLabel = general.items[0].label;
    await tick((await find(presetLabel)).id).expect(204);
    await tick((await find(personalItem.label)).id).expect(204);

    // A server restart re-syncs the catalog, and saving the profile rewrites the personal list.
    await syncPackingPresetCatalogV2(parsePackingPresetDirectory());
    await replaceUserPackingPreferencesV2(ownerId, ['general'], [personalItem, { category: 'Personal', label: 'Second item' }]);

    expect((await find(presetLabel)).packedBy).toContain(travelerId);
    expect((await find(personalItem.label)).packedBy).toContain(travelerId);
  });

  it('accepts a tick on an item added to a preset after the catalog was read, and rejects unknown ids', async () => {
    await updatePackingPresetV2('beach', { items: [{ category: 'Beach', label: 'Brand new beach thing' }] });
    await request(app)
      .post(`/api/trips/${tripId}/packing-list/presets`)
      .set('Authorization', `Bearer ${token}`)
      .send({ presetKey: 'beach' })
      .expect(200);

    await tick((await find('Brand new beach thing')).id).expect(204);
    expect((await find('Brand new beach thing')).packedBy).toContain(travelerId);
    await tick('no-such-item').expect(400);
  });

  it('sends each preset by name only, without the duplicate item list', async () => {
    const { body } = await request(app)
      .get(`/api/trips/${tripId}/packing-list`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(body.items).toBeUndefined();
    expect(body.presets.length).toBeGreaterThan(0);
    expect(body.presets.every((preset: any) => preset.key && preset.label && preset.items === undefined)).toBe(true);
    expect(body.groups.flatMap((group: any) => group.items).some((item: any) => item.label === personalItem.label)).toBe(true);
    expect(body.sources.some((source: any) => source.label === "Tick Owner's list")).toBe(true);
  });
});
