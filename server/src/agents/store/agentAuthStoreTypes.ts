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

export type AgentScope = 'trips:read' | 'trips:create' | 'itinerary:draft' | 'itinerary:apply' | 'feedback:read' | 'share:manage' | 'costs:read' | 'blog:photos' | 'blog:upload';

export interface AgentGrant {
  /** The oidc-provider grant id. */
  id: string;
  userId: string;
  clientId: string;
  /** Client name: WanderBunnies's verified vendor name when clientVerified is true, otherwise the client's self-claimed label. */
  clientName: string | null;
  /** True only when WanderBunnies vouched for the client at consent time (knownClients.ts). */
  clientVerified?: boolean;
  /** Host the client redirects back to (shown to owners when unverified). */
  redirectHost?: string | null;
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
  revokedReason: 'user' | 'client' | 'replaced' | 'account_deleted' | 'refresh_reuse' | 'admin' | 'password_changed' | null;
}

export interface AgentAuthStore extends AgentDelegationStore, A2aTaskStore {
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
  /** Deletes dynamically registered OAuth clients created before `before` that have no active grants. */
  pruneUnusedOAuthClients(before: string, limit: number): Promise<number>;

  // --- agent grants ---
  /** Creates or replaces the grant row for an oidc-provider grant id. */
  putAgentGrant(grant: AgentGrant): Promise<void>;
  getAgentGrant(id: string): Promise<AgentGrant | null>;
  /** Exhausts bounded pages; includes revoked history for replacement, export and erasure. */
  listAgentGrantsForUser(userId: string): Promise<AgentGrant[]>;
  /** Removes at most limit grants revoked before the cutoff and their direct-apply approvals. */
  pruneRevokedAgentGrants(before: string, limit: number): Promise<number>;
  /** Marks a grant revoked if it is not already. Returns the grant as stored after the change. */
  revokeAgentGrant(id: string, at: string, reason: NonNullable<AgentGrant['revokedReason']>): Promise<AgentGrant | null>;
  touchAgentGrant(id: string, at: string): Promise<void>;
  /** Adds or removes one permission of a live grant. Null when the grant is missing or revoked. */
  setAgentGrantScope(id: string, scope: AgentScope, allowed: boolean): Promise<AgentGrant | null>;
  /** Deletes every grant row of a person (account erasure; Firestore has no cascade). */
  deleteAgentGrantsForUser(userId: string): Promise<number>;
  /** Removes one trip from every grant of a person (they left or were removed from it). */
  removeTripFromUserGrants(userId: string, tripId: string): Promise<number>;
  /** Adds a trip to one grant's selection (a trip that grant created). A no-op for an all-trips or revoked grant. */
  addTripToGrant(grantId: string, tripId: string): Promise<boolean>;
}

/** Security troubleshooting only; access ends immediately on revocation. */
export const REVOKED_AGENT_GRANT_RETENTION_DAYS = 30;

/** Dynamically registered clients with no active grants are pruned after this many days. */
export const UNUSED_OAUTH_CLIENT_RETENTION_DAYS = 90;

/** The oidc-provider models whose records are pruned after they expire. */
export const EXPIRING_OAUTH_MODELS = ['Session', 'Interaction', 'AuthorizationCode', 'AccessToken', 'RefreshToken', 'Grant', 'ReplayDetection', 'PushedAuthorizationRequest', 'RegistrationAccessToken'];

/** Models deleted when a grant is revoked (the token family). */
export const GRANT_BOUND_OAUTH_MODELS = ['AuthorizationCode', 'AccessToken', 'RefreshToken', 'Grant'];

// ---------------------------------------------------------------------------
// Delegation (implementation plan Phase 4): direct apply and share requests.
// ---------------------------------------------------------------------------

/** The group owner's per-trip switch. Off unless a row says otherwise. */
export interface TripAgentSettings {
  tripId: string;
  allowDirectApply: boolean;
  updatedBy: string | null;
  updatedAt: string;
}

/** The group owner's approval of one connection on one trip. Counts only while `approvedBy` is still the group owner. */
export interface DirectApplyApproval {
  tripId: string;
  grantId: string;
  approvedBy: string;
  approvedAt: string;
  revokedAt: string | null;
}

export type ShareRequestStatus = 'pending' | 'executing' | 'executed' | 'rejected' | 'expired';

export interface ShareRecipient {
  email: string;
  role: 'member' | 'follower';
}

export interface AgentShareRequest {
  id: string;
  tripId: string;
  groupId: string;
  grantId: string;
  clientId: string;
  /** Client name (verified vendor name when clientVerified is true, otherwise self-claimed). */
  clientName: string | null;
  clientVerified?: boolean;
  redirectHost?: string | null;
  requestedBy: string;
  mode: 'follow_link' | 'invites';
  recipients: ShareRecipient[];
  /** The live planning revision when staged. Approval fails if the trip moved on. */
  planningRevision: string;
  /** Hash of trip, mode and recipients: the same ask staged twice is one request. */
  requestHash: string;
  status: ShareRequestStatus;
  createdAt: string;
  expiresAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  /** What happened on approval. Never holds a follow code. */
  receipt: { kind: 'follow_link'; revealed: true } | { kind: 'invites'; results: Array<{ email: string; role: string; inviteId: string | null; error: string | null }> } | null;
}

/** One A2A task. `task` is the SDK's Task object (artifacts, history, status); the other fields are what authorization and cleanup need. */
export interface A2aTaskRecord {
  id: string;
  userId: string;
  grantId: string;
  tripId: string;
  contextId: string;
  /** The task state's name, e.g. TASK_STATE_COMPLETED. */
  state: string;
  skill: string | null;
  /** The client's message id: the receipt that makes a repeated message safe. */
  messageId: string | null;
  task: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

export interface A2aTaskStore {
  /** Creates or replaces the task. */
  putA2aTask(record: A2aTaskRecord): Promise<void>;
  getA2aTask(id: string): Promise<A2aTaskRecord | null>;
  /** The grant's own tasks, newest change first. `before` is an updatedAt cursor; `contextId` narrows to one context. */
  listA2aTasks(grantId: string, options: { contextId?: string; before?: string; limit: number }): Promise<A2aTaskRecord[]>;
  /** Tasks of any grant in this context: a context must never be shared across grants or trips. */
  listA2aTasksByContext(contextId: string, limit: number): Promise<A2aTaskRecord[]>;
  /** All tasks belonging to one user (for GDPR data export). */
  listA2aTasksForUser(userId: string, limit: number): Promise<A2aTaskRecord[]>;
  /** Deletes tasks whose expiry has passed. Returns how many. */
  pruneA2aTasks(now: string, limit: number): Promise<number>;
  deleteA2aTasksForUser(userId: string): Promise<number>;
}

export interface AgentDelegationStore {
  getTripAgentSettings(tripId: string): Promise<TripAgentSettings | null>;
  setTripAgentSettings(settings: TripAgentSettings): Promise<void>;

  /** Creates or re-activates the approval (unique per trip and grant). */
  putDirectApplyApproval(approval: DirectApplyApproval): Promise<void>;
  getDirectApplyApproval(tripId: string, grantId: string): Promise<DirectApplyApproval | null>;
  listDirectApplyApprovals(tripId: string): Promise<DirectApplyApproval[]>;
  revokeDirectApplyApproval(tripId: string, grantId: string, at: string): Promise<boolean>;

  createShareRequest(request: AgentShareRequest): Promise<void>;
  getShareRequest(id: string): Promise<AgentShareRequest | null>;
  /** A pending request with this hash that has not expired. */
  findOpenShareRequest(tripId: string, requestHash: string, now: string): Promise<AgentShareRequest | null>;
  listShareRequestsForTrip(tripId: string, limit: number): Promise<AgentShareRequest[]>;
  /** All share requests initiated by one user (for GDPR data export). */
  listShareRequestsForUser(userId: string, limit: number): Promise<AgentShareRequest[]>;
  /** Applies `patch` only if the request is still in one of `expected` statuses. Returns the stored request, or null when it was not. */
  updateShareRequestIf(id: string, expected: ShareRequestStatus[], patch: Partial<AgentShareRequest>): Promise<AgentShareRequest | null>;
  /** Deletes requests (any status) created before `before`. Returns how many. */
  pruneShareRequests(before: string, limit: number): Promise<number>;
  deleteShareRequestsForUser(userId: string): Promise<number>;
}
