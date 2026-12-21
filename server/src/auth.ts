import jwt from 'jsonwebtoken';
import { Request, Response, NextFunction } from 'express';
import { findOrCreateGoogleUser, getUserById } from './db';
import { isCanaryRequestUser } from './middleware/canarySafeMode';
import { getSessionSecurity } from './db';
import { User, UserRole } from './types';
import passport from 'passport';
import { Strategy as GoogleStrategy } from 'passport-google-oauth20';
import crypto from 'crypto';
import { getEnvValue } from './env';
import { getAuthAudience, getAuthIssuer, getAuthSecret } from './authConfig';
import { setRequestContextUserId } from './requestContext';
import { isAgeGateEnforced, isAgeVerificationRequired } from './services/ageVerificationService';

export const initPassport = () => {
    const googleClientId = getEnvValue('GOOGLE_CLIENT_ID');
    const googleClientSecret = getEnvValue('GOOGLE_CLIENT_SECRET');
    const googleCallbackUrl = getEnvValue('GOOGLE_CALLBACK_URL');
    if (googleClientId && googleClientSecret) {
        passport.use(new GoogleStrategy({
            clientID: googleClientId,
            clientSecret: googleClientSecret,
            callbackURL: googleCallbackUrl || '/api/auth/google/callback',
            scope: ['profile', 'email'],
        },
        async (_accessToken, _refreshToken, profile, done) => {
            try {
                return done(null, await findOrCreateGoogleUser(profile));
            } catch (error) {
                return done(error as Error);
            }
        }));
    }

    passport.serializeUser((user, done) => {
        done(null, user);
    });

    passport.deserializeUser((user: User, done) => {
        done(null, user);
    });
};

export interface TokenPayload {
  userId: string;
  email: string;
  provider: User['provider'];
  role: UserRole;
  /** Seconds (JWT standard) and milliseconds: when the session was issued. */
  iat?: number;
  iatMs?: number;
  exp?: number;
}

/** False when the session predates the current account security cutoff. */
export const isSessionCurrent = (payload: Pick<TokenPayload, 'iat' | 'iatMs'>, sessionsValidAfter: number | null): boolean =>
  sessionsValidAfter === null || (payload.iatMs ?? (payload.iat ?? 0) * 1000) >= sessionsValidAfter;

class SessionEndedError extends Error {}

const loadCurrentSession = async (token: string) => {
  const payload = verifyToken(token);
  const [user, security] = await Promise.all([getUserById(payload.userId), getSessionSecurity(payload.userId)]);
  if (!user) throw new Error('Account no longer exists');
  if ((payload.role ?? 'user') !== (user.role ?? 'user')) throw new SessionEndedError('Account privileges changed');
  if (!isSessionCurrent(payload, security.sessionsValidAfter)) throw new SessionEndedError('Session ended');
  // Privileges and the email come from the current account, never stale token claims: invites are
  // matched by email, so an address the account has since given up must stop matching at once.
  return { payload: { ...payload, role: user.role ?? 'user', email: user.email ?? payload.email } as TokenPayload, security };
};

/** Checks current account existence, role and revocation state for HTTP and socket callers. */
export const verifyCurrentToken = async (token: string): Promise<TokenPayload> =>
  (await loadCurrentSession(token)).payload;

export const createToken = (payload: TokenPayload): string => {
  return jwt.sign({ ...payload, iatMs: Date.now() }, getAuthSecret(), {
    expiresIn: '30d',
    issuer: getAuthIssuer(),
    audience: getAuthAudience(),
  });
};

export const verifyToken = (token: string): TokenPayload => {
  return jwt.verify(token, getAuthSecret(), {
    issuer: getAuthIssuer(),
    audience: getAuthAudience(),
  }) as TokenPayload;
};

export const createWebUserToken = (payload: { userId: string; username: string }): string => {
  return jwt.sign(payload, getAuthSecret(), {
    expiresIn: '30d',
    issuer: getAuthIssuer(),
    audience: getAuthAudience(),
  });
};

type OAuthStatePayload = {
  redirectUri?: string;
  nonce: string;
  challenge?: string;
};

const OAUTH_STATE_ISSUER = 'travel-itinerary-app';
const OAUTH_STATE_TTL = '10m';

export const createOAuthNonce = (): string => crypto.randomBytes(16).toString('hex');

export const createOAuthState = (payload: { redirectUri?: string; nonce?: string; challenge?: string }): string => {
  const nonce = payload.nonce || createOAuthNonce();
  const state: OAuthStatePayload = {
    redirectUri: payload.redirectUri,
    nonce,
    challenge: payload.challenge,
  };
  return jwt.sign(state, getAuthSecret(), { expiresIn: OAUTH_STATE_TTL, issuer: OAUTH_STATE_ISSUER });
};

export const decodeOAuthState = (state: string): { redirectUri?: string; nonce: string; challenge?: string } | null => {
  try {
    const decoded = jwt.verify(state, getAuthSecret(), { issuer: OAUTH_STATE_ISSUER }) as OAuthStatePayload;
    if (!decoded || typeof decoded.nonce !== 'string' || decoded.nonce.length < 16) {
      return null;
    }
    return { redirectUri: decoded.redirectUri, nonce: decoded.nonce, challenge: decoded.challenge };
  } catch {
    return null;
  }
};

const isConnectionRevocationRequest = (req: Request): boolean => {
  const path = (req.originalUrl || req.url || '').split('?')[0];
  return (req.method === 'GET' && path === '/api/agents/grants') ||
    (req.method === 'DELETE' && /^\/api\/agents\/grants\/[^/]+$/.test(path));
};

const isPasswordSetupAllowlistedRequest = (req: Request): boolean => {
  if (req.method.toUpperCase() === 'OPTIONS' || isConnectionRevocationRequest(req)) return true;
  const path = (req.originalUrl || req.url || '').split('?')[0];
  const method = req.method.toUpperCase();
  if (method === 'PATCH' && path === '/api/account/password') return true;
  if (method === 'GET' && path === '/api/groups/invites') return true;
  if (method === 'POST' && /^\/api\/groups\/invites\/[^/]+\/(accept|reject)$/.test(path)) return true;
  return false;
};

// An account without a declared date of birth may only declare one, finish
// password setup, export its data, or delete itself.
const isAgeVerificationAllowlistedRequest = (req: Request): boolean => {
  const method = req.method.toUpperCase();
  if (method === 'OPTIONS' || isConnectionRevocationRequest(req)) return true;
  const path = (req.originalUrl || req.url || '').split('?')[0];
  if (path === '/api/account/age-verification' && (method === 'GET' || method === 'POST')) return true;
  if (method === 'POST' && path === '/api/account/age-verification/apple') return true;
  if (method === 'PATCH' && path === '/api/account/password') return true;
  if (method === 'GET' && path === '/api/account/export') return true;
  if (path === '/api/account/privacy-preferences' && (method === 'GET' || method === 'PATCH')) return true;
  if (method === 'DELETE' && path === '/api/account') return true;
  if (method === 'DELETE' && path === '/api/account/analytics-data') return true;
  if (method === 'GET' && path.startsWith('/api/account/erasure-requests')) return true;
  return false;
};

export const authenticate = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  // Apply to failures as well as successful responses. Authenticated content
  // must not survive sign-out in browser/proxy HTTP caches.
  res.setHeader('Cache-Control', 'private, no-store');
  res.vary('Authorization');
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    res.status(401).json({ error: 'Missing authorization header' });
    return;
  }
  const [, token] = authHeader.split(' ');
  try {
    const { payload: decoded, security: { passwordSetupRequired } } = await loadCurrentSession(token);
    // Resolve operational cohort state independently of privilege claims.
    const canary = isCanaryRequestUser(decoded.userId);
    canary.catch(() => undefined);
    if (passwordSetupRequired && !isPasswordSetupAllowlistedRequest(req)) {
      res.status(403).json({ error: 'Password setup required before accessing this endpoint.' });
      return;
    }
    if (
      !isAgeVerificationAllowlistedRequest(req) &&
      (await isAgeGateEnforced()) &&
      (await isAgeVerificationRequired(decoded.userId))
    ) {
      res.status(403).json({ error: 'Date of birth required before accessing this endpoint.', code: 'AGE_VERIFICATION_REQUIRED' });
      return;
    }
    (req as Request & { user?: TokenPayload }).user = decoded;
    setRequestContextUserId(decoded.userId);
    // Canary status isn't embedded in the JWT (it can be toggled without a
    // token refresh), so it's resolved fresh on every authenticated request.
    res.locals.canarySafeMode = await canary;
    next();
  } catch (err) {
    if (err instanceof SessionEndedError) {
      res.status(401).json({ error: 'Your session ended. Sign in again.', code: 'SESSION_ENDED' });
      return;
    }
    res.status(401).json({ error: 'Invalid token' });
  }
};


