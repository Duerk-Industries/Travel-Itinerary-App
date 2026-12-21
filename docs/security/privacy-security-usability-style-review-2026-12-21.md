# Privacy, security, usability and style review — December 21, 2026

Reviewed the current local checkout after the December 20 fixes. The confirmed findings below are addressed locally; this document does not record a production deployment.

## Findings and fixes

| Area | Confirmed issue | Fix |
| --- | --- | --- |
| Account export privacy | A delayed export could download or open a share sheet after leaving the screen or switching accounts. | Account-specific privacy UI remounts on backend/credential changes. Unmount guards suppress delayed download/share actions, results and alerts. In-flight refs prevent duplicate exports and analytics-erasure submissions. Already opened OS share sheets or files cannot be recalled by these guards. |
| Consent privacy | An unfinished custom analytics/diagnostics selection persisted into another account's prompt. | The consent prompt is scoped to the current backend and credential. Switching accounts resets its custom choices to off. |
| Trait data privacy | Explicitly clearing notes with `null` left the old note in Postgres; Firebase cleared it. | Postgres now distinguishes an omitted note from an explicit null. Both adapters preserve omitted notes and remove explicitly cleared ones. |
| Trait API security | Mutation routes returned raw database error messages and accepted malformed field values. Firebase returned different errors for inaccessible and nonexistent traits. | Validate fields and IDs before storage. Unexpected failures return generic 500 responses and log no raw SQL/notes. Missing and inaccessible traits return the same 404. Existing owner-scoped storage checks remain in place. |
| Notifications | Older requests could overwrite a newer inbox; an initial service failure hid the inbox completely. Pending mark-read work could trigger follow-up reads after an account switch. | Use request generations and account-scoped UI; preserve an accessible error/retry state, distinguish loading/errors from an empty inbox, tolerate a missing socket, and stop stale navigation/follow-up reads. Preference reads started before a save cannot overwrite the result. |
| Push registration | The helper used the build's backend instead of the inbox's selected backend, and permission waits could outlive their account context. | Pass the selected backend and a current-scope guard. Stop registration after stale permission/token waits and recheck before updating preferences. |
| Automatic imports | Failed settings reads disappeared silently. A successful empty 204 mutation response was treated as a JSON failure. Controls gave no visible disabled/busy feedback. | Show a loading/error/retry state, retain compatibility when both endpoints are absent, handle 204 responses, reject stale reads, and disable controls while loading/saving. Account changes discard the old history and mutation state. |
| Style consistency | Automatic-import settings lacked the neighboring privacy card's heading, border, spacing and button treatment. Error styling was inconsistent between settings surfaces. | Use shared theme entries for section headings, errors and disabled states; align card padding, radius, surface and borders with the privacy card. Controls keep at least 44-point touch targets and use theme colors in light and dark appearances. |

## Validation

Backend tests cover explicit note removal versus omission, owner isolation, indistinguishable missing/inaccessible responses, invalid input rejection and injected database failures. The existing itinerary-trait and privacy remediation suites also passed on pg-mem (26 checks). The trait security and privacy remediation suites passed 24 checks on a disposable Firestore emulator project; the CLI stopped the emulator afterward.

Frontend tests cover delayed exports after account switching/unmount, consent-selection isolation, failed import-settings recovery, 204 saves, disabled control appearance in both themes, stale notification reads and navigation, missing sockets, selected-backend push registration and account changes during permission waits. Existing consent, notification timing and theme consistency/contrast/spacing/dialog checks were also run. Both app and server TypeScript checks passed.

No database schema migration, dependency upgrade or new environment setting is required.

## Scope and limits

This review concentrated on account privacy controls, notification and automatic-import settings, trait storage/API behavior, and their shared styles. Prior access/session, draft, follower and deletion remediations remain in place. It is not an exhaustive penetration test or a visual audit of every screen. Production configuration and data, real-device permission/share behavior and the earlier browser-session/CSP design considerations were not verified here.
