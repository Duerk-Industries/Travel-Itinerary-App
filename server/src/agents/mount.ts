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
import { offeredAgentScopes } from './auth/scopes';
import { getEnvValue } from '../env';
import { mountDirectoryVerification } from './directoryVerification';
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

const positiveInt = (key: string, fallback: number): number => {
  const configured = Number(getEnvValue(key));
  return Number.isInteger(configured) && configured > 0 ? configured : fallback;
};

/**
 * The caller's address. Cloud Run appends it to X-Forwarded-For; a load balancer in front (the api. domain) appends the
 * caller and then itself, so every request would look like the balancer. AGENT_PROXY_HOPS says how far from the end to read.
 */
export const callerIp = (req: Request): string => {
  const hops = positiveInt('AGENT_PROXY_HOPS', 1);
  const chain = String(req.headers['x-forwarded-for'] ?? '').split(',').map((part) => part.trim()).filter(Boolean);
  return (hops > 1 ? chain[chain.length - hops] : undefined) || req.ip || req.socket.remoteAddress || 'unknown';
};

/**
 * Per address and minute. Assistants call /reg and /token from their own servers, so one address can stand for many
 * travelers: those limits only stop floods. Codes and tokens are far too long to guess, whatever the limit.
 */
const ipLimit = (name: string, envKey: string, fallback: number): RequestHandler => async (req, res, next) => {
  try {
    await reserveRequestRateLimits({ name, identities: [callerIp(req)], limit: positiveInt(envKey, fallback), windowMs: 60_000 });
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

export const protectedResourceMetadata = async () => {
  const config = getAgentConfig();
  return {
    resource: config.mcpResource,
    authorization_servers: [config.issuer],
    scopes_supported: await offeredAgentScopes(),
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

  // Not behind the flag: a directory checks the domain before anything is switched on.
  mountDirectoryVerification(app);

  // --- discovery ---
  app.get(mcpProtectedResourceMetadataPath(), ...common, agentCors(), (_req, res, next) => {
    protectedResourceMetadata().then((metadata) => res.json(metadata)).catch(next);
  });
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
  oauth.use((_req, res, next) => {
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  oauth.use(agentCors());
  oauth.post('/reg', ipLimit('oauth-register', 'OAUTH_REGISTER_PER_MINUTE_LIMIT', 120));
  oauth.get('/auth', ipLimit('oauth-authorize', 'OAUTH_AUTHORIZE_PER_MINUTE_LIMIT', 120));
  oauth.post('/token', ipLimit('oauth-token', 'OAUTH_TOKEN_PER_MINUTE_LIMIT', 1200));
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
  app.use(mcpPath(), ...common, agentCors(), ipLimit('mcp-ip', 'MCP_IP_PER_MINUTE_LIMIT', 1200), mcpRouter());

  // --- A2A ---
  app.get(a2aProtectedResourceMetadataPath(), logging, noStore, a2aGate, agentCors(), (_req, res, next) => {
    protectedResourceMetadata()
      .then((metadata) => res.json({ ...metadata, resource: getAgentConfig().a2aResource, resource_name: 'WanderBunnies trip planning (A2A)' }))
      .catch(next);
  });
  // The Agent Card and the itinerary schema hold no user data, so they are public and cacheable.
  app.use('/.well-known/agent-card.json', logging, a2aGate, agentCors(), agentCardRoute);
  app.get(`${a2aPath()}/schemas/itinerary-v1.json`, logging, a2aGate, agentCors(), (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json(itineraryJsonSchema());
  });
  app.options(a2aPath(), logging, noStore, a2aGate, agentCors());
  app.use(a2aPath(), logging, noStore, a2aGate, agentCors(), ipLimit('a2a-ip', 'A2A_IP_PER_MINUTE_LIMIT', 1200), a2aRouter());
};
