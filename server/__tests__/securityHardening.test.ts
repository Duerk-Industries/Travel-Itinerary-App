/// <reference types="jest" />
/// <reference types="node" />
import { createCipheriv, createHash, randomBytes } from 'crypto';
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { app, resolveTrustProxyHops } from '../src/app';
import { closePool, initDb, setFeatureFlag } from '../src/db';
import { listErasureSteps } from '../src/services/privacyRightsService';
import { decryptPushToken, encryptPushToken } from '../src/utils/pushTokenCrypto';
import { secretsEqual } from '../src/utils/secretCompare';
import { cleanupTestUsersByEmail, registerAndLoginWebUser } from './helpers';

describe('App security hardening (Items 1-8)', () => {
  const TEST_EMAIL = 'security-hardening-test@example.com';
  let token = '';

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    await initDb();
    await cleanupTestUsersByEmail([TEST_EMAIL]);
    const user = await registerAndLoginWebUser({
      firstName: 'Sec',
      lastName: 'Test',
      email: TEST_EMAIL,
      password: 'Password123!',
    });
    token = user.token;
  });

  afterAll(async () => {
    await cleanupTestUsersByEmail([TEST_EMAIL]);
    await closePool();
  });

  describe('firestore.rules static guards', () => {
    const rulesText = fs.readFileSync(path.resolve(__dirname, '../../firestore.rules'), 'utf8');

    it('denies client reads/writes on web_users and provider_connections', () => {
      expect(rulesText).toMatch(/match \/web_users\/\{userId\}\s*\{\s*allow read, write: if false;\s*\}/);
      expect(rulesText).toMatch(/match \/provider_connections\/\{connectionId\}\s*\{\s*allow read, write: if false;\s*\}/);
    });

    it('requires request.auth.token.email_verified == true in authEmail()', () => {
      expect(rulesText).toMatch(/function authEmail\(\)\s*\{[\s\S]*request\.auth\.token\.email_verified == true/);
    });
  });

  describe('secretsEqual constant-time comparison', () => {
    it('matches identical non-empty secrets and rejects mismatches or empty values', () => {
      expect(secretsEqual('super-secret-value', 'super-secret-value')).toBe(true);
      expect(secretsEqual('super-secret-value', 'super-secret-valuX')).toBe(false);
      expect(secretsEqual('short', 'much-longer-secret')).toBe(false);
      expect(secretsEqual('', '')).toBe(false);
      expect(secretsEqual(undefined, 'secret')).toBe(false);
      expect(secretsEqual('secret', null)).toBe(false);
    });
  });

  describe('resolveTrustProxyHops', () => {
    const prevTrust = process.env.TRUST_PROXY_HOPS;
    const prevAgent = process.env.AGENT_PROXY_HOPS;

    afterEach(() => {
      if (prevTrust === undefined) delete process.env.TRUST_PROXY_HOPS;
      else process.env.TRUST_PROXY_HOPS = prevTrust;
      if (prevAgent === undefined) delete process.env.AGENT_PROXY_HOPS;
      else process.env.AGENT_PROXY_HOPS = prevAgent;
    });

    it('defaults to 1, falls back to AGENT_PROXY_HOPS, and prefers TRUST_PROXY_HOPS', () => {
      delete process.env.TRUST_PROXY_HOPS;
      delete process.env.AGENT_PROXY_HOPS;
      expect(resolveTrustProxyHops()).toBe(1);

      process.env.AGENT_PROXY_HOPS = '2';
      expect(resolveTrustProxyHops()).toBe(2);

      process.env.TRUST_PROXY_HOPS = '3';
      expect(resolveTrustProxyHops()).toBe(3);

      process.env.TRUST_PROXY_HOPS = '0';
      expect(resolveTrustProxyHops()).toBe(1);

      process.env.TRUST_PROXY_HOPS = '99';
      expect(resolveTrustProxyHops()).toBe(1);
    });
  });

  describe('pushTokenCrypto domain separation and legacy decrypt compatibility', () => {
    const prevPush = process.env.PUSH_TOKEN_ENCRYPTION_SECRET;
    const prevAuth = process.env.AUTH_SECRET;

    afterEach(() => {
      if (prevPush === undefined) delete process.env.PUSH_TOKEN_ENCRYPTION_SECRET;
      else process.env.PUSH_TOKEN_ENCRYPTION_SECRET = prevPush;
      if (prevAuth === undefined) delete process.env.AUTH_SECRET;
      else process.env.AUTH_SECRET = prevAuth;
    });

    it('encrypts with a domain-separated key when PUSH_TOKEN_ENCRYPTION_SECRET is unset and still decrypts legacy ciphertexts', () => {
      delete process.env.PUSH_TOKEN_ENCRYPTION_SECRET;
      process.env.AUTH_SECRET = 'unit-test-auth-secret-abc';

      const plaintext = 'ExponentPushToken[test-token-123]';
      const sealed = encryptPushToken(plaintext);
      expect(decryptPushToken(sealed)).toBe(plaintext);

      // Verify legacy ciphertext created with raw sha256(AUTH_SECRET) still decrypts cleanly.
      const legacyKey = createHash('sha256').update('unit-test-auth-secret-abc').digest();
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', legacyKey, iv);
      const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      const legacySealed = Buffer.concat([iv, cipher.getAuthTag(), enc]).toString('base64');
      expect(decryptPushToken(legacySealed)).toBe(plaintext);
    });

    it('uses dedicated PUSH_TOKEN_ENCRYPTION_SECRET when configured', () => {
      process.env.PUSH_TOKEN_ENCRYPTION_SECRET = 'dedicated-push-secret-xyz';
      const plaintext = 'ExponentPushToken[dedicated-456]';
      const sealed = encryptPushToken(plaintext);
      expect(decryptPushToken(sealed)).toBe(plaintext);

      process.env.PUSH_TOKEN_ENCRYPTION_SECRET = 'different-push-secret-999';
      expect(() => decryptPushToken(sealed)).toThrow();
    });
  });

  describe('Plaid route hardening and erasure registration', () => {
    it('rejects path-traversal transactionId values before touching Firestore', async () => {
      for (const badId of ['../other/doc', 'foo/bar', 'bad id with spaces', '']) {
        await request(app)
          .post('/api/plaid/assign')
          .set('Authorization', `Bearer ${token}`)
          .send({
            transactionId: badId,
            tripId: 'trip-1',
            category: 'Dinner',
            payerIds: ['m1'],
            forIds: ['m1'],
          })
          .expect(400);
      }
    });

    it('maps disabled Plaid feature EntitlementError to 404 instead of 500', async () => {
      await setFeatureFlag('expense_import_plaid_link', false, null);
      const res = await request(app)
        .post('/api/plaid/link-token')
        .set('Authorization', `Bearer ${token}`)
        .expect(404);
      expect(res.body.code).toBe('FEATURE_DISABLED');
    });

    it('registers the plaid_data erasure step for account deletion', () => {
      const accountSteps = listErasureSteps('account').map((step) => step.name);
      expect(accountSteps).toContain('plaid_data');
    });
  });

  describe('Internal worker secret authentication', () => {
    const prevDeploySecret = process.env.DEPLOY_WORKER_SHARED_SECRET;

    afterEach(() => {
      if (prevDeploySecret === undefined) delete process.env.DEPLOY_WORKER_SHARED_SECRET;
      else process.env.DEPLOY_WORKER_SHARED_SECRET = prevDeploySecret;
    });

    it('fails closed when unset and rejects mismatched secrets on internal deploy routes', async () => {
      delete process.env.DEPLOY_WORKER_SHARED_SECRET;
      await request(app).post('/api/internal/deploy/canary-smoke-write').send({}).expect(503);

      process.env.DEPLOY_WORKER_SHARED_SECRET = 'deploy-secret-123';
      await request(app)
        .post('/api/internal/deploy/canary-smoke-write')
        .set('X-Deploy-Worker-Secret', 'wrong-secret')
        .send({})
        .expect(403);
    });
  });
});
