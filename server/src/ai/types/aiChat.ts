export type AiChatMessageRole = 'system' | 'user' | 'assistant';

/** A picture sent with a message. `data` is base64; the size is what the cost estimate is based on. */
export type AiChatImagePart = {
  type: 'image';
  mediaType: 'image/jpeg' | 'image/png' | 'image/webp';
  data: string;
  width: number;
  height: number;
};
export type AiChatContentPart = { type: 'text'; text: string } | AiChatImagePart;

export type AiChatMessage = {
  role: AiChatMessageRole;
  content: string | AiChatContentPart[];
};

/** A message's text, without its pictures. */
export const aiMessageText = (content: AiChatMessage['content']): string =>
  typeof content === 'string' ? content : content.map((part) => (part.type === 'text' ? part.text : '')).filter(Boolean).join('\n');

export type AiChatJsonMode = {
  type: 'json_object';
};

export type AiChatRequest = {
  model: string;
  messages: AiChatMessage[];
  response_format?: AiChatJsonMode;
  max_tokens?: number;
  max_completion_tokens?: number;
  temperature?: number;
  /** Gives up on the provider after this long. Not sent to the provider. */
  timeoutMs?: number;
};

export type AiChatTokenUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
};

export type AiChatResponse = {
  id?: string;
  model?: string;
  choices?: Array<{
    message?: {
      role?: AiChatMessageRole;
      content?: string;
    };
    finish_reason?: string | null;
  }>;
  usage?: AiChatTokenUsage;
};

export type AiCallContext = {
  spendReservation?: import('../../types').ApiSpendReservation | null;
  correlationId: string;
  requestId: string;
  jobId?: string;
  featureKey: string;
  userId: string;
  anonymousUserId: string;
  tier: string;
  role: string;
  provider: string;
  model: string;
  callerId: string;
};
