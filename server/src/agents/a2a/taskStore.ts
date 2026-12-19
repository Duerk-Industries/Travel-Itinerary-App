// The A2A task store (plan task 5.2/5.3), on our adapters. Possession of a task id grants nothing:
// every load and list is scoped to the calling grant, and the person must still be a traveler on the
// task's trip. A task that fails either check does not exist as far as the caller can tell.
import type { ListTasksRequest, ListTasksResponse, Task } from '@a2a-js/sdk';
import type { ServerCallContext, TaskStore } from '@a2a-js/sdk/server';
import * as db from '../../db';
import { logError } from '../../logger';
import type { AgentAuth } from '../auth/authenticateAgent';
import { requireTripAccess } from '../mcp/access';
import type { A2aTaskRecord } from '../store/agentAuthStoreTypes';

export const A2A_TASK_TTL_MS = 30 * 86_400_000;
export const AUTH_STATE_KEY = 'agentAuth';

/** The authenticated grant the transport put on the call. A call without one must never reach the store. */
export const authOf = (context: ServerCallContext): AgentAuth => {
  const auth = context.state.get(AUTH_STATE_KEY) as AgentAuth | undefined;
  if (!auth) throw new Error('A2A call without an authenticated grant');
  return auth;
};

const TERMINAL = new Set([3, 4, 5, 7]); // completed, failed, canceled, rejected
const STATE_NAMES: Record<number, string> = {
  0: 'TASK_STATE_UNSPECIFIED', 1: 'TASK_STATE_SUBMITTED', 2: 'TASK_STATE_WORKING', 3: 'TASK_STATE_COMPLETED', 4: 'TASK_STATE_FAILED',
  5: 'TASK_STATE_CANCELED', 6: 'TASK_STATE_INPUT_REQUIRED', 7: 'TASK_STATE_REJECTED', 8: 'TASK_STATE_AUTH_REQUIRED',
};
export const isTerminalState = (state: number | undefined): boolean => state !== undefined && TERMINAL.has(state);

/** Binary parts are never kept: the skills take text and JSON only. */
const withoutBinary = (task: Task): Task => {
  const copy = structuredClone(task);
  const scrub = (parts: Task['history'][number]['parts']) => parts.map((part) => (part.content?.$case === 'raw'
    ? { ...part, content: { $case: 'text' as const, value: '[binary content not kept]' } }
    : part));
  copy.history = (copy.history ?? []).map((message) => ({ ...message, parts: scrub(message.parts ?? []) }));
  return copy;
};

const encodeCursor = (updatedAt: string): string => Buffer.from(updatedAt).toString('base64url');
const decodeCursor = (token: string): string | undefined => {
  try {
    const value = Buffer.from(token, 'base64url').toString();
    return Number.isNaN(Date.parse(value)) ? undefined : value;
  } catch { return undefined; }
};

/** Task ids and metadata the executor sets on every task it publishes. */
export interface TaskMeta { tripId: string; skill: string; messageId?: string }

export class AgentTaskStore implements TaskStore {
  async save(task: Task, context: ServerCallContext): Promise<void> {
    const auth = authOf(context);
    const tripId = typeof task.metadata?.tripId === 'string' ? task.metadata.tripId : '';
    // Nothing is stored for a request that never named an accessible trip.
    if (!tripId) return;
    const store = db.agentAuthStore();
    const existing = await store.getA2aTask(task.id);
    if (existing && (existing.grantId !== auth.grantId || existing.tripId !== tripId || existing.contextId !== task.contextId)) {
      throw new Error('A2A task does not belong to this grant, trip and context');
    }
    const now = new Date();
    const state = task.status?.state ?? 0;
    await store.putA2aTask({
      id: task.id,
      userId: auth.userId,
      grantId: auth.grantId,
      tripId,
      contextId: task.contextId,
      state: STATE_NAMES[state] ?? 'TASK_STATE_UNSPECIFIED',
      skill: typeof task.metadata?.skill === 'string' ? task.metadata.skill : null,
      messageId: typeof task.metadata?.messageId === 'string' ? task.metadata.messageId.slice(0, 200) : null,
      task: withoutBinary(task) as unknown as Record<string, unknown>,
      createdAt: existing?.createdAt ?? now.toISOString(),
      updatedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + A2A_TASK_TTL_MS).toISOString(),
    });
  }

  /** The record, if this call may see it: same grant, same person, not expired, trip still accessible. */
  private async visible(record: A2aTaskRecord | null, auth: AgentAuth, checked: Map<string, boolean>): Promise<A2aTaskRecord | null> {
    if (!record || record.grantId !== auth.grantId || record.userId !== auth.userId || record.expiresAt <= new Date().toISOString()) return null;
    let allowed = checked.get(record.tripId);
    if (allowed === undefined) {
      allowed = await requireTripAccess(auth, record.tripId).then(() => true, () => false);
      checked.set(record.tripId, allowed);
    }
    return allowed ? record : null;
  }

  async load(taskId: string, context: ServerCallContext): Promise<Task | undefined> {
    const auth = authOf(context);
    const record = await this.visible(await db.agentAuthStore().getA2aTask(taskId), auth, new Map());
    return record ? (record.task as unknown as Task) : undefined;
  }

  async list(params: ListTasksRequest, context: ServerCallContext): Promise<ListTasksResponse> {
    const auth = authOf(context);
    const requested = params.pageSize ?? 50;
    const pageSize = Number.isFinite(requested) ? Math.min(100, Math.max(1, Math.floor(requested))) : 50;
    const checked = new Map<string, boolean>();
    const after = params.statusTimestampAfter ? Date.parse(params.statusTimestampAfter) : null;
    let before = params.pageToken ? decodeCursor(params.pageToken) : undefined;
    const kept: A2aTaskRecord[] = [];
    // Records the caller may not see, or that the filters drop, are skipped; keep reading until a page is full.
    for (let round = 0; round < 5 && kept.length <= pageSize; round += 1) {
      const rows = await db.agentAuthStore().listA2aTasks(auth.grantId, { contextId: params.contextId || undefined, before, limit: pageSize + 1 });
      for (const row of rows) {
        const record = await this.visible(row, auth, checked);
        if (!record) continue;
        if (params.status && (params.status as number) !== 0 && (record.task as unknown as Task).status?.state !== params.status) continue;
        if (after !== null && !(Date.parse(String((record.task as unknown as Task).status?.timestamp ?? '')) > after)) continue;
        kept.push(record);
      }
      if (rows.length < pageSize + 1) break;
      before = rows[rows.length - 1].updatedAt;
    }
    const page = kept.slice(0, pageSize);
    return {
      tasks: page.map((record) => {
        const task = structuredClone(record.task) as unknown as Task;
        if (!params.includeArtifacts) task.artifacts = [];
        return task;
      }),
      nextPageToken: kept.length > pageSize ? encodeCursor(page[page.length - 1].updatedAt) : '',
      pageSize,
      totalSize: page.length,
    };
  }
}

/** A context belongs to one grant and one trip for its whole life. Returns false when another grant or trip already uses it. */
export const contextIsAvailable = async (contextId: string, auth: AgentAuth, tripId: string): Promise<boolean> => {
  try {
    const rows = await db.agentAuthStore().listA2aTasksByContext(contextId, 20);
    return rows.every((row) => row.grantId === auth.grantId && row.tripId === tripId);
  } catch (error) {
    logError('[agents.a2a] context check failed', error);
    return false;
  }
};
