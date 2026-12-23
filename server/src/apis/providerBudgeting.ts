import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import {
  findApiRequestPricingUsd,
  getApiBudgetProviderConfig,
  getApiLimitsConfig,
  normalizeApiLimitKeyPart,
} from '../config/apiLimits';
import {
  claimApiSpendReservation,
  reserveApiSpendBatch,
  settleApiSpendReservation,
  getApiCostCounter,
  incrementApiCostCounter,
  insertProviderCostLedgerEntry,
  listApiCostCounters,
  resetApiCostCounters as resetStoredApiCostCounters,
} from '../db';
import { logError, logInfo } from '../logger';
import { incrementMetric } from '../metrics';
import { getRequestContext } from '../requestContext';
import type { ApiSpendReservation, ProviderCostLedgerEntry } from '../types';
import { isAccountErased } from '../services/privacyRightsService';

export { getApiRequestPricingUsd } from '../config/apiLimits';

const MICROS_PER_USD = 1_000_000;

const formatMonthWindowKey = (now = new Date()): string => {
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
};

const toUsdMicros = (usd: number): number => Math.floor(usd * MICROS_PER_USD);
const TRACKED_OPENAI_MODELS = ['gpt-4o-mini', 'gpt-5.6-luna'] as const;

export const getApiBudgetWindowKey = (now = new Date()): string => formatMonthWindowKey(now);

export const estimateAiCostMicros = (params: {
  provider: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
}): number | null => {
  const providerConfig = getApiBudgetProviderConfig(params.provider);
  const modelPricing = providerConfig?.models?.[normalizeApiLimitKeyPart(params.model)];
  if (!modelPricing) return null;
  return Math.ceil(
    params.promptTokens * modelPricing.inputCostPer1MTokensUsd +
      params.completionTokens * modelPricing.outputCostPer1MTokensUsd
  );
};

export const estimateOpenAiCostMicros = (params: {
  model: string;
  promptTokens: number;
  completionTokens: number;
}): number | null =>
  estimateAiCostMicros({
    provider: 'OPENAI',
    ...params,
  });

export const recordApiCost = async (params: {
  provider: string;
  windowKey?: string;
  amountMicros: number;
}): Promise<number> => {
  const provider = normalizeApiLimitKeyPart(params.provider);
  const windowKey = params.windowKey ?? getApiBudgetWindowKey();
  const amountMicros = Math.max(0, Math.round(params.amountMicros));
  if (amountMicros <= 0) {
    return getApiCostCounter(provider, windowKey);
  }
  return incrementApiCostCounter(provider, windowKey, amountMicros);
};

// USD-per-request providers (SerpAPI, Wikimedia, Google Routes, etc.) have no token counts to
// price against, so cost is just the configured flat rate for that provider.
export const estimateRequestCostMicros = (costPerRequestUsd: number): number =>
  Math.ceil(Math.max(0, Number(costPerRequestUsd) || 0) * MICROS_PER_USD);

// ── Trusted settlement (analytics Phase 3) ──────────────────────────────────
// Every billable provider attempt is settled exactly once here: one
// provider_cost_ledger row per attempt ID (attribution, units, price version,
// cost status), then the monthly api_cost_counters budget row. A replayed
// attempt ID is ignored, so retries and duplicate code paths cannot double
// count. recordApiCost stays as the counter-only primitive for synthetic
// budget buckets (e.g. SHADOW_PARSE) whose spend is already in the ledger
// under the real provider.

export type ProviderAttemptAttribution = {
  /** Initiating account. Falls back to the request context; 'system'/'anonymous'/empty → system. */
  userId?: string | null;
  tripId?: string | null;
  featureKey?: string | null;
  caller?: string | null;
};

export type SettleProviderAttemptInput = ProviderAttemptAttribution & {
  provider: string;
  /** Stable ID such as the provider response ID; random when the provider gives none. */
  attemptId?: string | null;
  unitType: 'tokens' | 'request';
  model?: string | null;
  promptTokens?: number;
  completionTokens?: number;
  requestUnits?: number;
  /** Per-request price override (USD); otherwise read from api-limits.yaml requestPricing. */
  costPerRequestUsd?: number | null;
  cacheStatus?: ProviderCostLedgerEntry['cacheStatus'];
  outcome?: ProviderCostLedgerEntry['outcome'];
  windowKey?: string;
  reservation?: ApiSpendReservation | null;
  /** False for a timeout or a successful response without metering. */
  usageKnown?: boolean;
};

export type SettleProviderAttemptResult = {
  attemptId: string;
  duplicate: boolean;
  costStatus: ProviderCostLedgerEntry['costStatus'];
  estimatedCostMicros: number | null;
  /** Budget counter total after this settlement, when a positive cost was counted. */
  counterTotalMicros?: number;
};

const NON_ACCOUNT_USER_IDS = new Set(['system', 'anonymous', 'unknown']);

const resolveAttributedUserId = async (explicit: string | null | undefined): Promise<string | null> => {
  const candidate = (explicit ?? getRequestContext()?.userId ?? '').trim();
  if (!candidate || NON_ACCOUNT_USER_IDS.has(candidate)) return null;
  // A job that finishes after its account was deleted must not re-link spend to it.
  const erased = await isAccountErased(candidate).catch(() => false);
  return erased ? null : candidate;
};

const safeCount = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
};

const priceTokens = (provider: string, model: string | null, promptTokens: number, completionTokens: number) => {
  if (!model) return { micros: null, priceVersion: null };
  const pricing = getApiBudgetProviderConfig(provider)?.models?.[normalizeApiLimitKeyPart(model)];
  if (!pricing) return { micros: null, priceVersion: null };
  return {
    micros: Math.ceil(promptTokens * pricing.inputCostPer1MTokensUsd + completionTokens * pricing.outputCostPer1MTokensUsd),
    priceVersion: `${provider}/${model}@${pricing.inputCostPer1MTokensUsd}/${pricing.outputCostPer1MTokensUsd}`,
  };
};

export const settleProviderAttempt = async (input: SettleProviderAttemptInput): Promise<SettleProviderAttemptResult> => {
  const provider = normalizeApiLimitKeyPart(input.provider);
  const windowKey = input.reservation?.windowKey ?? input.windowKey ?? getApiBudgetWindowKey();
  const attemptId = input.reservation ? `${provider}:${input.reservation.id}` : input.attemptId?.trim() ? `${provider}:${input.attemptId.trim()}` : `${provider}:${randomUUID()}`;
  const outcome = input.outcome ?? 'success';
  const promptTokens = safeCount(input.promptTokens);
  const completionTokens = safeCount(input.completionTokens);
  const requestUnits = input.unitType === 'request' ? Math.max(1, safeCount(input.requestUnits ?? 1)) : 0;
  const model = input.model?.trim() || null;

  let estimatedCostMicros: number | null;
  let priceVersion: string | null = null;
  if (input.usageKnown === false) {
    estimatedCostMicros = null;
  } else if (input.unitType === 'tokens') {
    if (outcome === 'failed' && promptTokens + completionTokens === 0) {
      estimatedCostMicros = 0; // no usage reported: providers do not bill these
    } else {
      const priced = priceTokens(provider, model, promptTokens, completionTokens);
      estimatedCostMicros = priced.micros;
      priceVersion = priced.priceVersion;
    }
  } else {
    const price = input.costPerRequestUsd ?? findApiRequestPricingUsd(provider);
    estimatedCostMicros = price == null ? null : estimateRequestCostMicros(price) * requestUnits;
    priceVersion = price == null ? null : `${provider}@${price}/request`;
  }
  const costStatus: ProviderCostLedgerEntry['costStatus'] =
    estimatedCostMicros == null ? 'unknown' : estimatedCostMicros > 0 ? 'estimated' : 'not_billable';

  const userId = await resolveAttributedUserId(input.userId);
  const entry: ProviderCostLedgerEntry = {
    attemptId,
    occurredAt: new Date().toISOString(),
    windowKey,
    provider,
    model,
    caller: input.caller ?? null,
    featureKey: input.featureKey ?? input.caller ?? null,
    userId,
    tripId: userId ? input.tripId ?? null : null,
    attribution: userId ? 'user' : 'system',
    unitType: input.unitType,
    promptTokens,
    completionTokens,
    requestUnits,
    cacheStatus: input.cacheStatus ?? 'none',
    outcome,
    costStatus,
    estimatedCostMicros,
    priceVersion,
  };

  let inserted = true;
  try {
    inserted = await insertProviderCostLedgerEntry(entry);
  } catch (err) {
    // Never silently understate spend: keep counting the budget and surface the gap.
    incrementMetric('cost_ledger.settlement_failed', { provider });
    logError('[cost-ledger] failed to settle provider attempt', { provider, attemptId, error: err instanceof Error ? err.message : String(err) });
  }
  if (input.reservation && estimatedCostMicros !== null && estimatedCostMicros > input.reservation.amountMicros) {
    incrementMetric('api_spend.reservation_overrun',{provider});
    logError('[api-spend] provider usage exceeded its configured allowance',{provider});
  }
  const reservationTotal = input.reservation ? await settleApiSpendReservation(input.reservation.id, estimatedCostMicros) : undefined;
  for (const related of input.reservation?.related ?? []) await settleApiSpendReservation(related.id,estimatedCostMicros);
  if (!inserted) {
    incrementMetric('cost_ledger.duplicate_attempt', { provider });
    return { attemptId, duplicate: true, costStatus, estimatedCostMicros };
  }
  incrementMetric('cost_ledger.settled', { provider, costStatus });
  if (input.reservation) return {attemptId, duplicate: false, costStatus, estimatedCostMicros, counterTotalMicros: reservationTotal};
  if ((estimatedCostMicros ?? 0) > 0) {
    const counterTotalMicros = await recordApiCost({ provider, windowKey, amountMicros: estimatedCostMicros ?? 0 });
    return { attemptId, duplicate: false, costStatus, estimatedCostMicros, counterTotalMicros };
  }
  return { attemptId, duplicate: false, costStatus, estimatedCostMicros };
};

// Settles one request-priced call. Providers explicitly priced at $0 in api-limits.yaml are
// skipped entirely so free APIs (weather, airports, ...) add no ledger or counter writes;
// providers missing from requestPricing are recorded with an unknown cost, never as free.
export const recordProviderRequestCost = async (params: ProviderAttemptAttribution & {
  provider: string;
  costPerRequestUsd?: number;
  windowKey?: string;
}): Promise<number | undefined> => {
  const provider = normalizeApiLimitKeyPart(params.provider);
  const price = params.costPerRequestUsd ?? findApiRequestPricingUsd(provider);
  if (price === 0) return undefined;
  const [reservation] = await reserveProviderSpendBatch([{provider,amountMicros:price == null ? null : estimateRequestCostMicros(price),windowKey:params.windowKey}]);
  const result = await settleProviderAttempt({
    ...params,
    reservation,
    provider,
    unitType: 'request',
    requestUnits: 1,
    costPerRequestUsd: price,
  });
  return result.counterTotalMicros;
};

export const getCurrentApiBudgetStatus = async (provider: string): Promise<{
  provider: string;
  windowKey: string;
  monthlyBudgetUsd: number | null;
  alertThresholdPercent: number | null;
  estimatedSpendMicrosUsd: number;
  estimatedSpendUsd: number;
  budgetUsagePercent: number | null;
  isOverBudget: boolean;
}> => {
  const normalizedProvider = normalizeApiLimitKeyPart(provider);
  const providerConfig = getApiBudgetProviderConfig(normalizedProvider);
  const windowKey = getApiBudgetWindowKey();
  const estimatedSpendMicrosUsd = await getApiCostCounter(normalizedProvider, windowKey);
  const monthlyBudgetUsd = providerConfig?.monthlyBudgetUsd ?? null;
  const monthlyBudgetMicrosUsd = monthlyBudgetUsd == null ? null : toUsdMicros(monthlyBudgetUsd);
  const budgetUsagePercent =
    monthlyBudgetMicrosUsd && monthlyBudgetMicrosUsd > 0
      ? (estimatedSpendMicrosUsd / monthlyBudgetMicrosUsd) * 100
      : null;

  return {
    provider: normalizedProvider,
    windowKey,
    monthlyBudgetUsd,
    alertThresholdPercent: providerConfig?.alertThresholdPercent ?? null,
    estimatedSpendMicrosUsd,
    estimatedSpendUsd: estimatedSpendMicrosUsd / MICROS_PER_USD,
    budgetUsagePercent,
    isOverBudget: monthlyBudgetMicrosUsd != null && estimatedSpendMicrosUsd >= monthlyBudgetMicrosUsd,
  };
};

export const getApiBudgetSummary = async (): Promise<
  Array<{
    provider: string;
    windowKey: string;
    monthlyBudgetUsd: number | null;
    alertThresholdPercent: number | null;
    estimatedSpendMicrosUsd: number;
    estimatedSpendUsd: number;
    budgetUsagePercent: number | null;
    isOverBudget: boolean;
  }>
> => {
  const configProviders = Object.keys(getApiLimitsConfig().budgeting ?? {});
  const counters = await listApiCostCounters();
  const countersByProvider = new Map<string, Map<string, number>>();
  for (const counter of counters) {
    const byWindow = countersByProvider.get(counter.provider) ?? new Map<string, number>();
    byWindow.set(counter.windowKey, counter.amountMicros);
    countersByProvider.set(counter.provider, byWindow);
  }

  const windowKey = getApiBudgetWindowKey();
  return configProviders.map((provider) => {
    const providerConfig = getApiBudgetProviderConfig(provider);
    const estimatedSpendMicrosUsd = countersByProvider.get(provider)?.get(windowKey) ?? 0;
    const monthlyBudgetUsd = providerConfig?.monthlyBudgetUsd ?? null;
    const monthlyBudgetMicrosUsd = monthlyBudgetUsd == null ? null : toUsdMicros(monthlyBudgetUsd);
    const budgetUsagePercent =
      monthlyBudgetMicrosUsd && monthlyBudgetMicrosUsd > 0
        ? (estimatedSpendMicrosUsd / monthlyBudgetMicrosUsd) * 100
        : null;
    return {
      provider,
      windowKey,
      monthlyBudgetUsd,
      alertThresholdPercent: providerConfig?.alertThresholdPercent ?? null,
      estimatedSpendMicrosUsd,
      estimatedSpendUsd: estimatedSpendMicrosUsd / MICROS_PER_USD,
      budgetUsagePercent,
      isOverBudget: monthlyBudgetMicrosUsd != null && estimatedSpendMicrosUsd >= monthlyBudgetMicrosUsd,
    };
  });
};

export const resetApiBudgetSummaries = async (): Promise<void> => {
  await resetStoredApiCostCounters();
};

export const logMissingApiPricingConfigurationWarnings = (): void => {
  const openAiBudgeting = getApiBudgetProviderConfig('OPENAI');
  for (const model of TRACKED_OPENAI_MODELS) {
    const normalizedModel = normalizeApiLimitKeyPart(model);
    if (!openAiBudgeting?.models?.[normalizedModel]) {
      logInfo(
        `[startup] Warning: missing OPENAI pricing config for model=${normalizedModel} in api-limits.yaml budgeting.OPENAI.models`
      );
    }
  }

  for (const [provider, budgeting] of Object.entries(getApiLimitsConfig().budgeting ?? {})) {
    if (budgeting.monthlyBudgetUsd != null && Object.keys(budgeting.models ?? {}).length === 0) {
      logInfo(
        `[startup] Warning: provider=${provider} has a monthly budget configured but no model pricing entries in api-limits.yaml`
      );
    }
  }
};


const spendAlerts = new Set<string>();

export class AdvanceSpendError extends Error {
  readonly code = 'API_BUDGET_EXCEEDED';
  constructor(message: string) { super(message); this.name = 'AdvanceSpendError'; }
}

/** Each quote is a distinct dispatch attempt. Persist the complete batch before starting any work. */
export const reserveProviderSpendBatch = async (quotes: Array<{provider:string; amountMicros:number|null; windowKey?:string; limitMicros?:number|null}>): Promise<Array<ApiSpendReservation|null>> => {
  if (!quotes.length || quotes.length > 64) throw new Error('Reserve between 1 and 64 provider attempts');
  const reservations: Array<ApiSpendReservation|null> = quotes.map(quote => {
    const provider = normalizeApiLimitKeyPart(quote.provider), budget = getApiBudgetProviderConfig(provider)?.monthlyBudgetUsd;
    const configuredLimit = budget == null ? null : Math.floor(budget*MICROS_PER_USD);
    const limitMicros = quote.limitMicros == null ? configuredLimit : configuredLimit === null ? quote.limitMicros : Math.min(configuredLimit,quote.limitMicros);
    if (quote.amountMicros === null) {
      if (limitMicros !== null || spendScopes.getStore()?.length) throw new AdvanceSpendError(`No bounded price configured for provider=${provider}; paid work was not started`);
      return null;
    }
    if (!Number.isSafeInteger(quote.amountMicros) || quote.amountMicros < 0 || limitMicros !== null && (!Number.isSafeInteger(limitMicros) || limitMicros < 0)) throw new Error('Invalid spend reservation amount');
    return {id:randomUUID(),provider,windowKey:quote.windowKey ?? getApiBudgetWindowKey(),amountMicros:quote.amountMicros,limitMicros};
  });
  const scopes = spendScopes.getStore() ?? [];
  for (const reservation of reservations) if (reservation) reservation.related = scopes.filter(scope => normalizeApiLimitKeyPart(scope.provider) !== reservation.provider).map(scope => ({
    id:randomUUID(), provider:normalizeApiLimitKeyPart(scope.provider),windowKey:scope.windowKey ?? reservation.windowKey,amountMicros:reservation.amountMicros,limitMicros:scope.limitMicros,
  }));
  const priced = reservations.filter((row): row is ApiSpendReservation => row !== null);
  if (priced.length && !await reserveApiSpendBatch(priced.flatMap(row => { const {related,...base} = row; return [base,...related ?? []]; }))) throw new AdvanceSpendError('The provider budget cannot cover this work. Continue with manual review or try later.');
  for (const row of priced) {
    const threshold = getApiBudgetProviderConfig(row.provider)?.alertThresholdPercent ?? 80;
    const key = `${row.provider}:${row.windowKey}:${row.limitMicros}:${threshold}`;
    if (row.limitMicros === null || row.limitMicros <= 0 || spendAlerts.has(key)) continue;
    try {
      const total = await getApiCostCounter(row.provider,row.windowKey);
      if (total*100 >= row.limitMicros*threshold) {
        if (spendAlerts.size >= 512) spendAlerts.clear();
        spendAlerts.add(key); incrementMetric('api_spend.threshold',{provider:row.provider});
        logInfo(`[api-spend] budget alert threshold reached provider=${row.provider} window=${row.windowKey} threshold=${threshold}%`);
      }
    } catch { incrementMetric('api_spend.alert_failed',{provider:row.provider}); }
  }
  return reservations;
};

type QuotedPart = { type: string; width?: number; height?: number; [key: string]: unknown };
type QuotedContent = string | QuotedPart[];

// Providers charge for a picture by its size, not by the length of its encoded data. These are upper
// estimates of each provider's published rule; gpt-4o-mini charges far more per picture than the others.
const imageTokenAllowance = (provider: string, width: number, height: number): number => {
  const tiles = (size: number) => Math.ceil(Math.max(1, width) / size) * Math.ceil(Math.max(1, height) / size);
  if (normalizeApiLimitKeyPart(provider) === 'ANTHROPIC') return Math.max(Math.ceil(width * height / 750), tiles(28)) + 64;
  if (normalizeApiLimitKeyPart(provider) === 'GEMINI') return Math.max(1, tiles(768)) * 258 + 1024;
  return 2833 + 5667 * Math.max(4, tiles(512));
};

/** The same messages with every picture's data left out, and the tokens those pictures may cost. */
const splitImages = (provider: string, messages: Array<{role:string;content:QuotedContent}>): { text: unknown[]; imageTokens: number } => {
  let imageTokens = 0;
  const text = messages.map((message) => typeof message.content === 'string' ? message : {
    ...message,
    content: message.content.map((part) => {
      if (part.type !== 'image' && part.type !== 'image_url') return part;
      // A picture already in OpenAI's form no longer carries its size; 1024 px a side covers what this app sends.
      imageTokens += imageTokenAllowance(provider, Number(part.width) || 1024, Number(part.height) || 1024);
      return { type: 'image' };
    }),
  });
  return { text, imageTokens };
};

/** UTF-8 bytes plus framing is a deliberately conservative text-input token allowance; pictures are counted by size. */
export const quoteAiSpend = (provider: string, request: {model:string; messages: Array<{role:string;content:QuotedContent}>; max_tokens?:number;max_completion_tokens?:number}): number | null => {
  for (const cap of [request.max_tokens,request.max_completion_tokens]) if (cap !== undefined && (!Number.isSafeInteger(cap) || cap < 1 || cap > 1_000_000)) throw new Error('Invalid bounded AI output token count');
  const output = Math.max(request.max_completion_tokens ?? 0, request.max_tokens ?? 0) || 2048;
  if (!Number.isSafeInteger(output) || output < 1 || output > 1_000_000) throw new Error('Invalid bounded AI output token count');
  const pricing = getApiBudgetProviderConfig(provider)?.models?.[normalizeApiLimitKeyPart(request.model)];
  const { text, imageTokens } = splitImages(provider, request.messages);
  return pricing ? Math.ceil((Buffer.byteLength(JSON.stringify(text),'utf8')+imageTokens+1024+request.messages.length*32)*pricing.inputCostPer1MTokensUsd+output*pricing.outputCostPer1MTokensUsd) : null;
};
export const reserveAiSpend = async (provider:string, request: Parameters<typeof quoteAiSpend>[1]) =>
  (await reserveProviderSpendBatch([{provider,amountMicros:quoteAiSpend(provider,request)}]))[0];

/** Only release work known not to have been dispatched. Never run expiry-based refunds. */
export const releaseUndispatchedSpend = async (reservation: ApiSpendReservation | null | undefined) => {
  if (reservation) for (const row of [reservation,...reservation.related ?? []]) await settleApiSpendReservation(row.id,0,true);
};


type SpendScope = {provider:string;limitMicros:number;windowKey?:string};
const spendScopes = new AsyncLocalStorage<SpendScope[]>();
/** Durable scope counters accumulate all attempts across retries, processes and background tasks. */
export const withSpendScope = <T>(scope: SpendScope, work: () => Promise<T>): Promise<T> => {
  if (!Number.isSafeInteger(scope.limitMicros) || scope.limitMicros < 0) throw new Error('Invalid job spend ceiling');
  const parents = spendScopes.getStore() ?? [];
  const parent = parents.find(parent => parent.provider === scope.provider);
  if (parent) scope = {...scope,limitMicros:Math.min(scope.limitMicros,parent.limitMicros),windowKey:parent.windowKey ?? scope.windowKey};
  return spendScopes.run([...parents.filter(parent => parent.provider !== scope.provider),scope],work);
};

export const claimProviderSpend = async (reservation:ApiSpendReservation|null|undefined): Promise<void> => {
  if (reservation) for (const row of [reservation,...reservation.related ?? []]) if (!await claimApiSpendReservation(row.id)) throw new AdvanceSpendError('This spend reservation has already been used. A retry requires a new reservation.');
};

export const hasMeteredTokenUsage = (usage: {prompt_tokens?:number;completion_tokens?:number}|null|undefined): boolean =>
  Boolean(usage && [usage.prompt_tokens,usage.completion_tokens].every(value => Number.isSafeInteger(value) && value! >= 0));
