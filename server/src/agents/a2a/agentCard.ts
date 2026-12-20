// The public Agent Card (plan task 5.1), A2A 1.0. It names the same OAuth server as the MCP
// resource and lists only what is implemented: no streaming, no push notifications, no extended
// card. It holds no trip or user data, so it needs no authentication.
import { AgentCard } from '@a2a-js/sdk';
import { getAgentConfig, issuerPath } from '../config';
import { ACTIVE_AGENT_SCOPES, AGENT_SCOPE_DESCRIPTIONS } from '../auth/scopes';
import type { AgentScope } from '../store/agentAuthStoreTypes';
import { SKILLS } from './skills';

export const A2A_PROTOCOL_VERSION = '1.0';
export const A2A_CARD_VERSION = '1.0.0';

/** Where the itinerary format is published for A2A clients: a plain HTTPS GET, no authentication. */
export const itinerarySchemaUrl = (): string => `${getAgentConfig().a2aResource}/schemas/itinerary-v1.json`;

/** The card in the protocol's wire (proto-JSON) form: what a client fetches. */
export const buildAgentCardJson = (offered: readonly AgentScope[] = ACTIVE_AGENT_SCOPES): Record<string, unknown> => {
  const config = getAgentConfig();
  const issuer = new URL(config.issuer);
  const scopes = Object.fromEntries(offered.map((scope) => [scope, AGENT_SCOPE_DESCRIPTIONS[scope]]));
  return {
    name: 'WanderBunnies trip planning',
    description: `Lets an outside agent read the trips a traveler chose, save itinerary drafts for the traveler to review, read feedback on them and ask to share a trip. It never changes a trip without the traveler or the group owner approving in WanderBunnies. Itinerary format (JSON Schema): ${itinerarySchemaUrl()}`,
    supportedInterfaces: [{ url: config.a2aResource, protocolBinding: 'JSONRPC', tenant: '', protocolVersion: A2A_PROTOCOL_VERSION }],
    provider: { url: config.webOrigin, organization: 'WanderBunnies' },
    version: A2A_CARD_VERSION,
    capabilities: { streaming: false, pushNotifications: false, extendedAgentCard: false },
    securitySchemes: {
      wanderbunnies_oauth: {
        oauth2SecurityScheme: {
          description: `OAuth 2.1 authorization code with PKCE. Request resource=${config.a2aResource}. The traveler chooses which trips to share on the consent screen.`,
          oauth2MetadataUrl: `${issuer.origin}/.well-known/oauth-authorization-server${issuerPath()}`,
          flows: {
            authorizationCode: { authorizationUrl: `${config.issuer}/auth`, tokenUrl: `${config.issuer}/token`, refreshUrl: `${config.issuer}/token`, scopes, pkceRequired: true },
          },
        },
      },
    },
    securityRequirements: [{ schemes: { wanderbunnies_oauth: { list: [] } } }],
    defaultInputModes: ['application/json', 'text/plain'],
    defaultOutputModes: ['application/json'],
    skills: SKILLS.filter((skill) => offered.includes(skill.scope)).map((skill) => ({
      id: skill.id,
      name: skill.name,
      description: skill.description,
      tags: skill.tags,
      examples: skill.examples,
      inputModes: ['application/json'],
      outputModes: ['application/json'],
      securityRequirements: [{ schemes: { wanderbunnies_oauth: { list: [skill.scope] } } }],
    })),
  };
};

/** The same card as the SDK's typed object, which the request handler needs. */
export const buildAgentCard = (): AgentCard => AgentCard.fromJSON(buildAgentCardJson());
