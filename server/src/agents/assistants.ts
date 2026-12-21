// The assistants a traveler can connect (the "Ask your assistant" panel and the profile setting).
// Instructions live here, not in the app, so a vendor's menu change is a server edit, not an app release.
// Nothing here is a trust decision: connecting still goes through the OAuth consent screen.
import { getEnvValue } from '../env';
import { logError } from '../logger';
import { getAgentConfig } from './config';

export interface AssistantInfo {
  id: string;
  name: string;
  /** One line on what to expect. */
  summary: string;
  /** Plain steps for adding the connector, written to survive small menu changes. */
  steps: string[];
  /** Where "Open" goes (https only). */
  openUrl: string;
  /** The query parameter that pre-fills a new chat with the starter prompt, when the assistant supports one. */
  promptParam: string | null;
  /** A caveat worth showing, such as plan limits. */
  note: string | null;
  /** The vendor's own page for the approved WanderBunnies listing, once there is one. */
  listingUrl: string | null;
}

const ADD_AND_SIGN_IN = [
  'Paste the connector address shown above.',
  'When the assistant sends you to WanderBunnies, sign in and choose which trips it may see.',
];

const ASSISTANTS: ReadonlyArray<Omit<AssistantInfo, 'listingUrl'>> = [
  {
    id: 'claude',
    name: 'Claude',
    summary: 'Add WanderBunnies as a custom connector in Claude.',
    steps: ['Open Claude and go to Settings, then Connectors.', 'Choose Add custom connector.', ...ADD_AND_SIGN_IN],
    openUrl: 'https://claude.ai/new',
    promptParam: 'q',
    note: null,
  },
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    summary: 'Add WanderBunnies as a custom connector in ChatGPT.',
    steps: [
      'Open ChatGPT and go to Settings, then Connectors. If you do not see an option to add your own, turn on Developer mode under Advanced settings.',
      'Create a new connector and choose OAuth sign-in.',
      ...ADD_AND_SIGN_IN,
    ],
    openUrl: 'https://chatgpt.com/',
    promptParam: 'q',
    note: 'Custom connectors are not available on every ChatGPT plan, and workspace admins may need to allow them.',
  },
  {
    id: 'gemini',
    name: 'Gemini',
    summary: 'Add WanderBunnies as a custom connector where your Gemini plan allows it.',
    steps: ['Open Gemini and look for Connected apps or Connectors in its settings.', 'Choose the option to add your own MCP server.', ...ADD_AND_SIGN_IN],
    openUrl: 'https://gemini.google.com/app',
    promptParam: null,
    note: 'Custom connectors are not offered on every Gemini plan or device. If you do not see the option, use another assistant or the Gemini CLI.',
  },
  {
    id: 'other',
    name: 'Another assistant',
    summary: 'Any assistant that can connect to a remote MCP server.',
    steps: ['In the assistant, find where you add a remote MCP server or custom connector.', ...ADD_AND_SIGN_IN],
    openUrl: '',
    promptParam: null,
    note: null,
  },
];

/** Only the vendor's own site may be linked as its listing. */
const LISTING_HOSTS: Record<string, readonly string[]> = {
  claude: ['claude.ai', 'claude.com'],
  chatgpt: ['chatgpt.com', 'openai.com'],
  gemini: ['gemini.google.com'],
};

/**
 * ASSISTANT_LISTING_URLS_JSON, e.g. {"claude":"https://claude.ai/directory/..."}: set an entry when that vendor approves the
 * listing. A wrong value is logged and ignored, so the custom-connector steps keep working.
 */
const listingUrls = (): Record<string, string> => {
  const raw = getEnvValue('ASSISTANT_LISTING_URLS_JSON')?.trim();
  if (!raw) return {};
  const out: Record<string, string> = {};
  try {
    for (const [id, value] of Object.entries(JSON.parse(raw) as Record<string, unknown>)) {
      const url = new URL(String(value));
      if (url.protocol === 'https:' && LISTING_HOSTS[id]?.includes(url.hostname)) out[id] = url.href;
      else logError(`[agents.assistants] ignored listing address for "${id}"`, new Error('not an https page on the vendor site'));
    }
  } catch (error) {
    logError('[agents.assistants] ASSISTANT_LISTING_URLS_JSON is not valid', error);
  }
  return out;
};

/** The assistants to show: with the vendor's listing when there is one, else the steps for adding a custom connector. */
export const listAssistants = (): AssistantInfo[] => {
  const listings = listingUrls();
  return ASSISTANTS.map((assistant) => {
    const listingUrl = listings[assistant.id] ?? null;
    if (!listingUrl) return { ...assistant, listingUrl };
    return {
      ...assistant,
      listingUrl,
      summary: `WanderBunnies is in ${assistant.name}'s own app directory.`,
      steps: [`Open the WanderBunnies page in ${assistant.name} with the button below and choose to connect it.`, 'When you are sent to WanderBunnies, sign in and choose which trips it may see.'],
      note: null,
    };
  });
};

export const isAssistantId = (value: unknown): value is string => typeof value === 'string' && ASSISTANTS.some((a) => a.id === value);

/** The address a person pastes into their assistant. */
export const connectorUrl = (): string => getAgentConfig().mcpResource;
