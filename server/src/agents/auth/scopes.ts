// Scopes an outside assistant can be granted (spec §6.2). A scope is advertised and granted only
// once a tool that uses it exists and is tested: Phase 2 ships the read tools, so only
// `trips:read` and `costs:read` are live. Later phases add their scopes to ACTIVE_AGENT_SCOPES.
import type { AgentScope } from '../store/agentAuthStoreTypes';

export const ALL_AGENT_SCOPES: readonly AgentScope[] = [
  'trips:read',
  'trips:create',
  'itinerary:draft',
  'itinerary:apply',
  'feedback:read',
  'share:manage',
  'costs:read',
];

export const ACTIVE_AGENT_SCOPES: readonly AgentScope[] = ['trips:read', 'costs:read', 'trips:create', 'itinerary:draft', 'feedback:read', 'itinerary:apply', 'share:manage'];

/** Plain-language descriptions shown on the consent screen and in Connected apps. */
export const AGENT_SCOPE_DESCRIPTIONS: Record<AgentScope, string> = {
  'trips:read': 'See the trips you choose: dates, places, bookings without confirmation codes, and the itinerary.',
  'trips:create': 'Create new, empty trips in your groups. Everyone in the group can see a trip it creates, and it is added to this connection automatically.',
  'itinerary:draft': 'Write itinerary drafts for you to review. A draft is private to you until you, or the assistant if you ask it to, shares it with the other travelers. Nothing in a draft changes a trip until it is applied.',
  'itinerary:apply': 'Apply its own drafts to a trip without asking you, but only on a trip whose group owner turned this on and approved this connection. New items arrive as Proposed or Needs Booking. It can never remove anything.',
  'feedback:read': 'Read what you and your fellow travelers said about drafts you can see.',
  'share:manage': 'Ask to share a trip (a follow link or email invitations). Nothing is shared until the group owner approves each request in WanderBunnies.',
  'costs:read': 'See booking costs and estimates for those trips.',
};

export const isAgentScope = (value: string): value is AgentScope => (ALL_AGENT_SCOPES as readonly string[]).includes(value);

export const parseScopeString = (scope: string | null | undefined): AgentScope[] =>
  [...new Set(String(scope ?? '').split(/\s+/).filter(isAgentScope))];
