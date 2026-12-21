import request from 'supertest';
import { randomUUID } from 'crypto';
import { app } from '../src/app';
import * as db from '../src/db';
import * as logger from '../src/logger';
import { registerAndLoginWebUser } from './helpers';

describe('trait privacy and validation (adapter parity)', () => {
  let owner: { token: string; userId: string };
  let other: { token: string; userId: string };
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  beforeAll(async () => {
    await db.initDb();
    const person = () => ({ email: `trait-review-${randomUUID()}@example.com`, firstName: 'Review', lastName: 'Test', password: 'SecretPass123!' });
    owner = await registerAndLoginWebUser(person());
    other = await registerAndLoginWebUser(person());
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => { await db.closePool(); });

  it('actually removes private notes when cleared and preserves omitted notes', async () => {
    const created = await request(app).post('/api/traits').set(auth(owner.token)).send({ name: '  Test interest  ', level: 3, notes: 'PRIVATE-NOTE' }).expect(201);
    expect(created.body.name).toBe('Test interest');
    await request(app).patch(`/api/traits/${created.body.id}`).set(auth(owner.token)).send({ level: 4 }).expect(200);
    expect((await db.listTraits(owner.userId)).find(row => row.id === created.body.id)?.notes).toBe('PRIVATE-NOTE');
    await request(app).patch(`/api/traits/${created.body.id}`).set(auth(owner.token)).send({ notes: null }).expect(200);
    expect((await db.listTraits(owner.userId)).find(row => row.id === created.body.id)?.notes).toBeNull();
  });

  it('hides other accounts traits behind the same not-found response as missing traits', async () => {
    const trait = await db.createTrait(owner.userId, 'Private interest', 3, 'PRIVATE');
    for (const id of [trait.id, randomUUID()]) {
      const patch = await request(app).patch(`/api/traits/${id}`).set(auth(other.token)).send({ notes: null }).expect(404);
      const deleted = await request(app).delete(`/api/traits/${id}`).set(auth(other.token)).expect(404);
      expect(patch.body).toEqual({ error: 'Trait not found' });
      expect(deleted.body).toEqual({ error: 'Trait not found' });
    }
    expect((await db.listTraits(owner.userId)).some(row => row.id === trait.id)).toBe(true);
  });

  it.each(['create', 'update', 'delete'] as const)('keeps unexpected %s failures out of responses and logs', async operation => {
    const log = jest.spyOn(logger, 'logError').mockImplementation(() => undefined);
    const error = new Error('PRIVATE-DATABASE-NOTE and private-email@example.com');
    let result;
    if (operation === 'create') {
      jest.spyOn(db, 'createTrait').mockRejectedValueOnce(error);
      result = await request(app).post('/api/traits').set(auth(owner.token)).send({ name: 'Valid interest' });
    } else if (operation === 'update') {
      jest.spyOn(db, 'updateTrait').mockRejectedValueOnce(error);
      result = await request(app).patch(`/api/traits/${randomUUID()}`).set(auth(owner.token)).send({ notes: null });
    } else {
      jest.spyOn(db, 'deleteTrait').mockRejectedValueOnce(error);
      result = await request(app).delete(`/api/traits/${randomUUID()}`).set(auth(owner.token));
    }
    expect(result.status).toBe(500);
    expect(result.body).toEqual({ error: `Unable to ${operation} trait` });
    expect(JSON.stringify(log.mock.calls)).not.toContain('PRIVATE-');
    expect(JSON.stringify(log.mock.calls)).not.toContain('private-email');
  });

  it.each([{ name: {} }, { name: '  ' }, { name: 'Valid', level: 6 }, { name: 'Valid', level: 'bad' }, { name: 'Valid', notes: {} }, { name: 'Valid', userId: 'somebody-else' }])('rejects invalid fields without passing them into storage: %j', async body => {
    const save = jest.spyOn(db, 'createTrait');
    await request(app).post('/api/traits').set(auth(owner.token)).send(body).expect(400);
    expect(save).not.toHaveBeenCalled();
  });
});
