// The hosting turns requests away with a plain-text 429 when the server is briefly too busy (usually while the app
// loads many things at once). Those requests never reached our server, so sending one again cannot repeat a change.
// Our own limits answer 429 with JSON; those are deliberate and are passed straight back.
const RETRY_DELAYS_MS = [1000, 2000, 4000];

const turnedAwayByHost = (response: Response): boolean =>
  response.status === 429 && typeof response.headers?.get === 'function'
  && !/json/i.test(response.headers.get('Content-Type') ?? '');

/** A stream or a Request object's body can only be sent once. */
const canSendAgain = (input: unknown, init?: RequestInit): boolean =>
  (typeof input === 'string' || input instanceof URL) && (init?.body == null || typeof init.body === 'string');

/** Resolves false when the caller gave up while waiting. */
const wait = (ms: number, signal?: AbortSignal | null): Promise<boolean> => new Promise((resolve) => {
  if (signal?.aborted) { resolve(false); return; }
  const finish = (ready: boolean) => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    resolve(ready);
  };
  const abort = () => finish(false);
  const timer = setTimeout(() => finish(true), ms);
  signal?.addEventListener('abort', abort);
});

export const withBusyServerRetry = (send: typeof fetch): typeof fetch => async (input, init) => {
  let response = await send(input, init);
  if (!canSendAgain(input, init)) return response;
  for (const delay of RETRY_DELAYS_MS) {
    if (!turnedAwayByHost(response)) return response;
    // Spread the retries out, so everything turned away together does not come back together.
    if (!(await wait(delay * (0.75 + Math.random() * 0.5), init?.signal))) return response;
    response = await send(input, init);
  }
  return response;
};

let installed = false;
export const installBusyServerRetry = (): void => {
  if (installed || typeof fetch === 'undefined') return;
  installed = true;
  globalThis.fetch = withBusyServerRetry(globalThis.fetch.bind(globalThis));
};
