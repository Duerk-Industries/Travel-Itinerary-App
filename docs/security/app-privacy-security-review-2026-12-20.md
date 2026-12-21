# App privacy and security review

Reviewed December 20, 2026. This is a review of the current checkout with focused local tests, not a production sign-off. No application behavior was changed during the review. Temporary audit fixtures were removed afterward.

## Assessment

The app has substantial privacy and security controls, but authorization revocation is not consistent across HTTP sessions, live sockets and direct Firestore access. Fix the three high-priority access-control findings before treating removal, demotion or follower access as reliable privacy boundaries.

| Priority | Finding | Evidence |
| --- | --- | --- |
| High | Existing admin sessions retain privileges after demotion | Reproduced over HTTP with synthetic accounts |
| High | Removed travelers retain their connected trip-room subscriptions | Reproduced with a real local Socket.IO connection |
| High | Firestore followers can read financial records excluded by REST | Reproduced against the checked-in rules in Firestore/Auth emulators |
| Medium | General HTTP logging retains sensitive query values | Reproduced with a synthetic query-token value |
| Medium | Production upload scanning can report success without scanning | Reproduced through the production branch of the stub adapter |
| Medium | Registration and confirmation resend lack application rate limits | Route/middleware inspection; no live email flooding attempted |
| Medium | Age enforcement blocks management of existing AI connections | Reproduced for authenticated requests with a missing birth date |

## Findings

### 1. High: demoting an admin does not revoke their existing admin session

References: `server/src/auth.ts:61–68,152–173`, `server/src/middleware/requireAdmin.ts:8–14`, `server/src/routes/adminRoutes.ts:1395–1397`, `server/src/db.postgres.ts:10573–10576`, `server/src/db.firebase.ts:7148–7151`.

Authentication attaches the role embedded in the issued session token. The admin middleware trusts that role. Changing the database role does not refresh it on subsequent requests or invalidate the old session, which has a 30-day server lifetime.

Verification: a synthetic admin demoted another synthetic admin through the real role-change endpoint. The database then reported `user`, but the demoted account's already-issued session still received HTTP 200 from `GET /api/admin/features`. Checking the correct role in the UI does not close the server-side gap. Privileged mutations use the same middleware.

Recommendation: check the current account and role at authorization time, and revoke privileged sessions when roles change. Reject sessions for deleted accounts as well; the current missing `getSessionSecurity` record is treated as having no invalidation timestamp. Add tests covering stale sessions after demotion, account deletion and privileged socket access. Account-deletion session behavior was identified by inspection, not independently reproduced in this review.

### 2. High: removing a traveler does not evict their live subscriptions

References: `server/src/socket/chatHandler.ts:68,193`, `server/src/socket/blogHandler.ts:12–23`, `server/src/socket/index.ts:55–58`, `server/src/agents/core/travelerRemoval.ts:24–29`.

Joining a trip room checks membership, and sending chat messages rechecks permission. However, membership removal updates data and assistant/draft access without evicting the person's already-connected sockets. Room broadcasts do not independently check each recipient's current membership. The existing socket disconnection helper is used for password changes, not traveler removal.

Verification: a local Socket.IO client joined a synthetic trip legitimately. The owner removed that traveler using the group-member API. A fresh database access check returned no access, while the client remained in the trip room and received a synthetic broadcast sent to that room. The test used a controlled room broadcast; the ordinary chat sender uses the same room for new-message broadcasts.

Recommendation: synchronously evict all of the removed user's sockets from affected chat and blog rooms, including follower/traveler variants. Cover removal, leaving, unfollowing, account deletion and multi-device connections. For multiple instances, ensure eviction reaches every replica. Keep per-event permission checks for client-initiated reads and writes as well.

### 3. High: direct Firestore financial reads are broader than REST access

References: `firestore.rules:71–74,197–205`, `server/src/db.firebase.ts:274–284,5588–5594,5830`, `server/__tests__/firestore.rules.test.ts:387–396`.

Follower projections have `canRead: true` and `canWrite: false`. Firestore rules authorize expense and payment document reads using only the generic trip-read permission. The REST adapter's financial-list functions require traveler membership. A Firebase-authenticated follower with a matching access projection can therefore read financial documents directly without going through the restrictive REST endpoint. The same broad rules expose full stored booking documents; review their fields against the intended follower disclosure policy too.

Verification: a temporary extension of the existing rules suite loaded the actual checked-in rules into a disposable Firestore/Auth project. The follower could read a synthetic expense's private note and a payment record. The suite's outsider, removed-user and write-denial checks also passed. This confirms a permission-policy mismatch rather than a completely open database.

Recommendation: require membership for private financial collections and use explicit redacted projections for follower-readable data. Align direct rules, HTTP authorization and disclosure policy. Add negative rules tests for expenses, payments and sensitive booking fields. Actual production impact depends on deployed rules and Firebase identity/projection wiring, neither of which was inspected live.

### 4. Medium: query credentials are written to general request logs

References: `server/src/app.ts:206–210`, `server/src/routes/webAuthRoutes.ts:197–200,229`, `server/src/routes/webAuthRoutes.ts:138,192`.

Both JSON and text access logs record `req.originalUrl`, including the query string. That full URL also enters request context. Confirmation and OAuth endpoints accept sensitive query values. Object-key redaction in the logger cannot sanitize values already embedded in a URL or message string. Login logging also includes raw account identifiers.

Verification: a request to the confirmation route with a synthetic token value produced a captured access-log line containing that value. This test did not use real credentials. The separate assistant-protocol logger already avoids query strings; the general logger does not.

Recommendation: log route/path identifiers and request correlation IDs, and omit or explicitly redact query parameters before creating logs or request context. Minimize raw account identifiers. Verify proxy, load-balancer, Cloud Run and error-tracking logs separately. Add assertions that representative sensitive query values never reach any log sink.

### 5. Medium: an upload can be labeled scanned without a scanner verdict

References: `server/src/ingestion/virusScanProviders/index.ts:12–21`, `server/src/ingestion/virusScanProviders/stubAdapter.ts:24–57`, `server/src/ingestion/intake/index.ts:41–69`.

The default/stub and certain legacy scanner labels resolve to an adapter with no per-file scanning implementation. In its production branch, when the local-stub flag is off, it returns `PASSED` without receiving document bytes or checking an external attestation. Manual intake can propagate that batch result as the effective scan status. Comments assume an out-of-band scanner, but this path does not prove that one accepted the file.

Verification: with production environment values and the stub flag off, `scanBatch()` returned `PASSED` and `scanBuffer` was absent. No real malicious file was needed or used. A deployment using the genuine authenticated scanner is a different configuration; mailbox intake also has additional admission requirements.

Recommendation: only report `PASSED` after a real per-file scan or authenticated out-of-band verdict bound to the uploaded content. Treat unavailable/unconfigured scanning as skipped, unavailable or quarantined according to an explicit policy. Do not assign a successful scan timestamp to an unscanned file. Verify the production provider setting and scanner failure behavior.

### 6. Medium: public account-creation and email-resend routes lack throttling

References: `server/src/routes/webAuthRoutes.ts:45,110,132`; `server/src/routes/authRoutes.ts:34,87,115`.

Login has an application rate limiter, but registration and confirmation resend do not have corresponding route-level admission checks. Registration/resend can perform database writes and send transactional email. The resend response also distinguishes already-confirmed accounts. CORS does not provide abuse protection for direct HTTP clients.

Recommendation: apply IP and recipient/account quotas, resend cooldowns and appropriate abuse monitoring to every auth alias. Keep outward responses consistent where possible. Confirm whether the production edge supplies additional protection. No burst of email was sent during this review, and external gateway limits were not inspected.

### 7. Medium: an age gate blocks revoking an existing AI connection

References: `server/src/auth.ts:117–141,159–171`; `server/src/routes/agentRoutes.ts:19–48`.

Connection listing/disconnect now correctly precede the plugin feature/entitlement gate. However, their router still uses general authentication, whose age-verification allowlist omits both operations. A person who connected before age enforcement was enabled must provide a birth date before they can manage that existing access. The password-setup allowlist also omits these privacy controls.

Verification: after enabling age enforcement for an authenticated synthetic account without a birth date, both connection listing and a disconnect request returned HTTP 403 with `AGE_VERIFICATION_REQUIRED`, before grant ownership handling. The password-setup case was identified by inspection.

Recommendation: permit authenticated self-service listing and revocation of existing connections through onboarding gates, preserving grant ownership checks and session validity. Keep creation, consent and privilege increases gated. Add coverage for age enforcement and password-setup states as well as feature/tier denial.

## Controls that are present

- Server-side trip membership checks, denied unauthenticated routes, admin auditing and a self-demotion guard.
- Login/password-change throttling and password-change session invalidation, including disconnection of live sockets.
- Explicit analytics/diagnostics preferences, current-notice checks, server-side consent admission, privacy signals and collection kill switches.
- Data export, durable erasure jobs, retries, retained job status and retention steps. Operational completion still depends on the scheduler and handling exhausted jobs.
- AI plugin trip selection, scope checks, private drafts, owner-approved direct apply/sharing, bounded revoked-grant retention and redacted external booking reads. Existing plugin-remediation tests passed again.
- Deny-all client Cloud Storage rules, scoped receipt reads with short-lived URLs, image-type checks and size limits. Blog image processing strips EXIF from processed variants.
- Browser hosting security headers and a service worker that excludes authenticated API data. Persistent offline data has separate account/environment ownership and cleanup logic.
- The root workspace dependency audit reported zero known vulnerabilities at review time.

## Further hardening and verification

Web session credentials are stored in `localStorage`, and native session credentials in AsyncStorage (`app/utils/session.ts:248,268`); server sessions last 30 days. The hosting CSP permits inline scripts and evaluation (`firebase.json:37`). These increase the consequences of script injection or local storage exposure, but no working XSS was demonstrated here. Evaluate platform-protected native credential storage, shorter/revocable privileged sessions, and a stricter CSP with compatibility testing. These are hardening recommendations, not additional confirmed exploits.

Production IAM, App Check enforcement, active database/storage rules, deployed headers, network controls, monitoring, backups, third-party retention/deletion, scanner configuration and real-provider sign-in were not inspected. No production account data was read or modified. This review does not establish legal compliance, complete test coverage or absence of other vulnerabilities.

## Validation

- Seven existing backend suites: 50 tests passed, covering privacy preferences/rights, group authorization, blog security, auth rate limits, AI plugin privacy controls and chat-handler authorization.
- Five temporary audit checks passed for stale admin roles, stale trip-room subscriptions, query logging, scanner status and age-gated connection management.
- A temporary extension of the Firestore/Auth rules suite: 13 tests passed, including the financial-read audit assertions, against project `demo-app-security-review`. The CLI stopped both emulators afterward.
- Frontend privacy/consent/session selection: six matching suites, 48 tests passed.
- `npm audit --json` at the workspace root: zero reported vulnerabilities. Standalone lockfile audits were not rerun.
- Temporary test/config/runner files were removed; only this review document remains as a new artifact.

The authorization and log-handling recommendations are consistent with OWASP's [Authorization Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html) and [Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html). These references inform the review; they do not certify this implementation.


## Remediation follow-up — December 20, 2026

All seven findings above have been addressed in the working tree. The original findings describe the pre-remediation state. See the [implementation and verification record](../implementation_plans/app-security-remediation.md) for changes and passing regressions on pg-mem and Firestore, including actual rules-emulator checks. Production rollout requires the updated rules and a configured authenticated scanner; this is not a production sign-off. The advisory browser credential-storage/CSP hardening recommendations remain separate from these seven fixes.
