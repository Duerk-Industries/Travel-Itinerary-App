import { findApiRequestPricingUsd } from '../config/apiLimits';
import axios from 'axios';
import { reserveApiUsageOrThrow } from './usageLimiter';
import { recordUsage } from '../services/entitlementService';
import { AdvanceSpendError, claimProviderSpend, getApiBudgetWindowKey, hasMeteredTokenUsage, quoteAiSpend, reserveAiSpend, reserveProviderSpendBatch, settleProviderAttempt, type ProviderAttemptAttribution } from './providerBudgeting';

import type { OpenAiMessage } from '../ai/providers/openaiContent';

export type OpenAiChatCompletionRequest = {
  model: string;
  messages: OpenAiMessage[];
  response_format?: {
    type: 'json_object';
  };
  temperature?: number;
  max_tokens?: number;
  max_completion_tokens?: number;
};

export type OpenAiChatCompletionResponse = {
  id?: string;
  choices?: Array<{
    message?: {
      content?: string;
    };
  }>;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
};

type OpenAiUsageContext = {
  userId: string;
  windowKey?: string | null;
  metadata?: Record<string, unknown>;
};

const getMonthWindowKey = (): string => {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
};

const normalizeAxiosError = (error: unknown): Error => {
  if (!axios.isAxiosError(error)) return error instanceof Error ? error : new Error(String(error));
  const status = error.response?.status;
  const responseData = error.response?.data;
  const providerMessage =
    typeof responseData === 'object' && responseData !== null
      ? String((responseData as any).error?.message ?? (responseData as any).message ?? '')
      : typeof responseData === 'string'
        ? responseData
        : '';
  const message = [
    status ? `OpenAI request failed with status ${status}` : error.message,
    providerMessage,
  ].filter(Boolean).join(': ');
  const enriched = new Error(message);
  enriched.name = error.name;
  (enriched as any).status = status;
  (enriched as any).responseData = responseData;
  (enriched as any).originalStack = error.stack;
  return enriched;
};

// Whisper transcription (audio in, plain text out) — a different request shape than the
// chat-completion endpoint above (multipart form data, not JSON), so it isn't routed through the
// resolveProvider/AiChatProvider abstraction used elsewhere; this is OpenAI-specific by design,
// same as the direct getEnvValue('OPENAI_API_KEY') usage in ai/providers/openaiProvider.ts.
export const postOpenAiAudioTranscription = async (params: {
  caller: string;
  apiKey: string;
  audio: Buffer;
  mimeType: string;
  filename: string;
  model?: string;
}): Promise<{ text: string }> => {
  await reserveApiUsageOrThrow({ provider: 'OPENAI', caller: params.caller });
  const price = findApiRequestPricingUsd('OPENAI_AUDIO_MAX');
  const [reservation] = await reserveProviderSpendBatch([{provider:'OPENAI',amountMicros:price == null ? null : Math.ceil(price*1_000_000)}]);
  await claimProviderSpend(reservation);
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(params.audio)], { type: params.mimeType }), params.filename);
  form.append('model', params.model ?? 'whisper-1');
  let response;
  try {
    response = await axios.post<{ text: string }>(
      'https://api.openai.com/v1/audio/transcriptions',
      form,
      { headers: { Authorization: `Bearer ${params.apiKey}` } }
    );
  } catch (error) {
    await settleProviderAttempt({provider:'OPENAI',reservation,caller:params.caller,unitType:'request',outcome:'failed',usageKnown:false}).catch(() => undefined);
    throw normalizeAxiosError(error);
  }
  await settleProviderAttempt({provider:'OPENAI',reservation,caller:params.caller,unitType:'request',costPerRequestUsd:price});
  return response.data;
};

export const postOpenAiChatCompletion = async (params: {
  caller: string;
  apiKey: string;
  payload: OpenAiChatCompletionRequest;
  usageContext?: OpenAiUsageContext;
  skipApiUsageReservation?: boolean;
  /** Cost-ledger attribution; always passed by the provider registry, even when usage accounting is off. */
  attribution?: ProviderAttemptAttribution;
  spendReservation?: import('../types').ApiSpendReservation | null;
  timeoutMs?: number;
}): Promise<OpenAiChatCompletionResponse> => {
  if (!params.skipApiUsageReservation) {
    await reserveApiUsageOrThrow({ provider: 'OPENAI', caller: params.caller, spendAlreadyReserved: Boolean(params.spendReservation) });
  }
  const metadata = params.usageContext?.metadata ?? {};
  const attribution: ProviderAttemptAttribution = {
    caller: params.caller,
    userId: params.attribution?.userId ?? params.usageContext?.userId ?? null,
    featureKey: params.attribution?.featureKey ?? (typeof metadata.featureKey === 'string' ? metadata.featureKey : null),
    tripId: params.attribution?.tripId ?? (typeof metadata.tripId === 'string' ? metadata.tripId : null),
  };
  const payload = {...params.payload};
  if (payload.max_tokens == null && payload.max_completion_tokens == null) {
    if (/^gpt-5(?:\.|$|-)|^o\d/i.test(payload.model)) payload.max_completion_tokens = 2048; else payload.max_tokens = 2048;
  }
  const reservation = params.spendReservation ?? await reserveAiSpend('OPENAI',payload);
  const quote = quoteAiSpend('OPENAI',payload);
  if (reservation && (reservation.provider !== 'OPENAI' || quote === null || reservation.amountMicros < quote)) throw new AdvanceSpendError('The spend reservation does not cover this request.');
  await claimProviderSpend(reservation);
  let response;
  try {
    response = await axios.post<OpenAiChatCompletionResponse>(
      'https://api.openai.com/v1/chat/completions',
      payload,
      {
        ...(params.timeoutMs ? { timeout: params.timeoutMs } : {}),
        headers: {
          Authorization: `Bearer ${params.apiKey}`,
          'Content-Type': 'application/json',
        },
      }
    );
  } catch (error) {
    await settleProviderAttempt({
      ...attribution,
      provider: 'OPENAI',
      unitType: 'tokens',
      model: params.payload.model,
      outcome: 'failed',
      reservation,
      usageKnown: false,
    }).catch(() => undefined);
    throw normalizeAxiosError(error);
  }
  const usage = response.data?.usage;
  // Keyed by OpenAI's response ID so a replayed settlement cannot count twice.
  const settlement = await settleProviderAttempt({
    ...attribution,
    provider: 'OPENAI',
    attemptId: response.data?.id,
    reservation,
    usageKnown: hasMeteredTokenUsage(usage),
    unitType: 'tokens',
    model: params.payload.model,
    promptTokens: usage?.prompt_tokens ?? 0,
    completionTokens: usage?.completion_tokens ?? 0,
  });
  const estimatedCostMicrosUsd = settlement.estimatedCostMicros;
  if (params.usageContext?.userId && !settlement.duplicate) {
    const windowKey = params.usageContext.windowKey ?? getMonthWindowKey();
    const budgetWindowKey = getApiBudgetWindowKey();
    const baseMetadata = {
      windowKey,
      budgetWindowKey,
      provider: 'OPENAI',
      caller: params.caller,
      model: params.payload.model,
      ...(params.usageContext.metadata ?? {}),
    };
    await recordUsage(params.usageContext.userId, 'api_calls_openai', 1, baseMetadata);
    if ((usage?.prompt_tokens ?? 0) > 0) {
      await recordUsage(params.usageContext.userId, 'openai_prompt_tokens', usage?.prompt_tokens ?? 0, baseMetadata);
    }
    if ((usage?.completion_tokens ?? 0) > 0) {
      await recordUsage(
        params.usageContext.userId,
        'openai_completion_tokens',
        usage?.completion_tokens ?? 0,
        baseMetadata
      );
    }
    if ((usage?.total_tokens ?? 0) > 0) {
      await recordUsage(params.usageContext.userId, 'openai_tokens', usage?.total_tokens ?? 0, baseMetadata);
    }
    if ((estimatedCostMicrosUsd ?? 0) > 0) {
      const costMetadata = {
        ...baseMetadata,
        estimatedCostMicrosUsd,
        estimatedCostUsd: estimatedCostMicrosUsd! / 1_000_000,
      };
      await recordUsage(
        params.usageContext.userId,
        'openai_estimated_cost_micros_usd',
        estimatedCostMicrosUsd ?? 0,
        costMetadata
      );
    }
  }
  return response.data;
};

