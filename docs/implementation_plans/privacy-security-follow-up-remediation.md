# Privacy/security follow-up remediation — December 20, 2026

Source: [follow-up review](../security/app-privacy-security-follow-up-2026-12-20.md). Scope: its three confirmed findings. Local implementation; no production deployment is recorded here.

## Implementation and acceptance criteria

1. **Follower disclosure.** Transfer (including `/api/flights`), lodging, activity and car-rental list responses use an explicit follower allowlist after image/rating enrichment. Each trip's current access is checked, including unscoped lists mixing member and follower trips. Followers receive schedule/location/display fields and aggregate ratings; booking references, notes, identity/payer/traveler fields, prices and unknown fields are excluded. Member responses retain their existing fields; outsiders receive no records. Existing booking mutation, CSV import and offline-bundle routes require membership; CSV exports constructed from list responses receive the same projection.
2. **Durable account cleanup.** Ingestion cleanup is a registered account-erasure step. Failure to persist the job stops identity deletion and returns an error. A failed cleanup step retains the subject and is retried after identity deletion; the endpoint returns HTTP 202 with `cleanup_pending` and the erasure job ID. Fully completed cleanup returns 204. Both are successful account-removal responses accepted by the current clients. Firebase ingestion deletion uses pages of 200 and propagates collection errors. Alias removal keeps the owner pointer until alias deletion succeeds, allowing partial-failure recovery.
3. **Deletion queue fairness and recovery.** Both adapters support attempt-range filtering before the result limit and deterministic oldest-first selection. The worker requests only jobs below the attempt cap; exhausted entries cannot occupy the retry batch. Per-job persistence errors are isolated so the batch can continue. Exhausted jobs retain their subject and completed steps for operator recovery.

## Operator recovery

Admins can list exhausted failures with `GET /api/admin/privacy/erasure-jobs?needsAttention=true`. The response excludes raw subject user IDs and marks each entry `needsAttention`. The list selects the oldest exhausted failures independently of newer completed jobs.

After resolving the underlying failure, an authenticated admin can call `POST /api/admin/privacy/erasure-jobs/:id/retry` with a JSON `reason` (1–500 characters). The action is audited before resetting the retry budget. Completed steps remain completed. Ordinary users receive 403, missing reasons receive 400, and completed/non-exhausted jobs cannot be resumed (409). A resumed job returns 200 on completion or 202 if cleanup still needs recovery. Repeatedly listing and resolving exhausted failures drains the operator queue.

The existing exhausted-job metric is a bounded observation of up to 100 current failed jobs per tick, not a unique cumulative count of affected accounts. No new environment settings or database schema changes are required.

## Verification

Regression coverage is in `server/__tests__/privacyRemediation.test.ts`, supported by the existing privacy-rights, trip-following, session/socket, assistant and admin suites. It exercises actual HTTP responses and database state on pg-mem and a disposable Firestore emulator project. Firebase-specific checks cover more than one ingestion write batch and a failed collection read followed by successful recovery.

Results: 163 tests passed across eight targeted pg-mem suites; 20 tests passed across the remediation and privacy-rights suites on Firestore. Server typechecking passed. The emulator CLI shut down the disposable project after testing. No frontend files or Firestore rules changed.

Production rules/configuration, already completed historical erasure jobs whose subject IDs were cleared, and records left by past failures need operational verification; local changes cannot identify or clean production residual data. The separate browser/mobile credential-storage and CSP hardening advice in the review is outside these three confirmed findings.
