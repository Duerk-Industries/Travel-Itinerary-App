// Scopes an outside assistant can be granted (spec §6.2). A scope is advertised and granted only
// once a tool that uses it exists and is tested: Phase 2 ships the read tools, so only
// `trips:read` and `costs:read` are live. Later phases add their scopes to ACTIVE_AGENT_SCOPES.
import type { AgentScope } from '../store/agentAuthStoreTypes';
import { isFeatureEnabled } from '../../services/entitlementService';

export const ALL_AGENT_SCOPES: readonly AgentScope[] = [
  'trips:read',
  'trips:create',
  'itinerary:draft',
  'itinerary:apply',
  'feedback:read',
  'share:manage',
  'costs:read',
  'blog:photos',
  'blog:upload',
];

export const ACTIVE_AGENT_SCOPES: readonly AgentScope[] = ['trips:read', 'costs:read', 'trips:create', 'itinerary:draft', 'feedback:read', 'itinerary:apply', 'share:manage', 'blog:photos', 'blog:upload'];

/** Only the MCP server has tools for these, so an A2A connection is never offered them. */
const MCP_ONLY_SCOPES: readonly AgentScope[] = ['blog:photos', 'blog:upload'];

/**
 * Permissions a traveler can switch on or off for an assistant that is already connected (Connected apps). Assistants
 * such as Gemini keep refreshing the token they first got and never ask for a permission added later, so for these the
 * saved connection decides, not the token.
 */
export const SWITCHABLE_SCOPES: readonly AgentScope[] = MCP_ONLY_SCOPES;
export const isA2aScope = (scope: AgentScope): boolean => !MCP_ONLY_SCOPES.includes(scope);

/** Asking to share a trip is held back from new connections until this flag is on. */
export const SHARE_REQUESTS_FLAG = 'agent_share_requests';

export const PHOTO_UPLOADS_FLAG = 'agent_blog_photo_uploads';

const SCOPE_FLAGS: Partial<Record<AgentScope, string>> = { 'itinerary:apply': 'agent_direct_apply', 'share:manage': SHARE_REQUESTS_FLAG, 'blog:photos': 'agent_blog_photos', 'blog:upload': PHOTO_UPLOADS_FLAG };

/**
 * The scopes a new connection may ask for right now: a scope whose feature is switched off is neither advertised nor
 * granted, so people are not asked to allow something that cannot work. Turning a flag on later needs a reconnect.
 */
export const offeredAgentScopes = async (): Promise<AgentScope[]> => {
  const on = await Promise.all(ACTIVE_AGENT_SCOPES.map((scope) => (SCOPE_FLAGS[scope] ? isFeatureEnabled(SCOPE_FLAGS[scope]!) : true)));
  return ACTIVE_AGENT_SCOPES.filter((_scope, index) => on[index]);
};

/** Plain-language descriptions shown on the consent screen and in Connected apps. */
export const AGENT_SCOPE_DESCRIPTIONS: Record<AgentScope, string> = {
  'trips:read': 'See the trips you choose: dates, places, bookings without confirmation codes, and the itinerary. It can also open your own itinerary drafts for those trips and drafts shared with the group.',
  'trips:create': 'Create new, empty trips in your groups. Everyone in the group can see a trip it creates, and it is added to this connection automatically.',
  'itinerary:draft': 'Write itinerary drafts for you to review. A draft is private to you until you share it with the other travelers in WanderBunnies. Nothing in a draft changes a trip until it is applied.',
  'itinerary:apply': 'Apply its own drafts to a trip without asking you, but only on a trip whose group owner turned this on and approved this connection. New items arrive as Proposed or Needs Booking. It can never remove anything.',
  'feedback:read': 'Read what you and your fellow travelers said about drafts you can see.',
  'share:manage': 'Ask to share a trip (a follow link or email invitations). Nothing is shared until the group owner approves each request in WanderBunnies.',
  'blog:photos': 'See the blog photos you uploaded on selected trips, with optional five-minute thumbnail links, captions, tags and itinerary place names. Suggest editable captions and tags for you to review. It cannot apply them or publish photos.',
  'blog:upload': 'Add photos you give it to the blogs of selected trips, and see how many photos and posts each day has. Only the trip\'s travelers can see photos it adds, until you share them yourself. They use your blog storage. It cannot change or remove photos.',
  'costs:read': 'See booking costs and estimates for those trips.',
};

export const isAgentScope = (value: string): value is AgentScope => (ALL_AGENT_SCOPES as readonly string[]).includes(value);

export const parseScopeString = (scope: string | null | undefined): AgentScope[] =>
  [...new Set(String(scope ?? '').split(/\s+/).filter(isAgentScope))];
