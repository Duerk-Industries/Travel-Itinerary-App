import { getDb } from '../../db.firebase';
import type { AgentAuthStore, AgentGrant, OAuthRecord } from './agentAuthStoreTypes';

// One collection per oidc-provider model (Phase 0 record §0.3), so every query is single-field and
// needs no composite index. Document id = hashed model id.
export const oauthCollection = (model: string): string => `oauth_${model.toLowerCase()}`;
export const AGENT_GRANTS_COLLECTION = 'agent_grants';

const col = (model: string) => getDb().collection(oauthCollection(model));
const grants = () => getDb().collection(AGENT_GRANTS_COLLECTION);

type StoredRecord = { payload: Record<string, unknown>; grantHash: string | null; uidHash: string | null; expiresAt: string | null; consumedAt: string | null };
const toRecord = (data: StoredRecord): OAuthRecord => ({ payload: data.payload, consumedAt: data.consumedAt ?? null });

export const firebaseAgentAuthStore: AgentAuthStore = {
  async upsertOAuthRecord(model, idHash, payload, expiresAt, index) {
    const ref = col(model).doc(idHash);
    await getDb().runTransaction(async (tx) => {
      const existing = await tx.get(ref);
      const consumedAt = existing.exists ? ((existing.data() as StoredRecord).consumedAt ?? null) : null;
      const doc: StoredRecord = { payload, grantHash: index.grantHash ?? null, uidHash: index.uidHash ?? null, expiresAt, consumedAt };
      tx.set(ref, doc);
    });
  },
  async findOAuthRecord(model, idHash) {
    const snap = await col(model).doc(idHash).get();
    return snap.exists ? toRecord(snap.data() as StoredRecord) : null;
  },
  async findOAuthRecordByUid(model, uidHash) {
    const snap = await col(model).where('uidHash', '==', uidHash).limit(1).get();
    return snap.empty ? null : toRecord(snap.docs[0].data() as StoredRecord);
  },
  async consumeOAuthRecord(model, idHash, at) {
    const ref = col(model).doc(idHash);
    return getDb().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists || (snap.data() as StoredRecord).consumedAt) return false;
      tx.update(ref, { consumedAt: at });
      return true;
    });
  },
  async destroyOAuthRecord(model, idHash) {
    await col(model).doc(idHash).delete();
  },
  async revokeOAuthRecordsByGrant(model, grantHash) {
    let deleted = 0;
    for (;;) {
      const snap = await col(model).where('grantHash', '==', grantHash).limit(200).get();
      if (snap.empty) return deleted;
      const batch = getDb().batch();
      snap.docs.forEach((doc) => batch.delete(doc.ref));
      await batch.commit();
      deleted += snap.size;
    }
  },
  async pruneExpiredOAuthRecords(models, before, limit) {
    let deleted = 0;
    for (const model of models) {
      if (deleted >= limit) break;
      const snap = await col(model).where('expiresAt', '<', before).limit(limit - deleted).get();
      if (snap.empty) continue;
      const batch = getDb().batch();
      snap.docs.forEach((doc) => batch.delete(doc.ref));
      await batch.commit();
      deleted += snap.size;
    }
    return deleted;
  },

  async putAgentGrant(grant) {
    await grants().doc(grant.id).set(grant);
  },
  async getAgentGrant(id) {
    const snap = await grants().doc(id).get();
    return snap.exists ? (snap.data() as AgentGrant) : null;
  },
  async listAgentGrantsForUser(userId) {
    const snap = await grants().where('userId', '==', userId).orderBy('createdAt', 'desc').limit(200).get();
    return snap.docs.map((doc) => doc.data() as AgentGrant);
  },
  async revokeAgentGrant(id, at, reason) {
    const ref = grants().doc(id);
    return getDb().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return null;
      const current = snap.data() as AgentGrant;
      if (current.revokedAt) return current;
      const next: AgentGrant = { ...current, revokedAt: at, revokedReason: reason };
      tx.set(ref, next);
      return next;
    });
  },
  async touchAgentGrant(id, at) {
    const ref = grants().doc(id);
    const snap = await ref.get();
    if (snap.exists) await ref.update({ lastUsedAt: at });
  },
  async deleteAgentGrantsForUser(userId) {
    const snap = await grants().where('userId', '==', userId).get();
    await Promise.all(snap.docs.map((doc) => doc.ref.delete()));
    return snap.size;
  },
  async removeTripFromUserGrants(userId, tripId) {
    let changed = 0;
    const snap = await grants().where('userId', '==', userId).get();
    for (const doc of snap.docs) {
      const grant = doc.data() as AgentGrant;
      if (!grant.tripIds.includes(tripId)) continue;
      await doc.ref.update({ tripIds: grant.tripIds.filter((id) => id !== tripId) });
      changed += 1;
    }
    return changed;
  },
  async addTripToGrant(grantId, tripId) {
    const ref = grants().doc(grantId);
    return getDb().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return false;
      const grant = snap.data() as AgentGrant;
      if (grant.revokedAt || grant.allTrips) return false;
      if (!grant.tripIds.includes(tripId)) tx.update(ref, { tripIds: [...grant.tripIds, tripId] });
      return true;
    });
  },
};
