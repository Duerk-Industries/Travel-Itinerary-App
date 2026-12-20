/**
 * @jest-environment node
 */
/// <reference types="jest" />
/// <reference types="node" />

import net from 'net';
import { randomUUID } from 'crypto';
import { initializeApp as initializeClientApp, deleteApp as deleteClientApp, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  connectAuthEmulator,
  createUserWithEmailAndPassword,
  signOut,
  type Auth,
} from 'firebase/auth';
import {
  connectFirestoreEmulator,
  doc,
  getDoc,
  getFirestore as getClientFirestore,
  setDoc,
  type Firestore as ClientFirestore,
} from 'firebase/firestore';
import { initializeApp as initializeAdminApp, getApps, deleteApp as deleteAdminApp, cert, applicationDefault } from 'firebase-admin/app';
import { getFirestore as getAdminFirestore, type Firestore as AdminFirestore } from 'firebase-admin/firestore';

jest.setTimeout(60000);

const PROJECT_ID = process.env.GCLOUD_PROJECT_ID || 'firestore-rules-test';
const FIRESTORE_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';

const canConnect = async (host: string, port: number, timeoutMs = 1500): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = new net.Socket();
    const finish = (ok: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, host);
  });

const expectDenied = async (promise: Promise<unknown>) => {
  await expect(promise).rejects.toMatchObject({ code: expect.stringMatching(/permission-denied/i) });
};

type ClientContext = {
  app: FirebaseApp;
  auth: Auth;
  db: ClientFirestore;
  uid: string;
  email: string;
};

const clientApps: FirebaseApp[] = [];

const createAuthedClient = async (label: string): Promise<ClientContext> => {
  const email = `${label}-${randomUUID()}@example.com`;
  const password = 'testtest';
  const app = initializeClientApp(
    {
      apiKey: 'demo-api-key',
      authDomain: `${PROJECT_ID}.firebaseapp.com`,
      projectId: PROJECT_ID,
    },
    `rules-${label}-${randomUUID()}`
  );
  clientApps.push(app);
  const auth = getAuth(app);
  connectAuthEmulator(auth, `http://${AUTH_HOST}`, { disableWarnings: true });
  const db = getClientFirestore(app);
  const [firestoreEmulatorHost, firestorePortRaw] = FIRESTORE_HOST.split(':');
  connectFirestoreEmulator(db, firestoreEmulatorHost, Number(firestorePortRaw || 8080));
  const cred = await createUserWithEmailAndPassword(auth, email, password);
  return { app, auth, db, uid: cred.user.uid, email };
};

const createAnonClient = async (label: string): Promise<{ app: FirebaseApp; db: ClientFirestore }> => {
  const app = initializeClientApp(
    {
      apiKey: 'demo-api-key',
      authDomain: `${PROJECT_ID}.firebaseapp.com`,
      projectId: PROJECT_ID,
    },
    `rules-anon-${label}-${randomUUID()}`
  );
  clientApps.push(app);
  const db = getClientFirestore(app);
  const [firestoreEmulatorHost, firestorePortRaw] = FIRESTORE_HOST.split(':');
  connectFirestoreEmulator(db, firestoreEmulatorHost, Number(firestorePortRaw || 8080));
  return { app, db };
};

const adminApp = () => {
  const existing = getApps().find((app) => app.name === 'firestore-rules-admin');
  if (existing) return existing;
  process.env.FIRESTORE_EMULATOR_HOST = FIRESTORE_HOST;
  process.env.FIREBASE_AUTH_EMULATOR_HOST = AUTH_HOST;
  try {
    return initializeAdminApp({ projectId: PROJECT_ID }, 'firestore-rules-admin');
  } catch {
    return initializeAdminApp({ projectId: PROJECT_ID, credential: applicationDefault() }, 'firestore-rules-admin');
  }
};

const seedBaseDocuments = async (
  db: AdminFirestore,
  owner: ClientContext,
  other: ClientContext,
  outsider: ClientContext,
  follower: ClientContext,
  removed: ClientContext
) => {
  await Promise.all([
    db.collection('locations').doc('public-location').set({ name: 'Paris', sourceFile: 'seed.json' }),
    db.collection('airports').doc('BOS').set({ name: 'Boston Logan', city: 'Boston', country: 'US' }),
    db.collection('users').doc(owner.uid).set({ email: owner.email, firstName: 'Owner' }),
    db.collection('users').doc(other.uid).set({ email: other.email, firstName: 'Other' }),
    db.collection('users').doc(outsider.uid).set({ email: outsider.email, firstName: 'Outsider' }),
    db.collection('users').doc(follower.uid).set({ email: follower.email, firstName: 'Follower' }),
    db.collection('users').doc(removed.uid).set({ email: removed.email, firstName: 'Removed' }),
    db.collection('web_users').doc(owner.uid).set({ email: owner.email, preferredAirport: 'BOS' }),
    db.collection('web_users').doc(other.uid).set({ email: other.email, preferredAirport: 'JFK' }),
    db.collection('fellow_travelers').doc('traveler-1').set({ ownerId: owner.uid, name: 'Traveler One' }),
    db.collection('traits').doc('trait-1').set({ userId: owner.uid, name: 'Outdoorsy', level: 3 }),
    db.collection('user_demographics').doc(owner.uid).set({ age: 34, gender: 'female' }),
    db.collection('family_relationships').doc('rel-1').set({
      requesterId: owner.uid,
      relativeId: other.uid,
      status: 'pending',
    }),
    db.collection('groups').doc('group-1').set({ ownerId: owner.uid, name: 'Group One', createdAt: '2026-04-22T00:00:00.000Z' }),
    db.collection('group_access').doc(`group-1_${owner.uid}`).set({
      groupId: 'group-1',
      userId: owner.uid,
      role: 'owner',
      status: 'active',
      canRead: true,
      canWrite: true,
      canManageMembers: true,
    }),
    db.collection('group_access').doc(`group-1_${other.uid}`).set({
      groupId: 'group-1',
      userId: other.uid,
      role: 'member',
      status: 'active',
      canRead: true,
      canWrite: true,
      canManageMembers: false,
    }),
    db.collection('group_members').doc('gm-owner').set({
      groupId: 'group-1',
      userId: owner.uid,
      removedAt: null,
    }),
    db.collection('group_members').doc('gm-other').set({
      groupId: 'group-1',
      userId: other.uid,
      removedAt: null,
    }),
    db.collection('group_members').doc('gm-removed').set({
      groupId: 'group-1',
      userId: removed.uid,
      removedAt: null,
    }),
    db.collection('group_invites').doc('invite-1').set({
      groupId: 'group-1',
      inviteeUserId: other.uid,
      inviteeEmail: other.email,
      status: 'pending',
    }),
    db.collection('trips').doc('trip-1').set({
      groupId: 'group-1',
      name: 'Owner Trip',
      createdAt: '2026-04-22T00:00:00.000Z',
    }),
    db.collection('expenses').doc('expense-1').set({ tripId: 'trip-1', notes: 'Private financial note', amount: 123 }),
    db.collection('lodgings').doc('lodging-1').set({ tripId: 'trip-1', notes: 'Private booking note' }),
    db.collection('car_rentals').doc('rental-1').set({ tripId: 'trip-1', reference: 'Private booking reference' }),
    db.collection('tours').doc('tour-1').set({ tripId: 'trip-1', reference: 'Private activity booking' }),
    db.collection('flights').doc('flight-1').set({
      tripId: 'trip-1',
      createdAt: '2026-04-22T00:00:00.000Z',
    }),
    db.collection('trip_access').doc(`trip-1_${owner.uid}`).set({
      tripId: 'trip-1',
      groupId: 'group-1',
      userId: owner.uid,
      role: 'owner',
      status: 'active',
      canRead: true,
      canWrite: true,
    }),
    db.collection('trip_access').doc(`trip-1_${other.uid}`).set({
      tripId: 'trip-1',
      groupId: 'group-1',
      userId: other.uid,
      role: 'member',
      status: 'active',
      canRead: true,
      canWrite: true,
    }),
    db.collection('trip_access').doc(`trip-1_${follower.uid}`).set({
      tripId: 'trip-1',
      groupId: 'group-1',
      userId: follower.uid,
      role: 'follower',
      status: 'active',
      canRead: true,
      canWrite: false,
    }),
    db.collection('trip_followers').doc('tf-1').set({
      tripId: 'trip-1',
      followerUserId: follower.uid,
      role: 'follower',
      createdAt: '2026-04-22T00:00:00.000Z',
    }),
    db.collection('follow_codes').doc('FOLLOW1').set({
      tripId: 'trip-1',
      code: 'FOLLOW1',
      status: 'active',
      createdBy: owner.uid,
      createdAt: '2026-04-22T00:00:00.000Z',
    }),
    db.collection('trip_share_invites').doc('tsi-1').set({
      tripId: 'trip-1',
      groupId: 'group-1',
      inviterId: owner.uid,
      inviteeUserId: other.uid,
      inviteeEmail: other.email,
      role: 'member',
      status: 'pending',
      createdAt: '2026-04-22T00:00:00.000Z',
      updatedAt: '2026-04-22T00:00:00.000Z',
    }),
    db.collection('trip_activity').doc('activity-1').set({
      tripId: 'trip-1',
      actorUserId: owner.uid,
      type: 'trip_updated',
      title: 'Trip updated',
      summary: 'Trip details changed',
      createdAt: '2026-04-22T00:00:00.000Z',
    }),
    db.collection('trip_comments').doc('comment-1').set({
      tripId: 'trip-1',
      actorUserId: owner.uid,
      body: 'Looks great',
      createdAt: '2026-04-22T00:00:00.000Z',
    }),
    db.collection('trip_payments').doc('payment-1').set({
      tripId: 'trip-1',
      groupId: 'group-1',
      recordedBy: owner.uid,
      payerId: 'gm-owner',
      receiverId: 'gm-other',
      amountCents: 1200,
      paymentDate: '2026-04-22',
      createdAt: '2026-04-22T00:00:00.000Z',
    }),
    db.collection('flight_shares').doc('share-1').set({
      flightId: 'flight-1',
      userId: other.uid,
      createdAt: '2026-04-22T00:00:00.000Z',
    }),
    db.collection('trip_removals').doc('tr-1').set({
      tripId: 'trip-1',
      userId: removed.uid,
      createdAt: '2026-04-22T00:00:00.000Z',
    }),
    db.collection('audit_log').doc('audit-1').set({
      actorUserId: owner.uid,
      createdAt: '2026-04-22T00:00:00.000Z',
    }),
    db.collection('provider_connections').doc('conn-1').set({
      userId: owner.uid,
      provider: 'gmail',
      encryptedAccessToken: 'ciphertext',
      encryptedRefreshToken: 'ciphertext',
    }),
    db.collection('group_invites').doc('invite-email-only').set({
      groupId: 'group-1',
      inviteeUserId: null,
      inviteeEmail: outsider.email,
      status: 'pending',
    }),
  ]);
};

describe('firestore security rules', () => {
  let emulatorReady = false;
  let db: AdminFirestore;
  let owner: ClientContext;
  let other: ClientContext;
  let outsider: ClientContext;
  let follower: ClientContext;
  let removed: ClientContext;

  beforeAll(async () => {
    const [firestoreHost, firestorePortRaw] = FIRESTORE_HOST.split(':');
    const [authHost, authPortRaw] = AUTH_HOST.split(':');
    const firestoreReady = await canConnect(firestoreHost, Number(firestorePortRaw || 8080));
    const authReady = await canConnect(authHost, Number(authPortRaw || 9099));
    emulatorReady = firestoreReady && authReady;
    if (!emulatorReady) {
      console.warn(`[TEST][firestore-rules] emulators not reachable at firestore=${FIRESTORE_HOST} auth=${AUTH_HOST}`);
      return;
    }

    db = getAdminFirestore(adminApp());
    owner = await createAuthedClient('owner');
    other = await createAuthedClient('other');
    outsider = await createAuthedClient('outsider');
    follower = await createAuthedClient('follower');
    removed = await createAuthedClient('removed');
    await seedBaseDocuments(db, owner, other, outsider, follower, removed);
  });

  afterAll(async () => {
    await Promise.all(
      clientApps.map(async (app) => {
        try {
          await signOut(getAuth(app));
        } catch {}
        await deleteClientApp(app).catch(() => undefined);
      })
    );
    const admin = getApps().find((app) => app.name === 'firestore-rules-admin');
    if (admin) {
      await deleteAdminApp(admin).catch(() => undefined);
    }
  });

  it('allows public reads of locations and denies public writes', async () => {
    if (!emulatorReady) return;
    const anon = await createAnonClient('public');
    await expect(getDoc(doc(anon.db, 'locations', 'public-location'))).resolves.toMatchObject({ exists: expect.any(Function) });
    await expectDenied(setDoc(doc(anon.db, 'locations', 'public-write'), { name: 'Blocked' }));
  });

  it('allows public reads of airport reference data and denies writes', async () => {
    if (!emulatorReady) return;
    const anon = await createAnonClient('airports');
    await expect(getDoc(doc(anon.db, 'airports', 'BOS'))).resolves.toMatchObject({ id: 'BOS' });
    await expectDenied(setDoc(doc(anon.db, 'airports', 'JFK'), { name: 'Blocked' }));
  });

  it('allows users to read only their own profile documents and denies web_users', async () => {
    if (!emulatorReady) return;
    await expect(getDoc(doc(owner.db, 'users', owner.uid))).resolves.toMatchObject({ id: owner.uid });
    await expectDenied(getDoc(doc(owner.db, 'web_users', owner.uid)));
    await expectDenied(getDoc(doc(other.db, 'users', owner.uid)));
    await expectDenied(getDoc(doc(other.db, 'web_users', owner.uid)));
  });

  it('allows owner-scoped personal documents and blocks outsiders', async () => {
    if (!emulatorReady) return;
    await expect(getDoc(doc(owner.db, 'fellow_travelers', 'traveler-1'))).resolves.toMatchObject({ id: 'traveler-1' });
    await expect(getDoc(doc(owner.db, 'traits', 'trait-1'))).resolves.toMatchObject({ id: 'trait-1' });
    await expect(getDoc(doc(owner.db, 'user_demographics', owner.uid))).resolves.toMatchObject({ id: owner.uid });
    await expectDenied(getDoc(doc(other.db, 'fellow_travelers', 'traveler-1')));
    await expectDenied(getDoc(doc(other.db, 'traits', 'trait-1')));
    await expectDenied(getDoc(doc(other.db, 'user_demographics', owner.uid)));
  });

  it('allows family relationship reads only to the involved users', async () => {
    if (!emulatorReady) return;
    await expect(getDoc(doc(owner.db, 'family_relationships', 'rel-1'))).resolves.toMatchObject({ id: 'rel-1' });
    await expect(getDoc(doc(other.db, 'family_relationships', 'rel-1'))).resolves.toMatchObject({ id: 'rel-1' });
    await expectDenied(getDoc(doc(outsider.db, 'family_relationships', 'rel-1')));
  });

  it('allows owner and member group reads through group_access', async () => {
    if (!emulatorReady) return;
    await expect(getDoc(doc(owner.db, 'groups', 'group-1'))).resolves.toMatchObject({ id: 'group-1' });
    await expect(getDoc(doc(other.db, 'groups', 'group-1'))).resolves.toMatchObject({ id: 'group-1' });
    await expectDenied(getDoc(doc(outsider.db, 'groups', 'group-1')));
  });

  it('allows owner and member trip reads through trip_access', async () => {
    if (!emulatorReady) return;
    await expect(getDoc(doc(owner.db, 'trips', 'trip-1'))).resolves.toMatchObject({ id: 'trip-1' });
    await expect(getDoc(doc(owner.db, 'flights', 'flight-1'))).resolves.toMatchObject({ id: 'flight-1' });
    for (const client of [owner, other]) {
      for (const [collection, id] of [['expenses', 'expense-1'], ['lodgings', 'lodging-1'], ['car_rentals', 'rental-1'], ['tours', 'tour-1']]) {
        await expect(getDoc(doc(client.db, collection, id))).resolves.toMatchObject({ id });
      }
    }
    await expect(getDoc(doc(owner.db, 'trip_activity', 'activity-1'))).resolves.toMatchObject({ id: 'activity-1' });
    await expect(getDoc(doc(owner.db, 'trip_comments', 'comment-1'))).resolves.toMatchObject({ id: 'comment-1' });
    await expect(getDoc(doc(owner.db, 'trip_payments', 'payment-1'))).resolves.toMatchObject({ id: 'payment-1' });
    await expect(getDoc(doc(owner.db, 'follow_codes', 'FOLLOW1'))).resolves.toMatchObject({ id: 'FOLLOW1' });
    await expect(getDoc(doc(owner.db, 'trip_share_invites', 'tsi-1'))).resolves.toMatchObject({ id: 'tsi-1' });
    await expect(getDoc(doc(other.db, 'trips', 'trip-1'))).resolves.toMatchObject({ id: 'trip-1' });
    await expect(getDoc(doc(other.db, 'flights', 'flight-1'))).resolves.toMatchObject({ id: 'flight-1' });
    await expect(getDoc(doc(other.db, 'trip_activity', 'activity-1'))).resolves.toMatchObject({ id: 'activity-1' });
    await expect(getDoc(doc(other.db, 'trip_comments', 'comment-1'))).resolves.toMatchObject({ id: 'comment-1' });
    await expect(getDoc(doc(other.db, 'trip_payments', 'payment-1'))).resolves.toMatchObject({ id: 'payment-1' });
    await expect(getDoc(doc(other.db, 'trip_share_invites', 'tsi-1'))).resolves.toMatchObject({ id: 'tsi-1' });
    await expectDenied(getDoc(doc(other.db, 'follow_codes', 'FOLLOW1')));
  });

  it('allows follower read-only access through trip_access', async () => {
    if (!emulatorReady) return;
    await expect(getDoc(doc(follower.db, 'trips', 'trip-1'))).resolves.toMatchObject({ id: 'trip-1' });
    await expectDenied(getDoc(doc(follower.db, 'flights', 'flight-1')));
    await expect(getDoc(doc(follower.db, 'trip_activity', 'activity-1'))).resolves.toMatchObject({ id: 'activity-1' });
    await expect(getDoc(doc(follower.db, 'trip_comments', 'comment-1'))).resolves.toMatchObject({ id: 'comment-1' });
    await expectDenied(getDoc(doc(follower.db, 'trip_payments', 'payment-1')));
    for (const [collection, id] of [['expenses', 'expense-1'], ['lodgings', 'lodging-1'], ['car_rentals', 'rental-1'], ['tours', 'tour-1']]) {
      await expectDenied(getDoc(doc(follower.db, collection, id)));
    }
    await expectDenied(setDoc(doc(follower.db, 'trips', 'trip-1'), { name: 'blocked overwrite' }));
    await expectDenied(getDoc(doc(follower.db, 'follow_codes', 'FOLLOW1')));
    await expectDenied(getDoc(doc(follower.db, 'trip_share_invites', 'tsi-1')));
  });

  it('denies removed users and outsiders when no active trip_access grant exists', async () => {
    if (!emulatorReady) return;
    await expectDenied(getDoc(doc(removed.db, 'trips', 'trip-1')));
    await expectDenied(getDoc(doc(outsider.db, 'trips', 'trip-1')));
    await expectDenied(getDoc(doc(outsider.db, 'flights', 'flight-1')));
    await expectDenied(getDoc(doc(outsider.db, 'trip_activity', 'activity-1')));
    await expectDenied(getDoc(doc(outsider.db, 'trip_comments', 'comment-1')));
    await expectDenied(getDoc(doc(outsider.db, 'trip_payments', 'payment-1')));
    await expectDenied(getDoc(doc(outsider.db, 'trip_share_invites', 'tsi-1')));
    await expectDenied(getDoc(doc(outsider.db, 'follow_codes', 'FOLLOW1')));
  });

  it('allows users to read only their own membership and invite records', async () => {
    if (!emulatorReady) return;
    await expect(getDoc(doc(other.db, 'group_members', 'gm-other'))).resolves.toMatchObject({ id: 'gm-other' });
    await expect(getDoc(doc(other.db, 'group_invites', 'invite-1'))).resolves.toMatchObject({ id: 'invite-1' });
    await expectDenied(getDoc(doc(outsider.db, 'group_members', 'gm-other')));
    await expectDenied(getDoc(doc(outsider.db, 'group_invites', 'invite-1')));
  });

  it('allows users to read only their own group_access record', async () => {
    if (!emulatorReady) return;
    await expect(getDoc(doc(other.db, 'group_access', `group-1_${other.uid}`))).resolves.toMatchObject({ id: `group-1_${other.uid}` });
    await expectDenied(getDoc(doc(outsider.db, 'group_access', `group-1_${other.uid}`)));
  });

  it('allows users to read only their own trip_access record', async () => {
    if (!emulatorReady) return;
    await expect(getDoc(doc(other.db, 'trip_access', `trip-1_${other.uid}`))).resolves.toMatchObject({ id: `trip-1_${other.uid}` });
    await expectDenied(getDoc(doc(outsider.db, 'trip_access', `trip-1_${other.uid}`)));
  });

  it('denies direct access to audit, credential, and system collections', async () => {
    if (!emulatorReady) return;
    await expectDenied(getDoc(doc(owner.db, 'audit_log', 'audit-1')));
    await expectDenied(getDoc(doc(owner.db, 'provider_connections', 'conn-1')));
    await expectDenied(getDoc(doc(outsider.db, 'group_invites', 'invite-email-only')));
    await expect(getDoc(doc(other.db, 'flight_shares', 'share-1'))).resolves.toMatchObject({ id: 'share-1' });
    await expectDenied(getDoc(doc(owner.db, 'flight_shares', 'share-1')));
    await expectDenied(getDoc(doc(owner.db, 'email_verifications', 'verification-1')));
    await expectDenied(getDoc(doc(owner.db, 'user_email_verifications', 'verification-1')));
    await expectDenied(getDoc(doc(owner.db, 'password_resets', owner.uid)));
    await expectDenied(setDoc(doc(owner.db, 'trips', 'trip-2'), { groupId: 'group-1', name: 'Direct write' }));
  });
});
