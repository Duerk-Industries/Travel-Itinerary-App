# App security remediation — December 20, 2026

Source: [app privacy/security review](../security/app-privacy-security-review-2026-12-20.md). Scope: all seven findings. Changes are local; this document does not record a production deployment.

## Changes and acceptance criteria

1. **Current session authorization.** HTTP and Socket.IO check current account existence, role and the session security cutoff. Role changes invalidate web-backed sessions in both adapters; mismatched role claims are rejected for every account. Admin mutations close connected devices. Regression tests cover demotion, ordinary re-login and deleted accounts.
2. **Live access revocation.** Member removal, unfollowing, follower removal and account deletion close connected devices. Trip/chat/blog broadcasts check each recipient's current membership, account and session before delivery; a stale subscription cannot authorize a read even when eviction on another replica is delayed. Incoming socket events revalidate sessions; older-message reads also recheck trip access. Regression tests cover multi-device eviction, delayed subscriptions and delivery to remaining members.
3. **Firestore private records.** Expense/payment reads require active traveler membership. Raw transfer/lodging/activity/car-rental documents are also restricted to travelers because rules cannot redact individual fields. Followers retain trip/itinerary/blog access and the existing server-backed planning views. Rules tests verify permitted traveler reads and denied follower financial/booking reads.
4. **Log minimization.** HTTP access logs and request context omit query strings. Logger messages, URL metadata and error strings redact URL queries. Temporary login logging no longer includes raw email/username values. Regression tests cover JSON and text output.
5. **Honest scanning.** The no-op scanner rejects production/Cloud Run ingestion and cannot return PASSED. Development skips and batch-only checks have no scan timestamp. The authenticated scanner reports successful scanning only after its existing per-file attestation checks; intake carries that actual timestamp to persistence. Tests cover production rejection before file storage and genuine per-file results.
6. **Public auth abuse controls.** Registration and resend endpoints share durable IP/recipient quotas across web/device/legacy aliases. Confirmation resend also reserves a canonical-account cooldown so alternate identifiers do not increase email volume. Responses no longer distinguish a confirmed account from an unknown identifier. Tests cover aliases, different recipients/IPs, normalization and cooldown expiry.
7. **Connection withdrawal during onboarding.** Authenticated grant listing and deletion are allowlisted through age and password-setup gates. Ownership checks remain unchanged; new consent and other account access remain gated. Integration tests cover these states.

## Runtime settings

New auth settings use `getEnvValue` and the existing durable quota store:

| Setting | Production default |
| --- | --- |
| `AUTH_REGISTER_RATE_LIMIT_MAX` | 10 per IP and recipient |
| `AUTH_REGISTER_RATE_LIMIT_WINDOW_MS` | 900000 (15 minutes) |
| `AUTH_CONFIRMATION_RATE_LIMIT_MAX` | 10 per IP and supplied recipient |
| `AUTH_CONFIRMATION_RATE_LIMIT_WINDOW_MS` | 900000 (15 minutes) |
| `AUTH_CONFIRMATION_COOLDOWN_MAX` | 1 per canonical account/unknown identifier |
| `AUTH_CONFIRMATION_COOLDOWN_MS` | 60000 (one minute) |

The existing local/test quota defaults remain relaxed; tests set explicit small limits when verifying admission. Confirm trusted-proxy configuration at deployment; clients must not be able to choose the trusted caller address.

## Deployment requirements

- Publish the updated Firestore rules and verify traveler/follower behavior with synthetic staging accounts. No schema migration or additional Firestore index is required by these changes.
- Configure the real authenticated scanner (`INGESTION_VIRUS_SCAN_PROVIDER=clamav_http`, its URL and authentication settings) before enabling production uploads. Default/stub/legacy scanner labels now reject uploads in production. Verify clean, unavailable and failed scanner outcomes.
- Deploy the server changes to every replica. Recipient checks work against shared database state; Socket.IO adapter support determines whether explicit disconnections propagate across replicas. Configure/test a distributed adapter if cross-replica fan-out is needed; the changes do not introduce a message bus.
- Inspect infrastructure access logs and error tracking separately for sensitive query retention. Apply the organization's retention/incident process to historical logs if necessary.
- Verify real-client sign-in, demotion, removed travelers, pending onboarding and resend cooldowns in staging. Root dependency vulnerabilities were reviewed separately; this work does not change dependencies.

## Verification

All seven findings are implemented and covered by targeted checks:

- Server TypeScript check passed.
- Primary backend run: 151 tests in six suites passed. Broader integration run: 120 tests in nine suites passed. These overlap.
- Final role/session/socket regression run: 119 tests in three suites passed, including both expired and missing socket-session metadata. Final auth/plugin/intake compatibility run: 38 tests in six suites passed.
- Actual HTTP access-log privacy and logger checks: 11 tests in two suites passed.
- Firestore/Auth emulator rules suite: 13 tests passed against `demo-app-security-remediation`, including follower denial and traveler access.
- Firestore adapter parity: 39 tests in `securityRevocation`, `agentPrivacyControls` and `mcpWrites` passed against `demo-app-security-backend`. This includes all eight session/socket/onboarding regression cases plus plugin compatibility checks.
- `git diff --check` passed. The temporary emulator configuration was removed, and the CLI shut down its emulators.

These test runs overlap and should not be added together. No production deployment, real-user account mutation or infrastructure-log inspection was performed. The deployment requirements above remain operational checks. Browser credential-storage/CSP hardening from the review was advisory and is unchanged by this remediation.
