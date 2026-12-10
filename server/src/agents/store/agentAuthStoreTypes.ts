// Persistence for outside-assistant OAuth (implementation plan task 2.6). Two parts:
//
// - OAuth records: storage for oidc-provider's models. Callers pass ids already hashed
//   (oidcAdapter.ts hashes every id with SHA-256), so this layer never sees a raw token.
// - Agent grants: one per oidc-provider grant, holding the person's trip selection and revocation.

/** An oidc-provider model name, e.g. 'AccessToken', 'RefreshToken', 'Interaction'. */
export type OAuthModel = string;

export interface OAuthRecord {
  payload: Record<string, unknown>;
  consumedAt: string | null;
}

export interface OAuthRecordIndex {
  /** The oidc-provider grant the record belongs to (tokens and codes), for family revocation. */
  grantHash?: string | null;
  /** Hashed uid (sessions), for findByUid. */
  uidHash?: string | null;
}

export type AgentScope = 'trips:read' | 'trips:create' | 'itinerary:draft' | 'itinerary:apply' | 'feedback:read' | 'share:manage' | 'costs:read';

export interface AgentGrant {
  /** The oidc-provider grant id. */
  id: string;
  userId: string;
  clientId: string;
  /** Client name as the client registered it: a label, never a verified identity. */
  clientName: string | null;
  /** The one canonical resource (e.g. https://wander-bunnies.com/mcp) its tokens are bound to. */
  resource: string;
  scopes: AgentScope[];
  /** Trips the person selected. Ignored when allTrips is true. */
  tripIds: string[];
  /** Separate opt-in: every trip the person can access, now and later. */
  allTrips: boolean;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  revokedReason: 'user' | 'client' | 'replaced' | 'account_deleted' | 'refresh_reuse' | 'admin' | null;
}

export interface AgentAuthStore {
  // --- oidc-provider records (ids hashed by the caller) ---
  upsertOAuthRecord(model: OAuthModel, idHash: string, payload: Record<string, unknown>, expiresAt: string | null, index: OAuthRecordIndex): Promise<void>;
  findOAuthRecord(model: OAuthModel, idHash: string): Promise<OAuthRecord | null>;
  findOAuthRecordByUid(model: OAuthModel, uidHash: string): Promise<OAuthRecord | null>;
  /** Marks a record consumed only if it was not consumed yet. Returns false when it already was (or is missing). */
  consumeOAuthRecord(model: OAuthModel, idHash: string, at: string): Promise<boolean>;
  destroyOAuthRecord(model: OAuthModel, idHash: string): Promise<void>;
  /** Deletes every record of a model that belongs to a grant (token family revocation). */
  revokeOAuthRecordsByGrant(model: OAuthModel, grantHash: string): Promise<number>;
  /** Deletes records whose expiry passed. Returns how many were deleted (at most `limit`). */
  pruneExpiredOAuthRecords(models: OAuthModel[], before: string, limit: number): Promise<number>;

  // --- agent grants ---
  /** Creates or replaces the grant row for an oidc-provider grant id. */
  putAgentGrant(grant: AgentGrant): Promise<void>;
  getAgentGrant(id: string): Promise<AgentGrant | null>;
  listAgentGrantsForUser(userId: string): Promise<AgentGrant[]>;
  /** Marks a grant revoked if it is not already. Returns the grant as stored after the change. */
  revokeAgentGrant(id: string, at: string, reason: NonNullable<AgentGrant['revokedReason']>): Promise<AgentGrant | null>;
  touchAgentGrant(id: string, at: string): Promise<void>;
  /** Deletes every grant row of a person (account erasure; Firestore has no cascade). */
  deleteAgentGrantsForUser(userId: string): Promise<number>;
  /** Removes one trip from every grant of a person (they left or were removed from it). */
  removeTripFromUserGrants(userId: string, tripId: string): Promise<number>;
  /** Adds a trip to one grant's selection (a trip that grant created). A no-op for an all-trips or revoked grant. */
  addTripToGrant(grantId: string, tripId: string): Promise<boolean>;
}

/** The oidc-provider models whose records are pruned after they expire. */
export const EXPIRING_OAUTH_MODELS = ['Session', 'Interaction', 'AuthorizationCode', 'AccessToken', 'RefreshToken', 'Grant', 'ReplayDetection', 'PushedAuthorizationRequest', 'RegistrationAccessToken'];

/** Models deleted when a grant is revoked (the token family). */
export const GRANT_BOUND_OAUTH_MODELS = ['AuthorizationCode', 'AccessToken', 'RefreshToken', 'Grant'];
