import axios from 'axios';
import { getEnvValue } from '../../env';
import { getConfiguredProviderModels } from '../../services/aiProviderConfigService';
import { aiMessageText, type AiCallContext, type AiChatMessage, type AiChatRequest, type AiChatResponse } from '../types/aiChat';
import type { AiChatProvider } from './AiChatProvider';
import { normalizeProviderError } from './providerErrors';

const ANTHROPIC_DEFAULT_MODEL = 'claude-sonnet-4-5';
const ANTHROPIC_SUPPORTED_MODELS = [
  'claude-sonnet-4-5',
  'claude-3-7-sonnet-latest',
  'claude-3-5-haiku-latest',
  'claude-haiku-5-5',
];
const ANTHROPIC_API_VERSION = '2023-06-01';

type AnthropicMessage = {
  role: 'user' | 'assistant';
  content: string | Array<{ type: 'text'; text: string } | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }>;
};

// Haiku 5.5 can spend the output allowance thinking; short structured answers don't need it.
const skipsThinking = (model: string): boolean => /^claude-haiku-5/i.test(model);

const combineSystemMessages = (messages: AiChatMessage[], jsonMode: boolean): string | undefined => {
  const parts = messages.filter((message) => message.role === 'system').map((message) => aiMessageText(message.content).trim()).filter(Boolean);
  if (jsonMode) parts.push('Return only a valid JSON object. Do not wrap it in Markdown.');
  return parts.length ? parts.join('\n\n') : undefined;
};

const toAnthropicMessages = (messages: AiChatMessage[]): AnthropicMessage[] =>
  messages
    .filter((message) => message.role !== 'system')
    .map((message) => ({
      role: message.role === 'assistant' ? 'assistant' : 'user',
      content: typeof message.content === 'string' ? message.content : message.content.map((part) => (part.type === 'text'
        ? { type: 'text' as const, text: part.text }
        : { type: 'image' as const, source: { type: 'base64' as const, media_type: part.mediaType, data: part.data } })),
    }));

const contentText = (content: unknown): string => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => part && typeof part === 'object' && (part as any).type === 'text' ? String((part as any).text ?? '') : '')
    .join('');
};

export const anthropicProvider: AiChatProvider = {
  id: 'anthropic',
  get supportedModels(): string[] {
    return getConfiguredProviderModels('anthropic', ANTHROPIC_SUPPORTED_MODELS);
  },

  async chatCompletion(req: AiChatRequest, _ctx: AiCallContext): Promise<AiChatResponse> {
    const apiKey = getEnvValue('ANTHROPIC_API_KEY', { required: true });
    if (!apiKey) throw new Error('Missing required env var: ANTHROPIC_API_KEY');
    const jsonMode = req.response_format?.type === 'json_object';
    try {
      const response = await axios.post(
        'https://api.anthropic.com/v1/messages',
        {
          model: req.model,
          max_tokens: req.max_tokens ?? 1024,
          // Claude Sonnet 4.5 rejects the legacy temperature parameter. Keep
          // temperature in the provider-neutral request type for providers
          // that support it, but do not forward it to Anthropic.
          system: combineSystemMessages(req.messages, jsonMode),
          messages: toAnthropicMessages(req.messages),
          ...(skipsThinking(req.model) ? { thinking: { type: 'disabled' } } : {}),
        },
        {
          ...(req.timeoutMs ? { timeout: req.timeoutMs } : {}),
          headers: {
            'x-api-key': apiKey,
            'anthropic-version': ANTHROPIC_API_VERSION,
            'Content-Type': 'application/json',
          },
        }
      );
      const data = response.data ?? {};
      return {
        id: data.id,
        model: data.model ?? req.model,
        choices: [{
          message: { role: 'assistant', content: contentText(data.content) },
          finish_reason: data.stop_reason ?? null,
        }],
        usage: data.usage ? {
          prompt_tokens: data.usage?.input_tokens,
          completion_tokens: data.usage?.output_tokens,
          total_tokens: (data.usage?.input_tokens ?? 0) + (data.usage?.output_tokens ?? 0),
        } : undefined,
      };
    } catch (err) {
      throw normalizeProviderError('anthropic', err);
    }
  },
};
