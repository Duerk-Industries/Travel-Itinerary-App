import request from 'supertest';
import { app } from '../src/app';
import * as db from '../src/db';
import { verifyCurrentToken } from '../src/auth';
import { engagementErrorResponse } from '../src/routes/blogEngagementRoutes';
import { registerAndLoginWebUser } from './helpers';
import { firestore, isFirebase, sql } from './providerRows';

// Findings of the December 20, 2026 privacy, security and usability review.
describe('review hardening', () => {
  beforeAll(async () => {
    await db.initDb();
  });

  it('gives a session the account’s current email, not the one it was issued with', async () => {
    const original = `review-email-${Date.now()}@example.com`;
    const user = await registerAndLoginWebUser({ firstName: 'Review', lastName: 'Email', email: original, password: 'SecretPass123!' });
    const replacement = `review-email-new-${Date.now()}@example.com`;
    if (isFirebase()) await firestore().collection('users').doc(user.userId).update({ email: replacement });
    else await sql('UPDATE users SET email = $1 WHERE id = $2', [replacement, user.userId]);

    // Trip invites are matched by this email: the address the account gave up must stop matching.
    expect((await verifyCurrentToken(user.token)).email).toBe(replacement);
  });

  it('does not name the server framework', async () => {
    const res = await request(app).get('/api/healthz');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  describe('blog engagement errors', () => {
    const respond = (err: Error) => {
      const res: any = { statusCode: 0, body: null, setHeader: () => undefined };
      res.status = (code: number) => { res.statusCode = code; return res; };
      res.json = (body: unknown) => { res.body = body; return res; };
      engagementErrorResponse(res, err);
      return res as { statusCode: number; body: { error: string } };
    };

    it('tells a person what to fix instead of reporting a server failure', () => {
      expect(respond(new Error('Comment must be between 1 and 2000 characters'))).toMatchObject({ statusCode: 400, body: { error: 'Comment must be between 1 and 2000 characters' } });
      expect(respond(new Error('The edit window for this comment has closed')).statusCode).toBe(400);
      expect(respond(new Error('Parent comment not found')).statusCode).toBe(404);
    });

    it('keeps internal error text out of the response', () => {
      const res = respond(new Error('9 FAILED_PRECONDITION: projects/secret-project/databases/(default) index missing'));
      expect(res.statusCode).toBe(500);
      expect(res.body.error).not.toMatch(/secret-project|FAILED_PRECONDITION/);
    });
  });
});
