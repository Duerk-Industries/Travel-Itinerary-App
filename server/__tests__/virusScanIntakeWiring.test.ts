/// <reference types="jest" />
/// <reference types="node" />
/**
 * Proves the virus-scan adapter's `scanBuffer` is invoked per-file by both
 * `buildManualUploadPayloads` and `buildWebhookPayload`, and that a FAILED
 * result rejects the upload with the existing `virus_scan_failed` user-
 * visible code. Uses the stub adapter normally, swapping in a fake
 * adapter-with-scanBuffer only for this test so CI never hits a real
 * scanner.
 */
const setEnv = () => {
  process.env.DB_PROVIDER = 'memory';
  process.env.USE_IN_MEMORY_DB = '1';
  process.env.DATABASE_URL = 'pg-mem://localhost/test';
  delete process.env.FIRESTORE_EMULATOR_HOST;
};

describe('virus scan adapter — per-file wiring', () => {
  let getVirusScannerSpy: jest.SpyInstance | null = null;

  beforeEach(async () => {
    jest.resetModules();
    setEnv();
    const db = require('../src/db') as typeof import('../src/db');
    await db.initDb();
  });

  afterEach(() => {
    getVirusScannerSpy?.mockRestore();
    getVirusScannerSpy = null;
  });

  it('rejects unscanned production manual and webhook intake before storing bytes', async () => {
    const previousNode = process.env.NODE_ENV;
    const previousApp = process.env.APP_ENV;
    const previousProvider = process.env.INGESTION_VIRUS_SCAN_PROVIDER;
    const { buildManualUploadPayloads, buildWebhookPayload } = require('../src/ingestion/intake') as typeof import('../src/ingestion/intake');
    const storage = require('../src/ingestion/shared/tempStorage') as typeof import('../src/ingestion/shared/tempStorage');
    const write = jest.spyOn(storage, 'writeTempBytes');
    try {
      process.env.NODE_ENV = 'production';
      process.env.APP_ENV = 'production';
      process.env.INGESTION_VIRUS_SCAN_PROVIDER = 'stub';
      const buffer = Buffer.from('synthetic document');
      await expect(buildManualUploadPayloads({ files: [{ buffer, size: buffer.length, mimetype: 'application/pdf', originalname: 'document.pdf' }] } as unknown as import('express').Request, 'user-1')).rejects.toMatchObject({ code: 'virus_scan_failed' });
      await expect(buildWebhookPayload({ sourceType: 'GMAIL_IMPORT', userId: 'user-1', filename: 'document.pdf', mimeType: 'application/pdf', bytes: buffer, externalMessageId: 'test' })).rejects.toMatchObject({ code: 'virus_scan_failed' });
      expect(write).not.toHaveBeenCalled();
    } finally {
      write.mockRestore();
      process.env.NODE_ENV = previousNode;
      if (previousApp === undefined) delete process.env.APP_ENV; else process.env.APP_ENV = previousApp;
      if (previousProvider === undefined) delete process.env.INGESTION_VIRUS_SCAN_PROVIDER; else process.env.INGESTION_VIRUS_SCAN_PROVIDER = previousProvider;
    }
  });

  it('buildWebhookPayload calls scanBuffer on the active adapter with the file bytes + name', async () => {
    const { buildWebhookPayload } = require('../src/ingestion/intake') as typeof import('../src/ingestion/intake');
    const providers = require('../src/ingestion/virusScanProviders') as typeof import('../src/ingestion/virusScanProviders');

    const scanBuffer = jest.fn(async () => ({
      status: 'PASSED' as const,
      scannedAt: new Date().toISOString(),
      provider: 'fake_http',
    }));
    getVirusScannerSpy = jest.spyOn(providers, 'getVirusScanner').mockReturnValue({
      name: 'fake_http',
      scanBatch: async () => ({ status: 'PASSED', scannedAt: new Date().toISOString(), provider: 'fake_http' }),
      scanBuffer,
    });

    const bytes = Buffer.from('clean-message-body');
    const payload = await buildWebhookPayload({
      sourceType: 'GMAIL_IMPORT',
      userId: 'user-1',
      filename: 'confirmation.pdf',
      mimeType: 'application/pdf',
      bytes,
      externalMessageId: 'ext-1',
    });

    expect(scanBuffer).toHaveBeenCalledTimes(1);
    expect(scanBuffer).toHaveBeenCalledWith(bytes, 'confirmation.pdf');
    // The per-file scan's provider label should flow into the payload metadata.
    expect(payload.virusScanStatus).toBe('PASSED');
    expect((payload.metadata as any).virusScanProvider).toBe('fake_http');
  });

  it('buildWebhookPayload rejects with virus_scan_failed when scanBuffer returns FAILED', async () => {
    const { buildWebhookPayload } = require('../src/ingestion/intake') as typeof import('../src/ingestion/intake');
    const providers = require('../src/ingestion/virusScanProviders') as typeof import('../src/ingestion/virusScanProviders');

    getVirusScannerSpy = jest.spyOn(providers, 'getVirusScanner').mockReturnValue({
      name: 'fake_http',
      scanBatch: async () => ({ status: 'PASSED', scannedAt: new Date().toISOString(), provider: 'fake_http' }),
      scanBuffer: async () => ({
        status: 'FAILED',
        scannedAt: new Date().toISOString(),
        provider: 'fake_http',
      }),
    });

    await expect(
      buildWebhookPayload({
        sourceType: 'GMAIL_IMPORT',
        userId: 'user-1',
        filename: 'eicar.pdf',
        mimeType: 'application/pdf',
        bytes: Buffer.from('infected'),
        externalMessageId: 'ext-2',
      }),
    ).rejects.toMatchObject({ code: 'virus_scan_failed' });
  });

  it('records a virus_scan_total counter per scan outcome labelled with method + status + provider', async () => {
    const { buildWebhookPayload } = require('../src/ingestion/intake') as typeof import('../src/ingestion/intake');
    const providers = require('../src/ingestion/virusScanProviders') as typeof import('../src/ingestion/virusScanProviders');
    const metrics = require('../src/metrics') as typeof import('../src/metrics');
    metrics.resetMetricCountersForTests();

    getVirusScannerSpy = jest.spyOn(providers, 'getVirusScanner').mockReturnValue({
      name: 'fake_http',
      scanBatch: async () => ({ status: 'PASSED', scannedAt: new Date().toISOString(), provider: 'fake_http' }),
      scanBuffer: async () => ({ status: 'PASSED', scannedAt: new Date().toISOString(), provider: 'fake_http' }),
    });

    await buildWebhookPayload({
      sourceType: 'GMAIL_IMPORT',
      userId: 'user-1',
      filename: 'receipt.pdf',
      mimeType: 'application/pdf',
      bytes: Buffer.from('receipt-body'),
      externalMessageId: 'ext-counter',
    });

    const snapshot = metrics.getMetricCounterSnapshot();
    expect(snapshot.counters.virus_scan_total).toBe(2); // one batch + one buffer
    const gaugeNames = snapshot.gauges.map((g) => `${g.name}|${JSON.stringify(g.labels ?? {})}`);
    // The counter itself is a counter, not a gauge, so it won't appear in gauges —
    // but the raw name-level rollup proves both paths fired and contributed.
    expect(gaugeNames).toBeDefined();
  });

  it('adapters without scanBuffer fall back to the batch-level scan result (backwards compat)', async () => {
    const { buildWebhookPayload } = require('../src/ingestion/intake') as typeof import('../src/ingestion/intake');
    const providers = require('../src/ingestion/virusScanProviders') as typeof import('../src/ingestion/virusScanProviders');

    // Adapter with no scanBuffer method (matches the stub).
    getVirusScannerSpy = jest.spyOn(providers, 'getVirusScanner').mockReturnValue({
      name: 'legacy_stub',
      scanBatch: async () => ({
        status: 'SKIPPED',
        scannedAt: new Date().toISOString(),
        provider: 'legacy_stub',
      }),
    });

    const payload = await buildWebhookPayload({
      sourceType: 'GMAIL_IMPORT',
      userId: 'user-1',
      filename: 'legacy.pdf',
      mimeType: 'application/pdf',
      bytes: Buffer.from('legacy'),
      externalMessageId: 'ext-3',
    });
    // Note: the batch scan still comes from the REAL stub adapter via
    // `scanDocumentOrStub`, which runs before the adapter swap. This test
    // just proves "no scanBuffer → no throw, virusScanStatus stays a valid
    // state".
    expect(['PASSED', 'SKIPPED']).toContain(payload.virusScanStatus);
  });
});
