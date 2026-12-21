# Privacy, security and usability review — December 20, 2026

Reviewed the current local checkout after the previous remediations. The confirmed issues below were fixed in this review. Changes have not been deployed.

## Findings and fixes

| Area | Finding | Implemented fix |
| --- | --- | --- |
| Native session security | Bearer tokens and full sessions were duplicated in unprotected AsyncStorage. Concurrent persistence could also race logout. | Sessions now use the existing Expo SecureStore dependency with device-only, unlocked accessibility. Legacy sessions migrate on successful keychain access, then plaintext entries are removed. No plaintext write fallback is used. Reads, saves and logout are serialized. A credential-free installation marker prevents an iOS keychain entry surviving uninstall from restoring an old sign-in; logout removes that marker before attempting keychain deletion. |
| API response privacy | Many private responses had no explicit HTTP storage prohibition. Planning bundles and a private blog insight response explicitly allowed storage/revalidation. | Authenticated responses, authentication errors and sign-in endpoints send `Cache-Control: private, no-store`. Authenticated responses vary on Authorization. The bundle and blog exception headers now also prohibit storage. Explicit application-managed offline caches and their access checks remain separate. |
| Draft privacy and reliability | Failed draft requests looked like empty history. A trip/account switch retained component state and allowed an old request to overwrite a newer list. Repeated import taps could submit duplicate drafts. | The panel remounts on account, backend, credential, trip or mode changes. Request generations and unmount guards reject stale results. Open reviews and pasted imports are discarded on scope changes. History distinguishes loading, errors with retry, and successful empty results. Imports have a busy state and duplicate-submit guard. Read-only trips do not request drafts. |
| Follower usability | Intentionally omitted booking data became zero costs, default room counts and “Not set”/“N/A” details after client normalization. | Follower API responses now explicitly mark private fields as omitted. The marker survives normalization. Detail views omit hidden booking fields; transfer and activity totals explain that booking details are private. Sensitive transfer columns are hidden. Genuine member zero-cost records and member offline views keep their existing behavior. |
| Lodging editor usability | The details dialog lacked its attendee list; grid saves could lack an active trip; a nullable editor state setter did not match the dialog contract. | Pass group members to the details dialog, require a selected trip for grid saves, and adapt the editor setter while preserving null/closed state. These changes also resolve the affected frontend type errors. |

The server's follower allowlist remains the security boundary. The new client marker is display metadata, not authorization. The client display filter does not replace server field filtering.

## Verification

Regression checks cover:

- SecureStore persistence, legacy migration, expiry, no plaintext persistence on failure, queued save/logout, uninstall leftovers and keychain-delete failure.
- Draft history loading/errors/retry, old responses after account/trip switches, open-review reset, access withdrawal and duplicate import taps.
- Follower API normalization, private details and totals, real member zero costs, transfer/activity dialogs, lodging dialogs and edits.
- HTTP cache headers on private lists, account data, a feature-enabled planning bundle, failed authentication and sign-in validation.
- Existing session/socket revocation, privacy-rights and assistant privacy controls.

The remediation and session/socket suites passed 21 checks against a disposable Firestore emulator project; the CLI shut the emulator down afterward. Targeted frontend and backend regression suites and both TypeScript checks were run. The workspace production dependency audit reported zero known advisories.

The frontend Jest library definitions now include ES2022 APIs used by the existing grid editors; this does not change the production JavaScript target.

## Scope and limits

This was a local code and automated-test review of account/session handling, API caching and access boundaries, follower displays, draft/history flows and the affected editors. Existing notification ownership checks, mailbox callback handling, deletion recovery and plugin controls were also inspected. It is not a production penetration test or an exhaustive audit of every screen.

SecureStore tests verify application calls and failure handling using a mock; hardware keychain behavior still needs device acceptance testing. Deployed headers/rules, provider retention, backups and historical residual data were not verified. Web sessions continue to use the current localStorage bearer-token design; this review does not establish resistance to XSS or replace the previously noted CSP/browser-session design hardening.
