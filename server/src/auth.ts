import jwt from 'jsonwebtoken';
import { Request, Response, NextFunction } from 'express';
import { findOrCreateGoogleUser } from './db';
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
            const user = await findOrCreateGoogleUser(profile);
            return done(null, user);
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
}

/** False when the session was issued before the person last changed their password. */
export const isSessionCurrent = (payload: TokenPayload, sessionsValidAfter: number | null): boolean =>
  sessionsValidAfter === null || (payload.iatMs ?? (payload.iat ?? 0) * 1000) >= sessionsValidAfter;

/** verifyToken, plus the check that the session was not ended by a password change. Throws when it is not valid. */
export const verifyCurrentToken = async (token: string): Promise<TokenPayload> => {
  const payload = verifyToken(token);
  const { sessionsValidAfter } = await getSessionSecurity(payload.userId);
  if (!isSessionCurrent(payload, sessionsValidAfter)) throw new Error('Session ended');
  return payload;
};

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
};

const OAUTH_STATE_ISSUER = 'travel-itinerary-app';
const OAUTH_STATE_TTL = '10m';

export const createOAuthNonce = (): string => crypto.randomBytes(16).toString('hex');

export const createOAuthState = (payload: { redirectUri?: string; nonce?: string }): string => {
  const nonce = payload.nonce || createOAuthNonce();
  const state: OAuthStatePayload = {
    redirectUri: payload.redirectUri,
    nonce,
  };
  return jwt.sign(state, getAuthSecret(), { expiresIn: OAUTH_STATE_TTL, issuer: OAUTH_STATE_ISSUER });
};

export const decodeOAuthState = (state: string): { redirectUri?: string; nonce: string } | null => {
  try {
    const decoded = jwt.verify(state, getAuthSecret(), { issuer: OAUTH_STATE_ISSUER }) as OAuthStatePayload;
    if (!decoded || typeof decoded.nonce !== 'string' || decoded.nonce.length < 16) {
      return null;
    }
    return { redirectUri: decoded.redirectUri, nonce: decoded.nonce };
  } catch {
    return null;
  }
};

const isPasswordSetupAllowlistedRequest = (req: Request): boolean => {
  if (req.method.toUpperCase() === 'OPTIONS') return true;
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
  if (method === 'OPTIONS') return true;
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
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    res.status(401).json({ error: 'Missing authorization header' });
    return;
  }
  const [, token] = authHeader.split(' ');
  try {
    const decoded = verifyToken(token);
    // Read canary status alongside the password check instead of after it.
    const canary = isCanaryRequestUser(decoded.userId);
    canary.catch(() => undefined);
    const { passwordSetupRequired, sessionsValidAfter } = await getSessionSecurity(decoded.userId);
    if (!isSessionCurrent(decoded, sessionsValidAfter)) {
      res.status(401).json({ error: 'Your password was changed. Sign in again.', code: 'SESSION_ENDED' });
      return;
    }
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
    res.status(401).json({ error: 'Invalid token' });
  }
};


