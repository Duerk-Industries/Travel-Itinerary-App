// The A2A agent executor (plan tasks 5.3, 5.4). Work is bounded by the request: the skill runs
// inline, the finished task is persisted by the request handler (our TaskStore), and only then does
// the caller get its answer. Nothing runs after the response, so nothing is lost if the instance
// goes away, and there is no in-process job map.
import { randomUUID } from 'node:crypto';
import { Role, TaskState, type Message, type Part, type Task } from '@a2a-js/sdk';
import { AgentEvent, type AgentExecutor, type ExecutionEventBus, type RequestContext } from '@a2a-js/sdk/server';
import { logError } from '../../logger';
import { AgentToolError, describeToolError, requireScope, requireTripAccess } from '../mcp/access';
import { skillById, type Skill } from './skills';
import { authOf, contextIsAvailable, type TaskMeta } from './taskStore';

export const A2A_MAX_TEXT = 2000;

const dataPart = (value: unknown): Part => ({ content: { $case: 'data', value }, metadata: undefined, filename: '', mediaType: 'application/json' });
const textPart = (value: string): Part => ({ content: { $case: 'text', value }, metadata: undefined, filename: '', mediaType: 'text/plain' });

const agentMessage = (parts: Part[], taskId = '', contextId = ''): Message => ({
  messageId: randomUUID(), contextId, taskId, role: Role.ROLE_AGENT, parts, metadata: undefined, extensions: [], referenceTaskIds: [],
});

/** A plain reply with no task: used when the request is refused before any state would be kept. */
const refusal = (bus: ExecutionEventBus, error: unknown, contextId: string): void => {
  const info = describeToolError(error);
  bus.publish(AgentEvent.message(agentMessage([textPart(info.message), dataPart({ error: info })], '', contextId)));
  bus.finished();
};

const REJECTED_CODES = new Set(['INVALID_INPUT', 'INVALID_ITINERARY', 'INVALID_PATCH', 'FEATURE_DISABLED', 'RATE_LIMITED', 'DRAFT_NOT_FOUND', 'DRAFT_NOT_YOURS', 'DRAFT_SHARED', 'REVISION_CONFLICT', 'IDEMPOTENCY_CONFLICT', 'TIER_LIMIT_REACHED', 'PAST_TRIP_DATE', 'INSUFFICIENT_SCOPE', 'TRIP_NOT_FOUND', 'ENTITLEMENT', 'TRIP_FORBIDDEN']);

export class WanderBunniesExecutor implements AgentExecutor {
  async execute(ctx: RequestContext, bus: ExecutionEventBus): Promise<void> {
    const auth = authOf(ctx.context);
    const message = ctx.userMessage;
    const contextId = ctx.contextId;

    // 1. What was asked. Only JSON and text parts are understood.
    const data = message.parts.find((part) => part.content?.$case === 'data')?.content;
    const text = message.parts.filter((part) => part.content?.$case === 'text').map((part) => (part.content as { value: string }).value).join('\n').trim().slice(0, A2A_MAX_TEXT) || null;
    const raw = data?.$case === 'data' ? data.value : undefined;
    const requested = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : undefined;
    const skillId = typeof requested?.skill === 'string' ? requested.skill : typeof message.metadata?.skill === 'string' ? message.metadata.skill : '';
    const skill: Skill | undefined = skillById(skillId);
    if (!requested || !skill) {
      return refusal(bus, new AgentToolError('UNKNOWN_SKILL', 'Send a data part with a "skill" of trip-context, itinerary-intake, itinerary-feedback or share-itinerary.', 'See the skills in the Agent Card.'), contextId);
    }

    // 2. Authorization before any state exists: scope, then the live trip, then the context's binding.
    const parsed = skill.input.safeParse({ ...requested, skill: skill.id });
    if (!parsed.success) {
      const guidance = parsed.error.issues.slice(0, 10).map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
      return refusal(bus, new AgentToolError('INVALID_INPUT', 'The data part did not match the skill input.', `Fix and send again: ${guidance}`), contextId);
    }
    const input = parsed.data;
    try {
      requireScope(auth, skill.scope);
      await requireTripAccess(auth, input.tripId);
    } catch (error) {
      return refusal(bus, error, contextId);
    }
    if (ctx.task && ctx.task.metadata?.tripId !== input.tripId) {
      // A task never moves to another trip.
      return refusal(bus, new AgentToolError('TRIP_NOT_FOUND', 'Trip not found.', 'A task stays with the trip it started on. Start a new task for another trip.'), contextId);
    }
    if (!(await contextIsAvailable(contextId, auth, input.tripId))) {
      return refusal(bus, new AgentToolError('CONTEXT_NOT_AVAILABLE', 'That contextId cannot be used for this trip.', 'Leave contextId out to start a new context.'), contextId);
    }

    // 3. Run the skill and publish one complete task: persisted before the caller hears about it.
    const meta: TaskMeta = { tripId: input.tripId, skill: skill.id, messageId: message.messageId };
    const now = () => new Date().toISOString();
    const finish = (state: TaskState, statusText: string, artifacts: Task['artifacts'], extra: Record<string, unknown> = {}): void => {
      bus.publish(AgentEvent.task({
        id: ctx.taskId,
        contextId,
        status: { state, message: agentMessage([textPart(statusText)], ctx.taskId, contextId), timestamp: now() },
        artifacts,
        history: [],
        metadata: { ...(ctx.task?.metadata ?? {}), ...meta, ...extra },
      }));
      bus.finished();
    };
    try {
      const outcome = await skill.run(input, {
        auth,
        messageId: message.messageId,
        summary: text,
        previous: typeof ctx.task?.metadata?.draftId === 'string'
          ? { draftId: ctx.task.metadata.draftId, ...(typeof ctx.task.metadata.revision === 'number' ? { revision: ctx.task.metadata.revision } : {}) }
          : null,
      });
      const artifact = {
        artifactId: `${skill.id}-${message.messageId}`.slice(0, 200),
        name: skill.id,
        description: skill.name,
        parts: [dataPart(outcome.result)],
        metadata: undefined,
        extensions: [],
      };
      const artifacts = [...(ctx.task?.artifacts ?? []).filter((existing) => existing.artifactId !== artifact.artifactId), artifact];
      if (outcome.needsInput) finish(TaskState.TASK_STATE_INPUT_REQUIRED, outcome.needsInput, artifacts, outcome.taskMetadata);
      else finish(TaskState.TASK_STATE_COMPLETED, `${skill.name}: done.`, artifacts, outcome.taskMetadata);
    } catch (error) {
      const info = describeToolError(error);
      if (info.code === 'INTERNAL_ERROR') logError(`[agents.a2a] skill ${skill.id} failed`, error);
      const state = REJECTED_CODES.has(info.code) ? TaskState.TASK_STATE_REJECTED : TaskState.TASK_STATE_FAILED;
      finish(state, info.message, [{
        artifactId: `error-${message.messageId}`.slice(0, 200), name: 'error', description: 'Why the task did not complete',
        parts: [dataPart({ error: info })], metadata: undefined, extensions: [],
      }], {});
    }
  }

  /** Tasks finish inside their request, so a task that can still be cancelled is one waiting for input: cancelling changes only the task. Drafts already written stay. */
  async cancelTask(taskId: string, bus: ExecutionEventBus): Promise<void> {
    bus.publish(AgentEvent.statusUpdate({
      taskId,
      contextId: '',
      status: { state: TaskState.TASK_STATE_CANCELED, message: undefined, timestamp: new Date().toISOString() },
      metadata: undefined,
    }));
    bus.finished();
  }
}
