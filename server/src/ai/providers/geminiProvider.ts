import axios from 'axios';
import { getEnvValue } from '../../env';
import { getConfiguredProviderModels } from '../../services/aiProviderConfigService';
import { aiMessageText, type AiCallContext, type AiChatMessage, type AiChatRequest, type AiChatResponse } from '../types/aiChat';
import type { AiChatProvider } from './AiChatProvider';
import { normalizeProviderError } from './providerErrors';

const GEMINI_DEFAULT_MODEL = 'gemini-2.5-flash';
const GEMINI_SUPPORTED_MODELS = ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'];

const roleForGemini = (role: AiChatMessage['role']): 'user' | 'model' =>
  role === 'assistant' ? 'model' : 'user';

const toContents = (messages: AiChatMessage[]) =>
  messages
    .filter((message) => message.role !== 'system')
    .map((message) => ({
      role: roleForGemini(message.role),
      parts: typeof message.content === 'string' ? [{ text: message.content }] : message.content.map((part) => (part.type === 'text'
        ? { text: part.text }
        : { inlineData: { mimeType: part.mediaType, data: part.data } })),
    }));

const systemInstruction = (messages: AiChatMessage[], jsonMode: boolean) => {
  const parts = messages.filter((message) => message.role === 'system').map((message) => aiMessageText(message.content).trim()).filter(Boolean);
  if (jsonMode) parts.push('Return only a valid JSON object.');
  return parts.length ? { parts: parts.map((text) => ({ text })) } : undefined;
};

const candidateText = (candidate: any): string =>
  (candidate?.content?.parts ?? [])
    .map((part: any) => typeof part?.text === 'string' ? part.text : '')
    .join('');

export const geminiProvider: AiChatProvider = {
  id: 'gemini',
  get supportedModels(): string[] {
    return getConfiguredProviderModels('gemini', GEMINI_SUPPORTED_MODELS);
  },

  async chatCompletion(req: AiChatRequest, _ctx: AiCallContext): Promise<AiChatResponse> {
    const apiKey = getEnvValue('GEMINI_API_KEY', { required: true });
    if (!apiKey) throw new Error('Missing required env var: GEMINI_API_KEY');
    const jsonMode = req.response_format?.type === 'json_object';
    try {
      const response = await axios.post(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(req.model)}:generateContent`,
        {
          systemInstruction: systemInstruction(req.messages, jsonMode),
          contents: toContents(req.messages),
          generationConfig: {
            temperature: req.temperature,
            maxOutputTokens: req.max_tokens,
            responseMimeType: jsonMode ? 'application/json' : undefined,
          },
        },
        {
          ...(req.timeoutMs ? { timeout: req.timeoutMs } : {}),
          params: { key: apiKey },
          headers: { 'Content-Type': 'application/json' },
        }
      );
      const data = response.data ?? {};
      const candidate = data.candidates?.[0] ?? {};
      return {
        model: req.model,
        choices: [{
          message: { role: 'assistant', content: candidateText(candidate) },
          finish_reason: candidate.finishReason ?? null,
        }],
        usage: data.usageMetadata ? {
          prompt_tokens: data.usageMetadata?.promptTokenCount,
          completion_tokens: typeof data.usageMetadata?.candidatesTokenCount === 'number' ? data.usageMetadata.candidatesTokenCount + (data.usageMetadata.thoughtsTokenCount ?? 0) : undefined,
          total_tokens: data.usageMetadata?.totalTokenCount ?? 0,
        } : undefined,
      };
    } catch (err) {
      throw normalizeProviderError('gemini', err);
    }
  },
};
