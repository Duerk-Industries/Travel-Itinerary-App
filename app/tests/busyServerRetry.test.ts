import { withBusyServerRetry } from '../utils/busyServerRetry';

const reply = (status: number, type = 'application/json') =>
  ({ status, ok: status === 200, headers: { get: () => type } }) as unknown as Response;
const busy = () => reply(429, 'text/html');

describe('withBusyServerRetry', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('sends a request again after the hosting turned it away', async () => {
    const send = jest.fn().mockResolvedValueOnce(busy()).mockResolvedValueOnce(busy()).mockResolvedValue(reply(200));
    const result = withBusyServerRetry(send)('/api/account');
    await jest.advanceTimersByTimeAsync(10_000);
    expect((await result).status).toBe(200);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('gives up after three more tries', async () => {
    const send = jest.fn().mockResolvedValue(busy());
    const result = withBusyServerRetry(send)('/api/account', { method: 'POST', body: '{}' });
    await jest.advanceTimersByTimeAsync(20_000);
    expect((await result).status).toBe(429);
    expect(send).toHaveBeenCalledTimes(4);
  });

  it("does not retry the app's own limits, other errors, or a body that can only be sent once", async () => {
    for (const [response, init] of [
      [reply(429), undefined], [reply(503, 'text/html'), undefined], [busy(), { method: 'POST', body: new Blob(['x']) }],
    ] as const) {
      const send = jest.fn().mockResolvedValue(response);
      expect(await withBusyServerRetry(send)('/api/x', init)).toBe(response);
      expect(send).toHaveBeenCalledTimes(1);
    }
  });

  it('stops waiting when the caller cancels', async () => {
    const send = jest.fn().mockResolvedValue(busy());
    const controller = new AbortController();
    const result = withBusyServerRetry(send)('/api/account', { signal: controller.signal });
    await jest.advanceTimersByTimeAsync(100);
    controller.abort();
    expect((await result).status).toBe(429);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
