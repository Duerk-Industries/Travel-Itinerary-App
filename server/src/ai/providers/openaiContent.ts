import type { AiChatMessage, AiChatMessageRole } from '../types/aiChat';

export type OpenAiContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
export type OpenAiMessage = { role: AiChatMessageRole; content: string | OpenAiContentPart[] };

/** Messages in the shape OpenAI and the services that copy its API expect. Plain text passes through unchanged. */
export const toOpenAiMessages = (messages: AiChatMessage[]): OpenAiMessage[] => messages.map((message) => ({
  role: message.role,
  content: typeof message.content === 'string' ? message.content : message.content.map((part) => (part.type === 'text'
    ? { type: 'text' as const, text: part.text }
    : { type: 'image_url' as const, image_url: { url: `data:${part.mediaType};base64,${part.data}` } })),
}));
