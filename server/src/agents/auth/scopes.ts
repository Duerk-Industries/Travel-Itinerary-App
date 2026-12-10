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

export const ACTIVE_AGENT_SCOPES: readonly AgentScope[] = ['trips:read', 'costs:read'];

/** Plain-language descriptions shown on the consent screen and in Connected apps. */
export const AGENT_SCOPE_DESCRIPTIONS: Record<AgentScope, string> = {
  'trips:read': 'See the trips you choose: dates, places, bookings without confirmation codes, and the itinerary.',
  'trips:create': 'Create new trips for you.',
  'itinerary:draft': 'Write itinerary drafts for you to review.',
  'itinerary:apply': 'Apply drafts to your trip on your behalf.',
  'feedback:read': 'Read what travelers said about its drafts.',
  'share:manage': 'Share its drafts with your fellow travelers.',
  'costs:read': 'See booking costs and estimates for those trips.',
};

export const isAgentScope = (value: string): value is AgentScope => (ALL_AGENT_SCOPES as readonly string[]).includes(value);

export const parseScopeString = (scope: string | null | undefined): AgentScope[] =>
  [...new Set(String(scope ?? '').split(/\s+/).filter(isAgentScope))];
