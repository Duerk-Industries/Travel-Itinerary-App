// A stored task outlives the request that made it, and the grant's scopes can shrink in between
// (a traveler reconnects without costs, or their plan changes). So money is removed when a task is
// READ, against the caller's current rights, not when it was written.
import type { Task } from '@a2a-js/sdk';

const MONEY_KEYS = new Set(['estimatedCost', 'estimatedCostCurrency', 'cost', 'costCurrency', 'costs']);

const strip = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(strip);
  if (!value || typeof value !== 'object') return value;
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(source)) {
    if (MONEY_KEYS.has(key)) continue;
    out[key] = strip(entry);
  }
  // The trip context carries the trip currency only together with costs.
  if (source.schema === 'wb-trip-context/v1' && out.trip && typeof out.trip === 'object') delete (out.trip as Record<string, unknown>).currency;
  return out;
};

/** A copy of the task without monetary fields in its artifacts and status message. */
export const redactTaskCosts = <T extends Task>(task: T): T => {
  const copy = structuredClone(task) as T;
  for (const artifact of copy.artifacts ?? []) {
    for (const part of artifact.parts ?? []) {
      if (part.content?.$case === 'data') part.content = { $case: 'data', value: strip(part.content.value) };
    }
  }
  for (const part of copy.status?.message?.parts ?? []) {
    if (part.content?.$case === 'data') part.content = { $case: 'data', value: strip(part.content.value) };
  }
  return copy;
};
