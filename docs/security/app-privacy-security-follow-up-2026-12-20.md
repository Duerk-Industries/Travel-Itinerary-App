# Privacy and security follow-up review — December 20, 2026

Review of the current local checkout after the earlier remediation. This is a code and local-test review, not verification of deployed rules, infrastructure or production data. No application behavior was changed during this review.

Follow-up: the three findings below are now addressed locally. See the [remediation record](../implementation_plans/privacy-security-follow-up-remediation.md) for implementation, acceptance criteria and operator recovery. The findings below preserve the behavior observed before those fixes.

## Findings

### 1. High: followers still receive private booking fields through REST

Locations: `server/src/routes/transferRoutes.ts:62`, `server/src/routes/lodgingRoutes.ts:27`, `server/src/db.postgres.ts:4499`, `server/src/db.postgres.ts:4620`, `server/src/db.firebase.ts:4304`, `server/src/db.firebase.ts:5033`.

The recent Firestore rules restrict raw booking documents to travelers, but the server-backed follower views still return those fields. Transfer lists accept followers and include `bookingReference`, passenger information, cost and payer IDs. Lodging lists include notes, costs, payer IDs and traveler IDs. The routes return the adapter results without a follower-specific projection. Both database adapters have this behavior, including list requests without a trip ID.

Local reproduction: create a transfer with a synthetic confirmation code and cost, follow its trip as a different user, then request `GET /api/transfers?tripId=…` with that follower's session. The response contains the exact confirmation code and cost even though `ensureUserInTrip` returns null. This was executed against the in-memory adapter; Firebase behavior was established by code inspection, not a new emulator run.

Impact: people given follow access can obtain booking credentials and financial details through the API. Restricting direct Firestore access does not protect the REST response. A confirmation code can be sensitive even when no cost policy is specified.

Recommended fix: define explicit follower response types with only the fields required for following the itinerary. Remove confirmation codes, private notes, passenger/payer identifiers and private financial fields before serialization. Apply the same policy to both adapters, both transfer aliases, scoped and unscoped lists, and related activity/car-rental/detail/export endpoints. Preserve full traveler views. Add negative HTTP tests alongside the direct-rules tests.

### 2. High: account deletion can succeed without durable cleanup

Locations: `server/src/routes/accountRoutes.ts:860`, `server/src/routes/accountRoutes.ts:866`, `server/src/routes/accountRoutes.ts:933`, `server/src/services/privacyRightsService.ts:63`, `server/src/ingestion/shared/repository.ts:3261`, `server/src/db.firebase.ts:2166`.

The deletion route ignores failures from `deleteUserIngestionData` and also catches failures from starting `requestErasure`, then proceeds to remove the account and return HTTP 204. These are distinct failure cases:

- If creating the erasure job fails, there may be no durable retry record at all.
- If ingestion cleanup fails, the erasure job does not include an ingestion cleanup step. It can finish successfully and clear its retry user ID while import/provider data remains. Firebase account cleanup does not independently delete those ingestion collections. The ingestion helper also swallows individual Firebase collection-read failures, allowing incomplete cleanup to appear successful.

Local reproductions used injected failures with synthetic accounts. A rejected `requestErasure` was followed by HTTP 204, a missing account and no erasure job. A rejected ingestion cleanup was followed by HTTP 204 and a completed job whose steps contained no ingestion/import cleanup. These tests establish the failure handling; they do not claim an observed production outage or residual production records.

Impact: retained imports, provider-connection data, telemetry or other records may have no reliable cleanup path after the account is gone. A success response does not distinguish account access removal from completion of data erasure.

Recommended fix: durably enqueue all cleanup before destructive account removal. Move ingestion cleanup into the retryable job, propagate partial collection errors, and paginate deletion work. Retain the subject reference until every required cleanup step completes. If job persistence fails, keep enough state to retry and return a retryable error rather than reporting completed deletion. Test partial failures and recovery on both adapters.

### 3. Medium: exhausted deletion jobs can starve retryable jobs indefinitely

Locations: `server/src/services/privacyRightsService.ts:254`, `server/src/db.postgres.ts:14051`, `server/src/db.firebase.ts:10271`.

The retention worker reads only the newest 100 failed jobs and newest 100 pending jobs. It then skips entries at the five-attempt limit. Both adapters sort and limit before the worker checks attempts. Once 100 newer failed jobs are exhausted, an older failed job is never selected, even if it still has retry attempts available. Sustained arrival of newer jobs can also delay older requests.

Local reproduction: persist 101 failed jobs, with the oldest at one attempt and the newer 100 at five attempts. The worker reports `exhausted: 100`, `retried: 0`; the oldest job remains at one attempt. The worker does not drain this backlog on later ticks because the selected exhausted jobs remain unchanged.

Recommended fix: select eligible retry work before limiting, process oldest due work first, and paginate. Give exhausted jobs an explicit operator-visible terminal/escalation state outside the retry queue, with an authorized recovery action. Add parity tests with more than one page of jobs and mixed attempt counts.

## Additional hardening

Web session tokens are stored in localStorage (`app/utils/session.ts:247`); native sessions use AsyncStorage (`app/utils/session.ts:267`). The Firebase Hosting script policy permits `unsafe-inline` and `unsafe-eval` (`firebase.json:37`). This increases the consequences of an injected script, but this review did not demonstrate an XSS exploit. Consider an HttpOnly browser-session design, native secure credential storage and a stricter script policy after checking Expo/App Check compatibility.

## Controls verified and test evidence

The current implementation includes current-user/role/session checks, socket membership revalidation and disconnection, restricted Firestore booking/financial rules, query-string log minimization, production rejection of no-op malware scanning, shared public-auth quotas, and connection withdrawal during onboarding restrictions. Existing targeted session/socket, log and assistant privacy tests passed. Firestore rules were inspected in this review; the earlier emulator verification is recorded in the previous remediation document and was not rerun here.

Executed locally:

- `securityRevocation.test.ts`, `httpLogPrivacy.test.ts`, `agents/agentPrivacyControls.test.ts`: 23 tests passed.
- `privacy-rights.test.ts`, `privacy-preferences.test.ts`: 12 tests passed.
- Four temporary audit tests reproduced the findings above; all passed with assertions describing the vulnerable behavior. The audit file was removed afterward so vulnerable behavior is not established as a permanent acceptance test.
- `npm audit --omit=dev --json` reported zero known vulnerabilities in the resolved workspace production dependency tree. This checks published advisories, not application authorization or all dependency behavior.

There were 39 distinct passing tests across these runs. The full test suite, mobile storage behavior on devices, production deployment settings, backup retention, provider-side retention, infrastructure access logs and incident-response operations were not verified. These findings are not a claim of legal compliance or a complete penetration test.

Recommended order: fix follower response disclosure and durable account cleanup first, then deletion queue fairness. Keep negative access-control and failure-recovery tests as acceptance criteria for those changes.
