// Mounts the outside-assistant protocol endpoints (implementation plan task 2.2):
//   /.well-known/oauth-authorization-server<issuerPath>   RFC 8414 metadata
//   /.well-known/oauth-protected-resource<mcpPath>        RFC 9728 metadata
//   <issuerPath>/*                                        the OAuth server (register, authorize, token, revoke)
//   <mcpPath>                                             the MCP endpoint
//   /.well-known/oauth-protected-resource<a2aPath>        RFC 9728 metadata for the A2A resource
//   /.well-known/agent-card.json                          the A2A Agent Card (flag agent_a2a_server)
//   <a2aPath>                                             the A2A JSON-RPC endpoint (flag agent_a2a_server)
//   <a2aPath>/schemas/itinerary-v1.json                   the itinerary format, public
//
// Call before the global cors() and express.json(): these endpoints have their own origin policy,
// body limits and logging, and never share the app's session CORS rules. URLs come from config,
// never from the Host header. Everything answers 404 while the agent_mcp_server flag is off.
import cors from 'cors';
import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { logInfo, logError } from '../logger';
import { generateRequestId, runWithRequestContext } from '../requestContext';
import { isFeatureEnabled } from '../services/entitlementService';
import { HttpRateLimitExceededError, reserveRequestRateLimits } from '../services/httpRateLimitService';
import { a2aPath, a2aProtectedResourceMetadataPath, getAgentConfig, issuerPath, mcpPath, mcpProtectedResourceMetadataPath } from './config';
import { AGENT_FEATURE_FLAG } from './auth/authenticateAgent';
import { checkResumeApproval } from './auth/consentService';
import { getOidcProvider } from './auth/provider';
import { ACTIVE_AGENT_SCOPES } from './auth/scopes';
import { mcpRouter } from './mcp/server';
import { itineraryJsonSchema } from './core/itinerarySchema';
import { a2aRouter, agentCardRoute } from './a2a/server';

export const A2A_FEATURE_FLAG = 'agent_a2a_server';

const noStore: RequestHandler = (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); };

/** Own request logging (no query string: authorization codes and state live there) and request context. */
const logging: RequestHandler = (req, res, next) => {
  const start = Date.now();
  const requestId = generateRequestId();
  res.setHeader('X-Request-Id', requestId);
  res.on('finish', () => logInfo(`[agents] ${req.method} ${req.baseUrl}${req.path} ${res.statusCode} ${Date.now() - start}ms req=${requestId}`));
  runWithRequestContext({ requestId, method: req.method, path: `${req.baseUrl}${req.path}` }, () => next());
};

const flagGateFor = (flags: string[]): RequestHandler => (_req, res, next) => {
  Promise.all(flags.map((flag) => isFeatureEnabled(flag))).then((all) => all.every(Boolean)).then((enabled) => {
    if (enabled) return next();
    res.status(404).json({ error: 'Not found' });
  }).catch((err) => { logError('[agents] flag check failed', err); res.status(404).json({ error: 'Not found' }); });
};

const agentCors = (): RequestHandler => {
  const origins = getAgentConfig().mcpAllowedOrigins;
  return cors({
    origin: (origin, callback) => callback(null, !origin || origins.includes(origin)),
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type', 'Accept', 'MCP-Protocol-Version', 'Mcp-Session-Id', 'A2A-Version', 'A2A-Extensions'],
    exposedHeaders: ['WWW-Authenticate', 'Retry-After'],
    maxAge: 600,
  });
};

const ipLimit = (name: string, limit: number): RequestHandler => async (req, res, next) => {
  try {
    await reserveRequestRateLimits({ name, identities: [req.ip || req.socket.remoteAddress || 'unknown'], limit, windowMs: 60_000 });
    next();
  } catch (error) {
    if (error instanceof HttpRateLimitExceededError) {
      res.setHeader('Retry-After', String(error.retryAfterSeconds));
      res.status(429).json({ error: 'rate_limited', error_description: 'Too many requests.' });
      return;
    }
    next(error);
  }
};

/**
 * Hands a request to the OAuth server as if it had arrived at the configured issuer. oidc-provider
 * builds absolute URLs (its metadata, and where the browser returns after consent) from the request's
 * host, which the caller controls: a forged X-Forwarded-Host would send the approval code elsewhere.
 */
const toOidcProvider = (req: Request, res: Response): void => {
  const issuer = new URL(getAgentConfig().issuer);
  req.headers.host = issuer.host;
  req.headers['x-forwarded-host'] = issuer.host;
  req.headers['x-forwarded-proto'] = issuer.protocol.replace(':', '');
  getOidcProvider().callback()(req, res);
};

export const protectedResourceMetadata = () => {
  const config = getAgentConfig();
  return {
    resource: config.mcpResource,
    authorization_servers: [config.issuer],
    scopes_supported: [...ACTIVE_AGENT_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'WanderBunnies trip planning',
  };
};

export const mountAgentEndpoints = (app: express.Express): void => {
  const config = getAgentConfig();
  const base = issuerPath();
  const flagGate = flagGateFor([AGENT_FEATURE_FLAG]);
  // A2A also needs the OAuth server it shares with MCP.
  const a2aGate = flagGateFor([AGENT_FEATURE_FLAG, A2A_FEATURE_FLAG]);
  const common = [logging, noStore, flagGate];

  // --- discovery ---
  app.get(mcpProtectedResourceMetadataPath(), ...common, agentCors(), (_req, res) => { res.json(protectedResourceMetadata()); });
  app.get(`/.well-known/oauth-authorization-server${base}`, ...common, agentCors(), (req, res) => {
    // oidc-provider's discovery document is RFC 8414 compatible. It builds endpoint URLs from the
    // mount path, so present the request as if it had arrived under the issuer path.
    req.baseUrl = base;
    req.url = '/.well-known/openid-configuration';
    req.originalUrl = `${base}/.well-known/openid-configuration`;
    toOidcProvider(req, res);
  });

  // --- the authorization server ---
  const oauth = express.Router();
  oauth.use(agentCors());
  oauth.post('/reg', ipLimit('oauth-register', 20));
  oauth.get('/auth', ipLimit('oauth-authorize', 60));
  oauth.post('/token', ipLimit('oauth-token', 120));
  // Resuming after consent needs the one-time approval code the approving browser was given.
  oauth.get('/auth/:uid', async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!(await checkResumeApproval(req.params.uid, req.query.approval))) {
        res.status(400).type('text').send('This approval link is not valid. Start again from the assistant.');
        return;
      }
      // oidc-provider ignores unknown parameters, but keep the code out of its logs and redirects.
      req.url = req.url.replace(/([?&])approval=[^&]*&?/, '$1').replace(/[?&]$/, '');
      next();
    } catch (error) { next(error); }
  });
  oauth.use(toOidcProvider);
  app.use(base, ...common, oauth);

  // --- MCP ---
  app.options(mcpPath(), ...common, agentCors());
  app.use(mcpPath(), ...common, agentCors(), mcpRouter());

  // --- A2A ---
  app.get(a2aProtectedResourceMetadataPath(), logging, noStore, a2aGate, agentCors(), (_req, res) => {
    res.json({ ...protectedResourceMetadata(), resource: getAgentConfig().a2aResource, resource_name: 'WanderBunnies trip planning (A2A)' });
  });
  // The Agent Card and the itinerary schema hold no user data, so they are public and cacheable.
  app.use('/.well-known/agent-card.json', logging, a2aGate, agentCors(), agentCardRoute);
  app.get(`${a2aPath()}/schemas/itinerary-v1.json`, logging, a2aGate, agentCors(), (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json(itineraryJsonSchema());
  });
  app.options(a2aPath(), logging, noStore, a2aGate, agentCors());
  app.use(a2aPath(), logging, noStore, a2aGate, agentCors(), a2aRouter());
};
