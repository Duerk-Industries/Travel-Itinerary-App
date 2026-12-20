// Which connecting assistants WanderBunnies can vouch for on the consent screen.
//
// A client's own name and logo prove nothing. A client counts as verified only when:
//   - its client id is a metadata document served by the vendor over https (CIMD), AND the browser goes back to that same
//     vendor; or
//   - the operator registered it with a secret (AGENT_STATIC_CLIENTS_JSON).
// Everything else, including any dynamically registered client and any loopback redirect (a program on the person's own
// computer), stays "Unverified".
import { getAgentConfig } from '../config';

interface KnownVendor { name: string; hosts: readonly string[] }

/** Exact hosts only: never a suffix match, because some vendors serve user content from subdomains. */
const KNOWN_VENDORS: readonly KnownVendor[] = [
  { name: 'Claude', hosts: ['claude.ai', 'claude.com'] },
  { name: 'ChatGPT', hosts: ['chatgpt.com', 'openai.com'] },
];

const httpsHost = (value: unknown): string | null => {
  try {
    const url = new URL(String(value));
    return url.protocol === 'https:' && !url.port && !url.username && !url.password ? url.hostname : null;
  } catch {
    return null;
  }
};

/** The name to show for a client WanderBunnies can vouch for, or null. */
export const verifiedClientName = (clientId: string, redirectUri: unknown): string | null => {
  const operatorClient = getAgentConfig().staticClients.find((client) => client.client_id === clientId);
  if (operatorClient) return operatorClient.client_secret && operatorClient.client_name ? operatorClient.client_name : null;
  const idHost = httpsHost(clientId);
  const redirectHost = httpsHost(redirectUri);
  if (!idHost || !redirectHost) return null;
  return KNOWN_VENDORS.find((vendor) => vendor.hosts.includes(idHost) && vendor.hosts.includes(redirectHost))?.name ?? null;
};
