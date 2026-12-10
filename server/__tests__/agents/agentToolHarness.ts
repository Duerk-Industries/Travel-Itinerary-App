import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Harness } from './agentOAuthHarness';

/** An MCP client over the real endpoint, bound to one access token. */
export const mcpClient = async (h: Harness, accessToken: string): Promise<Client> => {
  const client = new Client({ name: 'jest', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(h.mcpUrl), { requestInit: { headers: { Authorization: `Bearer ${accessToken}` } } }));
  return client;
};

export interface ToolOutcome { isError: boolean; body: any }

/** Calls a tool and parses its JSON text. Errors come back as { isError: true, body: { error: { code } } }. */
export const callTool = async (client: Client, name: string, args: Record<string, unknown> = {}): Promise<ToolOutcome> => {
  const result: any = await client.callTool({ name, arguments: args });
  const text = result.content?.[0]?.text ?? '';
  let body: any = text;
  try { body = JSON.parse(text); } catch { /* a protocol-level error is plain text */ }
  return { isError: Boolean(result.isError), body };
};

export const toolNames = async (client: Client): Promise<string[]> => (await client.listTools()).tools.map((tool) => tool.name).sort();
