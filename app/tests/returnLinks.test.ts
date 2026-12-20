import { completeGmailConnection, isGmailApprovalFailure, parseGmailApproval, parseResetToken } from '../utils/returnLinks';
import { clearSignInBinding, currentSignInVerifier, startSignInBinding } from '../utils/signInBinding';
import { createHash } from 'crypto';

describe('one-time links', () => {
  it('reads a reset token only from the reset page', () => {
    expect(parseResetToken('https://example.com/reset-password#token=abc')).toBe('abc');
    expect(parseResetToken('https://example.com/reset-password/#token=abc')).toBe('abc');
    expect(parseResetToken('https://example.com/login#token=abc')).toBeNull();
    expect(parseResetToken('not a url')).toBeNull();
  });

  it('reads what Google returned for Gmail', () => {
    expect(parseGmailApproval('https://example.com/app#gmail_import_code=c%2F1&gmail_import_state=s')).toEqual({ code: 'c/1', state: 's' });
    expect(parseGmailApproval('myapp://login#gmail_import_code=c&gmail_import_state=s')).toEqual({ code: 'c', state: 's' });
    expect(parseGmailApproval('https://example.com/app#gmail_import_code=c')).toBeNull();
    expect(isGmailApprovalFailure('https://example.com/app?gmail_import_error=access_denied')).toBe(true);
  });

  it('finishes a Gmail connection as the signed-in person and shows the server reason', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch' as any)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ emailAddress: 'me@example.com' }) } as any)
      .mockResolvedValueOnce({ ok: false, json: async () => ({ error: 'Other account' }) } as any);
    const approval = { code: 'c', state: 's' };
    expect(await completeGmailConnection('https://api', 'tok', approval)).toEqual({ ok: true, message: 'Gmail connected: me@example.com' });
    expect((fetchSpy.mock.calls[0][1] as any).headers.Authorization).toBe('Bearer tok');
    expect(await completeGmailConnection('https://api', 'tok', approval)).toEqual({ ok: false, message: 'Other account' });
    fetchSpy.mockRestore();
  });
});

describe('sign-in binding', () => {
  it('sends only the hash of a secret it keeps until the sign-in is done', async () => {
    clearSignInBinding();
    expect(currentSignInVerifier()).toBeNull();
    const challenge = await startSignInBinding();
    const verifier = currentSignInVerifier();
    expect(challenge).toBe(createHash('sha256').update(verifier!).digest('hex'));
    clearSignInBinding();
    expect(currentSignInVerifier()).toBeNull();
  });
});
