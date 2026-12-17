// MCP resources (implementation plan 2.17). Same scope and trip checks as the tools.
//   wanderbunnies://trips/{id}/context
//   wanderbunnies://trips/{id}/itinerary
//   wanderbunnies://trips/{id}/drafts/{draftId}@{rev}
//   wanderbunnies://schema/itinerary-v1
import { ResourceTemplate, type McpServer } from '@modelcontextprotocol/server';
import { itineraryJsonSchema } from '../core/itinerarySchema';
import { buildTripContext, loadLiveItinerary, redactItinerary } from '../core/tripContextService';
import { previewDraft } from '../core/itineraryDraftService';
import type { AgentAuth } from '../auth/authenticateAgent';
import { AgentToolError, mayReadCosts, requireScope, requireTripAccess } from './access';

const asText = (uri: URL, value: unknown) => ({ contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(value) }] });
const one = (value: string | string[] | undefined): string => (Array.isArray(value) ? value[0] : value) ?? '';

export const registerResources = (server: McpServer, auth: AgentAuth): void => {
  const actor = { userId: auth.userId, kind: 'agent' as const, grantId: auth.grantId, clientId: auth.clientId };
  const list = async () => ({ resources: [] });

  server.registerResource('itinerary-schema', 'wanderbunnies://schema/itinerary-v1', {
    title: 'Itinerary format (wb-itinerary/v1)',
    description: 'JSON Schema for the itinerary format used by drafts.',
    mimeType: 'application/json',
  }, async (uri) => asText(uri, itineraryJsonSchema()));

  server.registerResource('trip-context', new ResourceTemplate('wanderbunnies://trips/{id}/context', { list }), {
    title: 'Trip context', description: 'Planning context for one trip.', mimeType: 'application/json',
  }, async (uri, variables) => {
    requireScope(auth, 'trips:read');
    const id = one(variables.id);
    await requireTripAccess(auth, id);
    return asText(uri, await buildTripContext(auth.userId, id, { includeCosts: await mayReadCosts(auth), includeTravelerNames: false }));
  });

  server.registerResource('trip-itinerary', new ResourceTemplate('wanderbunnies://trips/{id}/itinerary', { list }), {
    title: 'Current itinerary', description: 'The trip\'s live itinerary as wb-itinerary/v1.', mimeType: 'application/json',
  }, async (uri, variables) => {
    requireScope(auth, 'trips:read');
    const id = one(variables.id);
    await requireTripAccess(auth, id);
    const { protectedTargets, ...itinerary } = await loadLiveItinerary(id);
    return asText(uri, { protectedTargets, itinerary: redactItinerary(itinerary, await mayReadCosts(auth)) });
  });

  server.registerResource('trip-draft', new ResourceTemplate('wanderbunnies://trips/{id}/drafts/{draft}', { list }), {
    title: 'Draft revision', description: 'One revision of a draft you can see. Use {draftId}@{revision}.', mimeType: 'application/json',
  }, async (uri, variables) => {
    requireScope(auth, 'trips:read');
    const id = one(variables.id);
    await requireTripAccess(auth, id);
    const match = /^([^@/]{1,100})(?:@(\d{1,6}))?$/.exec(one(variables.draft));
    if (!match) throw new AgentToolError('INVALID_INPUT', 'Use drafts/{draftId}@{revision}.');
    const view = await previewDraft(actor, id, match[1], match[2] ? Number(match[2]) : null);
    return asText(uri, { draft: { id: view.draft.id, title: view.draft.title, revision: view.revision.revision }, itinerary: redactItinerary(view.revision.payload, await mayReadCosts(auth)) });
  });
};
