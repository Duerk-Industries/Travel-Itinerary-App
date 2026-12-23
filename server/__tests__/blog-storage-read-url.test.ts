const mockExists = jest.fn(async () => [true]);
const mockSign = jest.fn(async () => ['https://signed.example/object']);
jest.mock('@google-cloud/storage', () => ({
  Storage: jest.fn(() => ({
    bucket: () => ({ file: () => ({ exists: mockExists, getSignedUrl: mockSign }) }),
  })),
}));

import { clearBlogReadUrlCacheForTesting, createBlogReadUrl } from '../src/services/blogStorageClient';

describe('createBlogReadUrl', () => {
  beforeEach(() => {
    clearBlogReadUrlCacheForTesting();
    mockExists.mockClear();
    mockSign.mockClear();
    mockExists.mockImplementation(async () => [true]);
  });
  afterEach(() => { jest.useRealTimers(); });

  it('checks that the object exists by default and returns null when it does not', async () => {
    mockExists.mockImplementation(async () => [false]);
    expect(await createBlogReadUrl('trip-blog/u/a/primary.jpg')).toBeNull();
    expect(mockSign).not.toHaveBeenCalled();
  });

  it('skips the existence check when asked to', async () => {
    expect(await createBlogReadUrl('trip-blog/u/a/primary.jpg', { verifyExists: false })).toBe('https://signed.example/object');
    expect(mockExists).not.toHaveBeenCalled();
    expect(mockSign).toHaveBeenCalledTimes(1);
  });

  it('keeps Story links separate from permanent blog links and respects expiry', async () => {
    jest.useFakeTimers();
    const key = 'trip-blog/u/a/thumb.jpg';
    const expiresAt = Date.now() + 5000;
    await createBlogReadUrl(key);
    await createBlogReadUrl(key, { expiresAt });
    expect(mockSign).toHaveBeenCalledTimes(2);
    expect(mockSign).toHaveBeenLastCalledWith(expect.objectContaining({ expires: expiresAt }));
    jest.advanceTimersByTime(5000);
    expect(await createBlogReadUrl(key, { expiresAt })).toBeNull();
  });

  it('reuses a signed URL for repeat requests', async () => {
    await createBlogReadUrl('trip-blog/u/a/thumb.jpg', { verifyExists: false });
    await createBlogReadUrl('trip-blog/u/a/thumb.jpg', { verifyExists: false });
    expect(mockSign).toHaveBeenCalledTimes(1);
    await createBlogReadUrl('trip-blog/u/b/thumb.jpg', { verifyExists: false });
    expect(mockSign).toHaveBeenCalledTimes(2);
  });

  it('signs again once the reuse window has passed, so a served URL always has most of its hour left', async () => {
    jest.useFakeTimers({ now: new Date('2027-01-01T00:00:00Z') });
    await createBlogReadUrl('trip-blog/u/a/primary.jpg', { verifyExists: false });
    jest.setSystemTime(new Date('2027-01-01T00:19:00Z'));
    await createBlogReadUrl('trip-blog/u/a/primary.jpg', { verifyExists: false });
    expect(mockSign).toHaveBeenCalledTimes(1);
    jest.setSystemTime(new Date('2027-01-01T00:21:00Z'));
    await createBlogReadUrl('trip-blog/u/a/primary.jpg', { verifyExists: false });
    expect(mockSign).toHaveBeenCalledTimes(2);
  });

  it('does not cache a failed signing attempt', async () => {
    mockSign.mockImplementationOnce(async () => { throw new Error('boom'); });
    expect(await createBlogReadUrl('trip-blog/u/a/x.jpg', { verifyExists: false })).toBeNull();
    expect(await createBlogReadUrl('trip-blog/u/a/x.jpg', { verifyExists: false })).toBe('https://signed.example/object');
  });

  it('signs a large trip a few at a time, and overlapping loads share the work', async () => {
    let running = 0; let most = 0;
    mockSign.mockImplementation(async () => {
      most = Math.max(most, ++running);
      await new Promise(resolve => setTimeout(resolve, 1));
      running -= 1;
      return ['https://signed.example/object'];
    });
    const load = () => Promise.all(Array.from({ length: 200 }, (_, index) => createBlogReadUrl(`trip-blog/u/${index}/thumb.jpg`, { verifyExists: false })));
    const [first, second] = await Promise.all([load(), load()]);
    expect([...first, ...second].every(Boolean)).toBe(true);
    expect(mockSign).toHaveBeenCalledTimes(200);
    expect(most).toBeLessThanOrEqual(16);
  });
});
