import { getDb } from '../../db.firebase';
import type { A2aTaskRecord, AgentAuthStore, AgentGrant, AgentShareRequest, DirectApplyApproval, OAuthRecord, TripAgentSettings } from './agentAuthStoreTypes';

// One collection per oidc-provider model (Phase 0 record §0.3), so every query is single-field and
// needs no composite index. Document id = hashed model id.
export const oauthCollection = (model: string): string => `oauth_${model.toLowerCase()}`;
export const AGENT_GRANTS_COLLECTION = 'agent_grants';
export const AGENT_TRIP_SETTINGS_COLLECTION = 'agent_trip_settings';
export const AGENT_APPROVALS_COLLECTION = 'agent_direct_apply_approvals';
export const AGENT_SHARE_REQUESTS_COLLECTION = 'agent_share_requests';
export const A2A_TASKS_COLLECTION = 'a2a_tasks';

const col = (model: string) => getDb().collection(oauthCollection(model));
const grants = () => getDb().collection(AGENT_GRANTS_COLLECTION);

type StoredRecord = { payload: Record<string, unknown>; grantHash: string | null; uidHash: string | null; expiresAt: string | null; consumedAt: string | null; createdAt?: string };
const toRecord = (data: StoredRecord): OAuthRecord => ({ payload: data.payload, consumedAt: data.consumedAt ?? null });

const settingsCol = () => getDb().collection(AGENT_TRIP_SETTINGS_COLLECTION);
const approvalsCol = () => getDb().collection(AGENT_APPROVALS_COLLECTION);
const sharesCol = () => getDb().collection(AGENT_SHARE_REQUESTS_COLLECTION);
const tasksCol = () => getDb().collection(A2A_TASKS_COLLECTION);
type TaskDoc = Omit<A2aTaskRecord, 'task'> & { task: string };
const fromTaskDoc = (doc: TaskDoc): A2aTaskRecord => ({ ...doc, task: JSON.parse(doc.task) as Record<string, unknown> });
const approvalId = (tripId: string, grantId: string): string => `${tripId}_${grantId}`;

const deleteGrantApprovals = async (grantId: string): Promise<void> => {
  for (;;) {
    const page = await approvalsCol().where('grantId', '==', grantId).limit(200).get();
    if (page.empty) return;
    const batch = getDb().batch();
    page.docs.forEach(doc => batch.delete(doc.ref));
    await batch.commit();
  }
};

export const firebaseAgentAuthStore: AgentAuthStore = {
  async putA2aTask(record) {
    // The task is stored as a JSON string: the SDK's objects hold nested arrays and undefined fields Firestore refuses.
    await tasksCol().doc(record.id).set({ ...record, task: JSON.stringify(record.task) });
  },
  async getA2aTask(id) {
    const snap = await tasksCol().doc(id).get();
    return snap.exists ? fromTaskDoc(snap.data() as TaskDoc) : null;
  },
  async listA2aTasks(grantId, options) {
    if (options.contextId) {
      // Equality only: no composite index. Sorted here; a context holds few tasks.
      const snap = await tasksCol().where('grantId', '==', grantId).where('contextId', '==', options.contextId).limit(200).get();
      return snap.docs.map((doc) => fromTaskDoc(doc.data() as TaskDoc))
        .filter((record) => !options.before || record.updatedAt < options.before)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, options.limit);
    }
    let query = tasksCol().where('grantId', '==', grantId).orderBy('updatedAt', 'desc');
    if (options.before) query = query.where('updatedAt', '<', options.before);
    const snap = await query.limit(options.limit).get();
    return snap.docs.map((doc) => fromTaskDoc(doc.data() as TaskDoc));
  },
  async listA2aTasksByContext(contextId, limit) {
    const snap = await tasksCol().where('contextId', '==', contextId).limit(limit).get();
    return snap.docs.map((doc) => fromTaskDoc(doc.data() as TaskDoc));
  },
  async listA2aTasksForUser(userId, limit) {
    const snap = await tasksCol().where('userId', '==', userId).limit(Math.max(limit, 200)).get();
    return snap.docs
      .map((doc) => fromTaskDoc(doc.data() as TaskDoc))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit);
  },
  async pruneA2aTasks(now, limit) {
    const snap = await tasksCol().where('expiresAt', '<', now).limit(limit).get();
    const batch = getDb().batch();
    snap.docs.forEach((doc) => batch.delete(doc.ref));
    if (snap.size) await batch.commit();
    return snap.size;
  },
  async deleteA2aTasksForUser(userId) {
    const snap = await tasksCol().where('userId', '==', userId).get();
    const batch = getDb().batch();
    snap.docs.forEach((doc) => batch.delete(doc.ref));
    if (snap.size) await batch.commit();
    return snap.size;
  },
  async getTripAgentSettings(tripId) {
    const snap = await settingsCol().doc(tripId).get();
    return snap.exists ? (snap.data() as TripAgentSettings) : null;
  },
  async setTripAgentSettings(settings) {
    await settingsCol().doc(settings.tripId).set(settings);
  },
  async putDirectApplyApproval(approval: DirectApplyApproval) {
    await approvalsCol().doc(approvalId(approval.tripId, approval.grantId)).set({ ...approval, revokedAt: null });
  },
  async getDirectApplyApproval(tripId, grantId) {
    const snap = await approvalsCol().doc(approvalId(tripId, grantId)).get();
    return snap.exists ? (snap.data() as DirectApplyApproval) : null;
  },
  async listDirectApplyApprovals(tripId) {
    const snap = await approvalsCol().where('tripId', '==', tripId).get();
    return snap.docs.map((doc) => doc.data() as DirectApplyApproval);
  },
  async revokeDirectApplyApproval(tripId, grantId, at) {
    const ref = approvalsCol().doc(approvalId(tripId, grantId));
    return getDb().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists || (snap.data() as DirectApplyApproval).revokedAt) return false;
      tx.update(ref, { revokedAt: at });
      return true;
    });
  },
  async createShareRequest(request) {
    await sharesCol().doc(request.id).create(request);
  },
  async getShareRequest(id) {
    const snap = await sharesCol().doc(id).get();
    return snap.exists ? (snap.data() as AgentShareRequest) : null;
  },
  async findOpenShareRequest(tripId, requestHash, now) {
    const snap = await sharesCol().where('tripId', '==', tripId).where('requestHash', '==', requestHash).get();
    const open = snap.docs.map((doc) => doc.data() as AgentShareRequest).filter((r) => r.status === 'pending' && r.expiresAt > now);
    return open.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
  },
  async listShareRequestsForTrip(tripId, limit) {
    const snap = await sharesCol().where('tripId', '==', tripId).orderBy('createdAt', 'desc').limit(limit).get();
    return snap.docs.map((doc) => doc.data() as AgentShareRequest);
  },
  async listShareRequestsForUser(userId, limit) {
    const snap = await sharesCol().where('requestedBy', '==', userId).limit(Math.max(limit, 200)).get();
    return snap.docs
      .map((doc) => doc.data() as AgentShareRequest)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  },
  async updateShareRequestIf(id, expected, patch) {
    const ref = sharesCol().doc(id);
    return getDb().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return null;
      const current = snap.data() as AgentShareRequest;
      if (!expected.includes(current.status)) return null;
      const next = { ...current, ...patch };
      tx.set(ref, next);
      return next;
    });
  },
  async pruneShareRequests(before, limit) {
    const snap = await sharesCol().where('createdAt', '<', before).limit(limit).get();
    const batch = getDb().batch();
    snap.docs.forEach((doc) => batch.delete(doc.ref));
    if (snap.size) await batch.commit();
    return snap.size;
  },
  async deleteShareRequestsForUser(userId) {
    const snap = await sharesCol().where('requestedBy', '==', userId).get();
    const batch = getDb().batch();
    snap.docs.forEach((doc) => batch.delete(doc.ref));
    if (snap.size) await batch.commit();
    return snap.size;
  },
  async upsertOAuthRecord(model, idHash, payload, expiresAt, index) {
    const ref = col(model).doc(idHash);
    await getDb().runTransaction(async (tx) => {
      const existing = await tx.get(ref);
      const prev = existing.exists ? (existing.data() as StoredRecord) : null;
      const consumedAt = prev?.consumedAt ?? null;
      const createdAt = prev?.createdAt ?? new Date().toISOString();
      const doc: StoredRecord = { payload, grantHash: index.grantHash ?? null, uidHash: index.uidHash ?? null, expiresAt, consumedAt, createdAt };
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
  async pruneUnusedOAuthClients(before, limit) {
    const cap = Math.min(Math.max(limit, 1), 200);
    let deleted = 0;
    let query = col('Client').where('createdAt', '<', before).orderBy('createdAt', 'asc').limit(200);
    for (let page = 0; page < 10 && deleted < cap; page += 1) {
      const snap = await query.get();
      if (snap.empty) break;
      for (const doc of snap.docs) {
        if (deleted >= cap) break;
        const record = doc.data() as StoredRecord;
        const clientId = typeof record.payload?.client_id === 'string' ? record.payload.client_id : null;
        if (clientId) {
          const grantSnap = await grants().where('clientId', '==', clientId).get();
          if (grantSnap.docs.some((g) => !(g.data() as AgentGrant).revokedAt)) continue;
        }
        await doc.ref.delete();
        deleted += 1;
      }
      if (snap.size < 200) break;
      query = col('Client').where('createdAt', '<', before).orderBy('createdAt', 'asc').startAfter(snap.docs[snap.docs.length - 1]).limit(200);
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
    const result: AgentGrant[] = [];
    const query = grants().where('userId', '==', userId).orderBy('createdAt', 'desc').limit(200);
    let page = await query.get();
    for (;;) {
      result.push(...page.docs.map(doc => doc.data() as AgentGrant));
      if (page.size < 200) return result;
      page = await query.startAfter(page.docs[page.size - 1]).get();
    }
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
  async pruneRevokedAgentGrants(before, limit) {
    const page = await grants().where('revokedAt', '>', '').where('revokedAt', '<', before)
      .orderBy('revokedAt', 'asc').limit(Math.min(Math.max(limit, 1), 200)).get();
    for (const doc of page.docs) {
      await deleteGrantApprovals(doc.id);
      await doc.ref.delete();
    }
    return page.size;
  },
  async touchAgentGrant(id, at) {
    const ref = grants().doc(id);
    const snap = await ref.get();
    if (snap.exists) await ref.update({ lastUsedAt: at });
  },
  async setAgentGrantScope(id, scope, allowed) {
    const ref = grants().doc(id);
    return getDb().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const grant = snap.exists ? (snap.data() as AgentGrant) : null;
      if (!grant || grant.revokedAt) return null;
      const scopes = [...grant.scopes.filter((held) => held !== scope), ...(allowed ? [scope] : [])];
      tx.update(ref, { scopes });
      return { ...grant, scopes };
    });
  },
  async deleteAgentGrantsForUser(userId) {
    const snap = await grants().where('userId', '==', userId).get();
    for (const doc of snap.docs) {
      await deleteGrantApprovals(doc.id);
      await doc.ref.delete();
    }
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
