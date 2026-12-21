import request from 'supertest';
import { io as connectSocket, type Socket as ClientSocket } from 'socket.io-client';
import * as db from '../src/db';
import { verifyCurrentToken } from '../src/auth';
import { createSocketServer } from '../src/socket';
import { CLIENT_EVENTS, SERVER_EVENTS } from '../src/socket/messaging';
import { _reset as resetPresence } from '../src/socket/presenceManager';
import { emitToAuthorizedTripRoom } from '../src/socket/tripRoomAccess';
import { clearFeatureFlagCacheForTesting } from '../src/services/entitlementService';
import { makeAdminUser, registerAndLoginWebUser, loginWebUser, seedTiersForTest } from './helpers';
import { addTripMember, followTripAs, isFirebase, firestore, sql } from './providerRows';
import { connectAssistant, startAgentServer, type Harness } from './agents/agentOAuthHarness';

// Adapter parity: use normal test mode or test:firestore with a disposable demo project.
describe('security revocation boundaries', () => {
  let h: Harness;
  let io: ReturnType<typeof createSocketServer>;
  let owner: { token: string; userId: string };
  let tripId: string;
  let groupId: string;
  const clients: ClientSocket[] = [];
  const once = (socket: ClientSocket, event: string) => new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${event}`)), 4000);
    socket.once(event, value => { clearTimeout(timer); resolve(value); });
  });
  const api = (token: string) => ({ Authorization: `Bearer ${token}` });
  const person = (label: string) => ({ firstName: 'Test', lastName: label, email: `security-${label.replace(/\W+/g, '-')}-${Date.now()}@example.com`, password: 'SecretPass123!' });
  const socketFor = async (token: string) => {
    const socket = connectSocket(h.origin, { auth: { token }, transports: ['websocket'], reconnection: false });
    clients.push(socket);
    await once(socket, 'connect');
    const joined = once(socket, SERVER_EVENTS.MESSAGE_HISTORY);
    socket.emit(CLIENT_EVENTS.JOIN_TRIP, tripId);
    await joined;
    return socket;
  };

  beforeAll(async () => {
    await db.initDb();
    h = await startAgentServer();
    io = createSocketServer(h.server);
    await seedTiersForTest();
    owner = await makeAdminUser(person('owner'));
    const group = await request(h.app).post('/api/groups').set(api(owner.token)).send({ name: 'Security tests' }).expect(201);
    groupId = group.body.id;
    tripId = (await request(h.app).post('/api/trips').set(api(owner.token)).send({ groupId, name: 'Security trip', destination: 'Paris', startDate: '2099-04-12', endDate: '2099-04-14' }).expect(201)).body.id;
    await db.setFeatureFlag('agent_mcp_server', true, null);
    clearFeatureFlagCacheForTesting();
  });
  afterEach(() => { clients.splice(0).forEach(socket => socket.disconnect()); resetPresence(); });
  afterAll(async () => { await new Promise<void>(resolve => io.close(() => resolve())); resetPresence(); });

  it('rejects old admin sessions after demotion and gives a new ordinary session no admin access', async () => {
    const credentials = person('demoted');
    const former = await makeAdminUser(credentials);
    await request(h.app).patch(`/api/admin/users/${former.userId}/role`).set(api(owner.token)).send({ role: 'user', reason: 'Regression test' }).expect(200);
    const old = await request(h.app).get('/api/admin/features').set(api(former.token));
    expect([401, 403]).toContain(old.status);
    await expect(verifyCurrentToken(former.token)).rejects.toThrow();
    const fresh = await loginWebUser(credentials);
    await request(h.app).get('/api/admin/features').set(api(fresh.body.token)).expect(403);
  });

  it('rejects a session after its account has been deleted', async () => {
    const user = await registerAndLoginWebUser(person('deleted'));
    await db.deleteWebUserAndCleanup(user.userId);
    await request(h.app).get('/api/trips').set(api(user.token)).expect(401);
    await expect(verifyCurrentToken(user.token)).rejects.toThrow();
  });

  it('disconnects every device on removal and filters a stale subscription independently of eviction', async () => {
    const member = await registerAndLoginWebUser(person('removed'));
    await addTripMember(tripId, member.userId);
    const remaining = await socketFor(owner.token);
    const first = await socketFor(member.token);
    const second = await socketFor(member.token);
    const stopped = [once(first, 'disconnect'), once(second, 'disconnect')];
    const row = (await db.listGroupMembers(groupId, owner.userId)).find(entry => entry.userId === member.userId)!;
    await request(h.app).delete(`/api/groups/${groupId}/members/${row.id}`).set(api(owner.token)).expect(204);
    await Promise.all(stopped);
    expect(await db.ensureUserCanReadTrip(tripId, member.userId)).toBeNull();
    expect((await io.in(`trip:${tripId}`).fetchSockets()).some(socket => socket.data.user.id === member.userId)).toBe(false);
    const delivered = once(remaining, SERVER_EVENTS.NEW_MESSAGE);
    await emitToAuthorizedTripRoom(io, tripId, SERVER_EVENTS.NEW_MESSAGE, { body: 'For current members' });
    expect(await delivered).toEqual({ body: 'For current members' });
    // Simulates a delayed subscription on another replica, using the actual database access check.
    const stale = { data: { user: { id: member.userId }, sessionIssuedAtMs: Date.now(), sessionExpiresAtMs: Date.now() + 60_000 }, emit: jest.fn(), leave: jest.fn(), disconnect: jest.fn() };
    const remote = { in: () => ({ fetchSockets: async () => [stale] }) };
    await emitToAuthorizedTripRoom(remote as unknown as typeof io, tripId, SERVER_EVENTS.NEW_MESSAGE, { body: 'Private' });
    expect(stale.emit).not.toHaveBeenCalled();
    expect(stale.leave).toHaveBeenCalledWith(`trip:${tripId}`);
  });

  it.each(['unfollow', 'owner removal'])('disconnects a follower on %s', async mode => {
    const follower = await registerAndLoginWebUser(person(`follower-${mode}`));
    await followTripAs(tripId, follower.userId);
    const socket = await socketFor(follower.token);
    const stopped = once(socket, 'disconnect');
    const path = mode === 'unfollow' ? `/api/trips/${tripId}/follow` : `/api/trips/${tripId}/share/followers/${follower.userId}`;
    await request(h.app).delete(path).set(api(mode === 'unfollow' ? follower.token : owner.token)).expect(204);
    await stopped;
  });

  it.each(['expired', 'missing metadata'])('does not deliver private broadcasts to a session with %s', async kind => {
    const stale = {
      data: { user: { id: owner.userId, role: 'admin' }, ...(kind === 'expired' ? { sessionIssuedAtMs: Date.now(), sessionExpiresAtMs: Date.now() - 1 } : {}) },
      emit: jest.fn(), leave: jest.fn(), disconnect: jest.fn(),
    };
    const remote = { in: () => ({ fetchSockets: async () => [stale] }) };
    await emitToAuthorizedTripRoom(remote as unknown as typeof io, tripId, SERVER_EVENTS.NEW_MESSAGE, { body: 'Private' });
    expect(stale.emit).not.toHaveBeenCalled();
    expect(stale.disconnect).toHaveBeenCalledWith(true);
  });

  it('allows self-service disconnect through age/password setup gates while keeping other operations gated', async () => {
    const user = await registerAndLoginWebUser(person('onboarding'));
    await addTripMember(tripId, user.userId);
    const connection = await connectAssistant(h, user.token, { tripIds: [tripId] });
    const grant = (await db.agentAuthStore().listAgentGrantsForUser(user.userId)).find(entry => entry.clientId === connection.clientId)!;
    if (isFirebase()) await firestore().collection('web_users').doc(user.userId).update({ passwordSetupRequired: true });
    else await sql('UPDATE web_users SET password_setup_required = TRUE WHERE id = $1', [user.userId]);
    await db.setFeatureFlag('age_gate_enforcement', true, null);
    clearFeatureFlagCacheForTesting();
    try {
      await request(h.app).get('/api/agents/grants').set(api(user.token)).expect(200);
      await request(h.app).delete(`/api/agents/grants/${grant.id}`).set(api(owner.token)).expect(404);
      await request(h.app).delete(`/api/agents/grants/${grant.id}`).set(api(user.token)).expect(204);
      await request(h.app).get('/api/trips').set(api(user.token)).expect(403);
      await request(h.app).post('/api/agents/consent/nonexistent/approve').set(api(user.token)).send({ allTrips: true }).expect(403);
    } finally {
      await db.setFeatureFlag('age_gate_enforcement', false, null);
      clearFeatureFlagCacheForTesting();
    }
  });
});
