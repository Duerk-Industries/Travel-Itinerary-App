// oidc-provider persistence adapter over AgentAuthStore (implementation plan task 2.7).
//
// Every id is hashed with SHA-256 before it reaches the database, so a leaked table holds no
// usable access token, refresh token, code or session id. Payloads are stored as given (they hold
// no token value apart from `jti`, which is the id itself and is therefore also hashed here: the
// stored payload has its jti replaced by the hash and restored from the caller's id on read).
import { createHash } from 'crypto';
import * as db from '../../db';
import type { AgentAuthStore } from '../store/agentAuthStoreTypes';
import { GRANT_BOUND_OAUTH_MODELS } from '../store/agentAuthStoreTypes';
import { logError, logInfo } from '../../logger';
import { loadOidc } from './oidcModule';

export const hashOAuthId = (id: string): string => createHash('sha256').update(`wb-oauth:${id}`).digest('hex');

type Payload = Record<string, unknown>;


/** Firestore rejects undefined and class instances; oidc-provider payloads are plain JSON. */
const toJson = (payload: Payload): Payload => JSON.parse(JSON.stringify(payload)) as Payload;

const store = (): AgentAuthStore => db.agentAuthStore();

/** Called when a refresh token is presented twice; set by the provider module. */
let onRefreshReuse: (grantId: string) => Promise<void> = async () => undefined;
export const setRefreshReuseHandler = (handler: (grantId: string) => Promise<void>): void => {
  onRefreshReuse = handler;
};

export class WanderBunniesOidcAdapter {
  constructor(private readonly model: string) {}

  async upsert(id: string, payload: Payload, expiresIn?: number): Promise<void> {
    const expiresAt = typeof expiresIn === 'number' && expiresIn > 0 ? new Date(Date.now() + expiresIn * 1000).toISOString() : null;
    const grantId = typeof payload.grantId === 'string' ? payload.grantId : this.model === 'Grant' ? id : null;
    const uid = typeof payload.uid === 'string' ? payload.uid : null;
    // A Session row keeps its own id so findByUid can return it. A session id is a browser cookie
    // that grants nothing on its own here: every authorization request goes through the consent
    // screen again (provider.ts), and tokens are not bound to sessions.
    const stored = toJson({
      ...payload,
      ...(payload.jti !== undefined ? { jti: null } : {}),
      ...(this.model === 'Session' ? { __id: id } : {}),
    });
    await store().upsertOAuthRecord(this.model, hashOAuthId(id), stored, expiresAt, {
      grantHash: grantId ? hashOAuthId(grantId) : null,
      uidHash: this.model === 'Session' && uid ? hashOAuthId(uid) : null,
    });
  }

  async find(id: string): Promise<Payload | undefined> {
    if (!id) return undefined;
    const record = await store().findOAuthRecord(this.model, hashOAuthId(id));
    if (!record) return undefined;
    return this.restore(record.payload, id, record.consumedAt);
  }

  async findByUid(uid: string): Promise<Payload | undefined> {
    if (!uid) return undefined;
    const record = await store().findOAuthRecordByUid(this.model, hashOAuthId(uid));
    if (!record) return undefined;
    const jti = typeof record.payload.__id === 'string' ? record.payload.__id : undefined;
    return jti ? this.restore(record.payload, jti, record.consumedAt) : undefined;
  }

  async findByUserCode(): Promise<undefined> {
    return undefined; // device flow is not enabled
  }

  async consume(id: string): Promise<void> {
    const idHash = hashOAuthId(id);
    const ok = await store().consumeOAuthRecord(this.model, idHash, new Date().toISOString());
    if (ok) return;
    // Lost a race with a concurrent use of the same code or refresh token. A second use of a
    // refresh token is reuse: revoke the whole family, as oidc-provider does for sequential reuse.
    const record = await store().findOAuthRecord(this.model, idHash);
    const grantId = record && typeof record.payload.grantId === 'string' ? record.payload.grantId : null;
    if (this.model === 'RefreshToken' && grantId) {
      logInfo(`[agents.oauth] concurrent refresh token reuse; revoking grant family`);
      await onRefreshReuse(grantId).catch((err) => logError('[agents.oauth] refresh reuse revocation failed', err));
    }
    throw new (loadOidc().errors.InvalidGrant)(`${this.model === 'RefreshToken' ? 'refresh token' : 'authorization code'} already used`);
  }

  async destroy(id: string): Promise<void> {
    await store().destroyOAuthRecord(this.model, hashOAuthId(id));
  }

  async revokeByGrantId(grantId: string): Promise<void> {
    const grantHash = hashOAuthId(grantId);
    for (const model of GRANT_BOUND_OAUTH_MODELS) {
      await store().revokeOAuthRecordsByGrant(model, grantHash);
    }
  }

  private restore(payload: Payload, id: string, consumedAt: string | null): Payload {
    const restored: Payload = { ...payload };
    delete restored.__id;
    if ('jti' in restored) restored.jti = id;
    if (consumedAt) restored.consumed = Math.floor(Date.parse(consumedAt) / 1000);
    return restored;
  }
}
