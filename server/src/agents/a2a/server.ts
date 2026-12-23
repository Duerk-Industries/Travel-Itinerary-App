// The A2A endpoint (plan task 5.3): POST /a2a, JSON-RPC, A2A 1.0. The SDK owns the protocol (method
// names, wire shapes, task states, errors); everything here is authentication, authorization and
// persistence around it.
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import express from 'express';
import { offeredAgentScopes } from '../auth/scopes';
import { DefaultRequestHandler, defaultServerCallContextBuilder, type ServerCallContext, type User } from '@a2a-js/sdk/server';
import { agentCardHandler, jsonRpcHandler } from '@a2a-js/sdk/server/express';
import type { CancelTaskRequest, GetTaskRequest, ListTasksRequest, ListTasksResponse, SendMessageRequest, Task, Message } from '@a2a-js/sdk';
import { logError } from '../../logger';
import { A2A_RESOURCE, authenticateAgentFor, getAgentAuth, type AgentAuth } from '../auth/authenticateAgent';
import { mayReadCosts } from '../mcp/access';
import { agentCallRateLimit } from '../mcp/server';
import { buildAgentCard, buildAgentCardJson } from './agentCard';
import { WanderBunniesExecutor } from './executor';
import { redactTaskCosts } from './redact';
import { AUTH_STATE_KEY, AgentTaskStore, authOf } from './taskStore';

/** Same envelope ceiling as MCP: a 256 KiB itinerary plus its wrapper. */
export const A2A_BODY_LIMIT = '320kb';

class GrantUser implements User {
  constructor(public readonly auth: AgentAuth) {}
  get isAuthenticated(): boolean { return true; }
  get userName(): string { return this.auth.grantId; }
}

/** Money is removed from what a caller reads, against their current rights, not when it was stored. */
class WanderBunniesRequestHandler extends DefaultRequestHandler {
  private async redact<T extends Task>(task: T, context: ServerCallContext): Promise<T> {
    return (await mayReadCosts(authOf(context))) ? task : redactTaskCosts(task);
  }

  override async sendMessage(params: SendMessageRequest, context: ServerCallContext): Promise<Message | Task> {
    const result = await super.sendMessage(params, context);
    // A Message has no artifacts; a Task is read back through the same filter as GetTask.
    return 'status' in result ? this.redact(result as Task, context) : result;
  }

  override async getTask(params: GetTaskRequest, context: ServerCallContext): Promise<Task> {
    return this.redact(await super.getTask(params, context), context);
  }

  override async listTasks(params: ListTasksRequest, context: ServerCallContext): Promise<ListTasksResponse> {
    const response = await super.listTasks(params, context);
    const allowed = await mayReadCosts(authOf(context));
    return allowed ? response : { ...response, tasks: response.tasks.map((task) => redactTaskCosts(task)) };
  }

  override async cancelTask(params: CancelTaskRequest, context: ServerCallContext): Promise<Task> {
    return this.redact(await super.cancelTask(params, context), context);
  }
}

let handlers: { card: RequestHandler; rpc: RequestHandler } | null = null;
const build = () => {
  if (handlers) return handlers;
  const requestHandler = new WanderBunniesRequestHandler(
    buildAgentCard(),
    new AgentTaskStore(),
    new WanderBunniesExecutor(),
    undefined, undefined, undefined, undefined, undefined,
    // Tasks end inside their request: never hold an event bus in memory for a later one.
    { keepBusAliveStates: [] },
  );
  handlers = {
    card: agentCardHandler({ agentCardProvider: async () => buildAgentCardJson((await offeredAgentScopes()).filter(scope => scope !== 'blog:photos')) as never, cache: { maxAge: 300 } }),
    rpc: jsonRpcHandler({
      requestHandler,
      // Authentication already ran: the grant is on the request. The SDK still wants a User.
      userBuilder: async (req) => new GrantUser((req as Request & { agentAuth: AgentAuth }).agentAuth),
      contextBuilder: (options) => {
        const context = defaultServerCallContextBuilder(options);
        context.state.set(AUTH_STATE_KEY, (options.user as GrantUser).auth);
        return context;
      },
    }),
  };
  return handlers;
};

/** Streaming is not offered (the card says so); refuse it in the protocol's own terms rather than serve it untested. */
const UNSUPPORTED_METHODS = new Set(['SendStreamingMessage', 'SubscribeToTask']);
const refuseUnsupported: RequestHandler = (req, res, next) => {
  const method = (req.body as { method?: unknown } | undefined)?.method;
  if (typeof method === 'string' && UNSUPPORTED_METHODS.has(method)) {
    res.json({ jsonrpc: '2.0', id: (req.body as { id?: unknown }).id ?? null, error: { code: -32004, message: 'Streaming is not supported. Use SendMessage and GetTask.' } });
    return;
  }
  next();
};

/** GET /.well-known/agent-card.json */
export const agentCardRoute: RequestHandler = (req, res, next) => build().card(req, res, next);

/** Router mounted at the A2A resource path, ahead of the global CORS and body parsers. */
export const a2aRouter = (): express.Router => {
  const router = express.Router();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  router.post('/',
    authenticateAgentFor(A2A_RESOURCE),
    agentCallRateLimit,
    express.json({ limit: A2A_BODY_LIMIT, type: ['application/json', 'application/*+json'] }),
    refuseUnsupported,
    (req: Request, res: Response, next: NextFunction) => {
      (req as Request & { agentAuth: AgentAuth }).agentAuth = getAgentAuth(res);
      build().rpc(req, res, next);
    });
  router.all('/', (_req, res) => {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'method_not_allowed', error_description: 'This endpoint accepts POST only.' });
  });
  router.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    logError('[agents.a2a] request failed', error);
    if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Internal error' } });
  });
  return router;
};
