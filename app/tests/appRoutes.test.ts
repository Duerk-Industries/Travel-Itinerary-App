/// <reference types="jest" />
import {
  consumeReturnTo,
  draftReviewPath,
  initialDraftReviewLink,
  isAllowedReturnTo,
  parseDraftReviewPath,
  parsePublicBlogPath,
  rememberReturnTo,
} from '../utils/appRoutes';

const memoryStorage = () => {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => (data.has(key) ? data.get(key)! : null),
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
};

describe('parsePublicBlogPath', () => {
  it('reads an author and trip slug', () => {
    expect(parsePublicBlogPath('/jane-doe/paris-2027')).toEqual({ username: 'jane-doe', tripSlug: 'paris-2027' });
  });

  it.each(['/oauth/consent', '/OAuth/consent', '/app/trips', '/api/healthz', '/trips/abc', '/mcp/x', '/a2a/x', '/admin/users', '/confirm-email/x'])(
    'leaves the app route %s alone',
    (path) => { expect(parsePublicBlogPath(path)).toBeNull(); },
  );

  it('ignores paths with another number of segments', () => {
    expect(parsePublicBlogPath('/jane')).toBeNull();
    expect(parsePublicBlogPath('/jane/trip/extra')).toBeNull();
  });
});

describe('draft review links', () => {
  it('round-trips a link with a revision', () => {
    const link = { tripId: '3f1c2a7e-1111-4a3b-9c0d-1234567890ab', draftId: 'd-42', revision: 3 };
    const path = draftReviewPath(link);
    expect(path).toBe('/app/trips/3f1c2a7e-1111-4a3b-9c0d-1234567890ab/drafts/d-42?rev=3');
    const [pathname, search] = path.split('?');
    expect(parseDraftReviewPath(pathname, `?${search}`)).toEqual(link);
  });

  it('treats a missing or bad revision as the latest', () => {
    expect(parseDraftReviewPath('/app/trips/t1/drafts/d1', '')).toEqual({ tripId: 't1', draftId: 'd1', revision: null });
    expect(parseDraftReviewPath('/app/trips/t1/drafts/d1', '?rev=abc')?.revision).toBeNull();
    expect(parseDraftReviewPath('/app/trips/t1/drafts/d1', '?rev=0')?.revision).toBeNull();
  });

  it('rejects other shapes and unsafe ids', () => {
    expect(parseDraftReviewPath('/app/trips/t1/other/d1')).toBeNull();
    expect(parseDraftReviewPath('/app/trips/t1/drafts')).toBeNull();
    expect(parseDraftReviewPath('/app/trips/t%2F1/drafts/d1')).toBeNull();
  });
});

describe('returnTo', () => {
  it.each(['/oauth/consent?interaction=abc', '/app/trips/t1/drafts/d1?rev=2'])('allows %s', (path) => {
    expect(isAllowedReturnTo(path)).toBe(true);
  });

  it.each([
    'https://evil.example.com/oauth/consent',
    '//evil.example.com/app/trips/x',
    '/\\evil.example.com',
    '/oauth/consentX',
    '/oauth/consent/../../admin',
    '/admin',
    'javascript:alert(1)',
    '',
  ])('refuses %s', (path) => {
    expect(isAllowedReturnTo(path)).toBe(false);
  });

  it('is used once', () => {
    const storage = memoryStorage();
    expect(rememberReturnTo('/oauth/consent?interaction=abc', 1_000, storage)).toBe(true);
    expect(consumeReturnTo(2_000, storage)).toBe('/oauth/consent?interaction=abc');
    expect(consumeReturnTo(3_000, storage)).toBeNull();
  });

  it('expires after 15 minutes', () => {
    const storage = memoryStorage();
    rememberReturnTo('/app/trips/t1/drafts/d1', 0, storage);
    expect(consumeReturnTo(15 * 60 * 1000 + 1, storage)).toBeNull();
  });

  it('does not store a path that is not allowed', () => {
    const storage = memoryStorage();
    expect(rememberReturnTo('https://evil.example.com', 0, storage)).toBe(false);
    expect(consumeReturnTo(1, storage)).toBeNull();
  });

  it('drops a tampered stored value', () => {
    const storage = memoryStorage();
    storage.setItem('wb.returnTo', JSON.stringify({ path: '//evil.example.com', savedAt: 0 }));
    expect(consumeReturnTo(1, storage)).toBeNull();
  });
});

describe('initialDraftReviewLink', () => {
  const trip = '11111111-1111-4111-8111-111111111111';
  const draft = '22222222-2222-4222-8222-222222222222';

  it('opens a direct link and keeps a copy for a sign-in that leaves the page', () => {
    const storage = memoryStorage();
    expect(initialDraftReviewLink(`/app/trips/${trip}/drafts/${draft}`, '?rev=3', 1000, storage)).toEqual({ tripId: trip, draftId: draft, revision: 3 });
    // After Google sign-in the app reloads at another path and finds the remembered link once.
    expect(initialDraftReviewLink('/', '', 2000, storage)).toEqual({ tripId: trip, draftId: draft, revision: 3 });
    expect(initialDraftReviewLink('/', '', 3000, storage)).toBeNull();
  });

  it('ignores other paths and expired links', () => {
    const storage = memoryStorage();
    expect(initialDraftReviewLink('/login', '', 1000, storage)).toBeNull();
    initialDraftReviewLink(`/app/trips/${trip}/drafts/${draft}`, '', 1000, storage);
    expect(initialDraftReviewLink('/', '', 1000 + 16 * 60 * 1000, storage)).toBeNull();
  });
});

describe('consent links', () => {
  const memory = () => { const data = new Map<string, string>(); return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } }; };
  const { parseConsentPath, initialConsentLink, initialDraftReviewLink, rememberReturnTo } = require('../utils/appRoutes');

  it('parses only a well-formed interaction id on /oauth/consent', () => {
    expect(parseConsentPath('/oauth/consent', '?interaction=abcDEF_123-xyz')).toEqual({ interaction: 'abcDEF_123-xyz' });
    expect(parseConsentPath('/oauth/consent/', '?interaction=abcDEF_123-xyz')).toEqual({ interaction: 'abcDEF_123-xyz' });
    expect(parseConsentPath('/oauth/consent', '?interaction=short')).toBeNull();
    expect(parseConsentPath('/oauth/consent', '?interaction=has space here')).toBeNull();
    expect(parseConsentPath('/oauth/consent', '')).toBeNull();
    expect(parseConsentPath('/oauth/auth', '?interaction=abcDEF_123-xyz')).toBeNull();
  });

  it('remembers a direct visit for a sign-in round trip and uses it once', () => {
    const storage = memory();
    expect(initialConsentLink('/oauth/consent', '?interaction=abcDEF_123-xyz', 1000, storage)).toEqual({ interaction: 'abcDEF_123-xyz' });
    expect(initialConsentLink('/', '', 2000, storage)).toEqual({ interaction: 'abcDEF_123-xyz' });
    expect(initialConsentLink('/', '', 3000, storage)).toBeNull();
  });

  it('does not consume a remembered draft link, and the draft reader does not consume a consent link', () => {
    const storage = memory();
    rememberReturnTo('/app/trips/t1/drafts/d1', 1000, storage);
    expect(initialConsentLink('/', '', 1500, storage)).toBeNull();
    expect(initialDraftReviewLink('/', '', 2000, storage)).toEqual({ tripId: 't1', draftId: 'd1', revision: null });
    rememberReturnTo('/oauth/consent?interaction=abcDEF_123-xyz', 3000, storage);
    expect(initialDraftReviewLink('/', '', 3500, storage)).toBeNull();
    expect(initialConsentLink('/', '', 4000, storage)).toEqual({ interaction: 'abcDEF_123-xyz' });
  });
});

describe('assistant page links', () => {
  const { parseAgentPagePath, initialAgentPageLink, initialDraftReviewLink: draftLink } = require('../utils/appRoutes');
  const memory = () => { const data = new Map<string, string>(); return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } }; };
  const trip = '11111111-1111-4111-8111-111111111111';
  const req = 'abcdef12-3456-4789-8abc-def012345678';

  it('parses share-request and assistants paths only', () => {
    expect(parseAgentPagePath(`/app/trips/${trip}/share-requests/${req}`)).toEqual({ kind: 'share-request', tripId: trip, requestId: req });
    expect(parseAgentPagePath(`/app/trips/${trip}/assistants/`)).toEqual({ kind: 'trip-assistants', tripId: trip });
    expect(parseAgentPagePath(`/app/trips/${trip}/photos`)).toEqual({ kind: 'add-photos', tripId: trip });
    expect(parseAgentPagePath(`/app/trips/${trip}/share-requests`)).toBeNull();
    expect(parseAgentPagePath(`/app/trips/${trip}/drafts/${req}`)).toBeNull();
    expect(parseAgentPagePath('/app/trips/x/assistants')).toBeNull();
    expect(parseAgentPagePath(`/other/trips/${trip}/assistants`)).toBeNull();
  });

  it('remembers a direct link across a sign-in once, and leaves draft links alone', () => {
    const storage = memory();
    expect(initialAgentPageLink(`/app/trips/${trip}/assistants`, 1000, storage)).toEqual({ kind: 'trip-assistants', tripId: trip });
    expect(initialAgentPageLink('/', 2000, storage)).toEqual({ kind: 'trip-assistants', tripId: trip });
    expect(initialAgentPageLink('/', 3000, storage)).toBeNull();
    const other = memory();
    draftLink(`/app/trips/${trip}/drafts/${req}`, '', 1000, other);
    expect(initialAgentPageLink('/', 2000, other)).toBeNull();
    expect(draftLink('/', '', 3000, other)).toEqual({ tripId: trip, draftId: req, revision: null });
  });
});
