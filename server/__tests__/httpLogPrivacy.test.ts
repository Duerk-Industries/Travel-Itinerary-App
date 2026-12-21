import request from 'supertest';

describe('HTTP access-log privacy', () => {
  const original = process.env.LOG_FORMAT;
  afterEach(() => {
    jest.restoreAllMocks();
    if (original === undefined) delete process.env.LOG_FORMAT; else process.env.LOG_FORMAT = original;
  });

  it.each(['json', 'text'])('omits query values and unsafe request IDs in %s access logs', async format => {
    process.env.LOG_FORMAT = format;
    jest.resetModules();
    const { app } = require('../src/app') as typeof import('../src/app');
    const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    const response = await request(app).get('/api/healthz?token=PRIVATE-TOKEN&code=PRIVATE-CODE&state=PRIVATE-STATE&email=PRIVATE-EMAIL')
      .set('X-Request-Id', 'unsafe?token=PRIVATE-HEADER').expect(200);
    const logs = info.mock.calls.map(args => String(args[0])).join('\n');
    expect(logs).toContain('/api/healthz');
    expect(logs).not.toContain('PRIVATE-');
    expect(response.header['x-request-id']).not.toContain('PRIVATE-');
    if (format === 'json') expect(JSON.parse(String(info.mock.calls[0][0])).path).toBe('/api/healthz');
  });
});
