# Test guide

[README](README.md) · [Documentation hub](docs/README.md) · [Manual rollout checklist](docs/operations/rollout-testing.md) · [E2E journeys](docs/e2e-test-plan.md)

Reviewed against scripts and runner configuration on 2026-11-08. Run commands from the repository root after `npm ci`. This guide documents how to validate a change; it does not claim that every listed check has passed for a particular release.

## Automated checks

| Check | Command | Scope |
|---|---|---|
| Root type-check command | `npm run typecheck` | App, server, messaging, domain and analytics |
| App + server Jest | `npm test` | Runs the sharded app and server suites; excludes Playwright/native device tests |
| App Jest | `npm run test:app` | Four shards through the shared shard runner |
| Server Jest | `npm run test:server` | Twelve shards through the shared shard runner |
| Focused app regression | `npm --prefix app test -- --runInBand useTripsData.test.tsx activityEditForm.test.tsx payerSelection.test.tsx` | Member loading, activity form and payer controls |
| Focused server regression | `npm --prefix server run test:single -- --runInBand __tests__/group-member-removal.test.ts` | Example targeted integration suite |
| Backend production build | `npm run build` | TypeScript and runtime asset copy |
| Web production export | `npm --prefix app run export:web` | Expo web bundle; separate from backend build |
| Browser journeys | `npm run playwright:install` then `npm run test:e2e` | Chromium against isolated API and Expo servers |
| Keyboard/selector browser regressions | `npx playwright test --config playwright.mobile-input.config.ts` | Mocked API at phone/desktop widths; separate config |
| Native launch smoke | `npm run e2e:maestro` | Requires Maestro and a running emulator/device with the app installed |
| All Maestro flows | `npm run e2e:maestro:all` | Device flows under `.maestro/` |
| Server suites on Firestore | `npm --prefix server run test:firestore -- <suites>` | Needs a running Firestore emulator; see [Database variants](#database-variants). **Required for any database change**, because production runs on Firestore |
| Firestore security rules | `npm --prefix server run test:firestore-rules` | Firestore and Auth emulators |
| Firestore index guard | `npm --prefix server run test:single -- --runInBand __tests__/firestoreIndexes.test.ts` | Fails if a composite index that gap-closing or blog queries need is removed from `firestore.indexes.json` |
| Legal pages in sync | `npm run check:legal` | Generated privacy HTML matches `docs/legal/privacy-policy.md` |
| Flag inventory in sync | `npm run check:docs:flags` | `docs/feature-flag-inventory.md` matches the flag YAML and fail-closed/cohort lists |
| Gap-closing evidence tooling | `npm run test:evidence:gap` | Tests the release evidence checker itself; the packet is filled by hand ([evidence runbook](docs/operations/gap-closing-evidence.md)) |

Use `npm run test:app:all -- --runInBand` or `npm run test:server:all -- --runInBand` for a non-sharded full Jest run. `lint` currently invokes package type checks; it is not a separate comprehensive style/security scan. Inspect [CI](.github/workflows/ci.yml) for the checks run on pull requests. Separate push-triggered production deploy workflows do not wait for CI.

## Database variants

Server Jest uses `server/jest.projects.js` and `server/__tests__/jest-setup.ts`. Despite the project display name `firebase`, the bootstrap defaults to **memory/pg-mem** through `JEST_DB_PROVIDER`. Setting only ordinary `DB_PROVIDER` does not select an alternate Jest backend.

For Firestore, start local emulators first (Firestore for adapter tests; Firestore **and Auth** for rule tests) and use:

```sh
npm --prefix server run test:firestore -- __tests__/group-member-removal.test.ts
npm --prefix server run test:firestore-rules
```

The wrapper defaults to emulator `127.0.0.1:8080` and throwaway project `demo-server-tests`; `TEST_FIRESTORE_PROJECT` overrides the project. Set `FIRESTORE_EMULATOR_HOST` if your emulator runs elsewhere. If you already keep development data in an emulator on 8080, start a separate one on spare ports for tests. Each test file starts from an empty emulator database.

Firestore-rule tests have their own wrapper. Suites that seed raw SQL need Postgres or memory. Shared helpers in `server/__tests__/providerRows.ts` let a suite seed rows on either adapter; use them for new tests. The gap-closing suites all pass on both adapters. The [completion audit](docs/operations/gap-closing-remaining.md#continuation-firestore-parity-everything-that-runs-on-postgres-runs-on-firestore) lists them and the few known Firestore-only exceptions.

For Postgres Jest, set `JEST_DB_PROVIDER=postgres` and a **disposable** `DATABASE_URL` in the test process. Test setup/cleanup writes data. Never use a production database. Memory tests do not cover hosted Firestore indexes, rules, credentials, storage or actual external-provider delivery. Use emulator and isolated deployed checks for changes to those paths.

## Browser test environment

[`playwright.config.ts`](playwright.config.ts) starts its own API on **4011** and Expo frontend on **4173**; do not start regular development servers first. Defaults are two local workers and memory storage. `E2E_MODE=1` skips local dotenv credentials, and mail/provider-delivery notification work is disabled. Test helpers/stubs do not validate live mail, payments or AI providers.

| Variable | Meaning |
|---|---|
| `DB_BACKEND` | `memory` (default), `firebase` (running emulator), or `postgres` (disposable database) |
| `E2E_API_PORT`, `E2E_WEB_PORT` | Change isolated server ports |
| `E2E_REUSE_SERVERS=1` | Explicit local reuse only; servers must already have the correct E2E settings |
| `E2E_AUTH_SECRET` | Override isolated signing secret |

Example PowerShell:

```powershell
$env:DB_BACKEND = 'memory'
npm run test:e2e -- --workers=1
```

Failures retain screenshots/traces in `test-results/`. Use `npx playwright show-report` or `npx playwright show-trace <trace.zip>`. See the [E2E plan](docs/e2e-test-plan.md) for journeys and the dedicated mobile-input config. Browser emulation does not replace physical iOS/Android keyboard, deep-link, notification or storage checks.

## What to validate by change

| Change | Required evidence to select |
|---|---|
| Membership/selectors | Roster load/failure/trip-switch regression, active/pending/removed members, activity participants + one payer, save/reopen on overview and Activities |
| Expenses | Splits, coverage, currency totals and rounding; mirrored coverage validation; CSV/report and payer behavior |
| Authorization/tiers/flags | Ordinary user vs admin; excluded cohort; denial response; no writes on denial; audit log; wait through cache TTL |
| Schema/adapter | Targeted API tests on pg-mem **and** the Firestore emulator; index guard test; migration/index/backfill in isolated target environment |
| Feature flags | `npm run check:docs:flags`; missing-row test for any new fail-closed flag; capability endpoint matches the route gate |
| AI/imports | Quotas, retry/idempotency/duplicate behavior, invalid inputs, recorded provider/model, review/assign; one controlled provider check where applicable |
| Billing/privacy | Signed webhook/cleanup behavior and entitlement reconciliation; use subsystem runbooks |
| Web/native UI | Phone/desktop layout and keyboard/modal behavior; physical devices for native changes |
| Itinerary drafts | `server/__tests__/agents/` on pg-mem **and** the Firestore emulator (`npm --prefix server run test:firestore -- __tests__/agents`); the race tests in `draftForks.test.ts` are skipped on pg-mem and must pass on Firestore (and on real Postgres when available). App: `ItineraryDraftReview.test.tsx`, `itineraryDrafts.test.ts`, `appRoutes.test.ts`. E2E: `app/e2e/itineraryDrafts.spec.ts`. Check by hand: estimates never create a ledger expense; with the flag off, generation writes to the trip exactly as before |
| Blocking and reporting | `server/__tests__/userSafety.test.ts` and `blog-photo-engagement.test.ts` on pg-mem **and** the Firestore emulator, plus the blog engagement and notification suites it touches. App: `userSafety.test.tsx`, `blogCommentThread.test.tsx`, `renderedTextContrast.test.tsx`. E2E: `app/e2e/blog-photo-engagement.test.ts`. Check by hand with two accounts on one trip: after a block neither sees the other's posts, photos or comments, @mentions and notifications stop, and Unblock in Account → Privacy brings the content back; a report appears in Admin → Reports and nothing is hidden until an admin acts |
| Blog follows and profiles | `server/__tests__/blog-follows.test.ts` on pg-mem **and** the Firestore emulator; `firestoreIndexes.test.ts`. App: `blogFollows.test.tsx`, `appRoutes.test.ts`. Check by hand with the flag on: a profile lists only public trips with public posts; signed out shows **Sign in to follow** and returns to the page after sign-in; a follow appears in Account → Privacy and gives no access to the trip; a block removes it. Alerts (same test file): one new-follower update per pair of people; new-post alerts are off until chosen, at most one per person per day, public posts only, and are checked again before sending. App: `shareTripModal.test.tsx` covers blocking a Trip Follower. Browser: `app/e2e/blog-followers.test.ts`, which also needs `user_blocking`, `notifications_in_app` and `planning_notifications` on |
| AI Draft for the trip blog | `server/__tests__/blog-ai-draft.test.ts` on pg-mem **and** the Firestore emulator, `blog-ai-draft-writer.test.ts`, `visibility-matrix.test.ts`, `firestore-trip-deletion.test.ts` (emulator). App: `blogAiDraft.test.tsx`, `exifCapture.test.ts`; browser: `app/e2e/blog-ai-draft.test.ts`. The AI and Wikipedia are always replaced in tests. Check by hand before release: photo locations from a real iPhone and Android phone, in the app and in the phone's browser; and every claim in drafts of real trips whose travelers agree |
| Audience lists and blog visibility | `server/__tests__/blog-audience-lists.test.ts` on pg-mem **and** the Firestore emulator, plus the other `blog-*` suites; a new way of reading blog content needs a test there with a Trip Follower who is not on the list. App: `audienceLists.test.tsx`. Check by hand with two Trip Followers and the flag on: only the one on the list sees the post, its photo and its comments; the other sees no sign of it |
| Who can see blog posts, photos, Stories, comments or alerts | `server/__tests__/visibility-matrix.test.ts` on pg-mem **and** the Firestore emulator. Add a row or a read path there for any new viewer, audience or way of reading. Write the expected result by hand; don't take it from `viewerAccess.ts`. CI runs it on Firestore with the other social suites, plus the security rules and three browser tests |
| Home feed | `server/__tests__/home-feed.test.ts` on pg-mem **and** the Firestore emulator; `home-feed-order.test.ts` (order across pages, held days, limits); `firestoreIndexes.test.ts`. After changing what it reads: `npx tsx scripts/measure-feed-reads.ts` in `server/` against an emulator, which fails if a request reads more than it reserved. App: `homeFeed.test.tsx`, `publicTripBlogEngagement.test.tsx`. E2E: `STARTUP_FORCE_ENABLE_FEATURE_FLAGS=home_feed,blog_following npx playwright test app/e2e/home-feed.test.ts` (skipped when the flag is off); it also checks that the Feed button in the top bar fits at 320 px and up. Check by hand with the flag on: a card from a followed person opens the public page and never the trip, and a day whose only new post is private does not appear for a blog follower |
| Moving an activity to another day by dragging, and opening the itinerary on today | `server/__tests__/activity-day-order.test.ts` on pg-mem **and** the Firestore emulator. App: `moveActivityByDragging.test.tsx`, `dayActivitiesOrdering.test.tsx`, `overview.test.tsx`. E2E at 390 px and 1280 px: `npx playwright test app/e2e/move-activity.test.ts`. By hand on an iPhone and an Android phone: drag an activity by its ⠿ handle onto a day, near the top and near the bottom of the screen |
| Save to my trip | `server/__tests__/saved-places.test.ts` on pg-mem **and** the Firestore emulator; `firestoreIndexes.test.ts`. App: `savedPlaces.test.tsx`. E2E: `STARTUP_FORCE_ENABLE_FEATURE_FLAGS=save_to_trip npx playwright test app/e2e/save-to-trip.test.ts` (skipped when the flag is off). Check by hand with the flag on: a saved place carries no cost, notes or booking details, and a place on a travelers-only note can't be saved by a follower |
| Journal views, itinerary facts and public recap | Run `saved-places.test.ts` on pg-mem and Firestore. App coverage includes `publicTripBlogLayout.test.tsx`, `publicTripBlogMap.test.tsx`, `tripBlogCleanup.test.tsx`, `blogJournalDraft.test.ts`, `blogOfflineQueue.test.ts`, and `blogUpload.test.ts`. Run `app/e2e/blog-visibility.test.ts` at narrow and wide widths. On iOS and Android, save a photo draft, close the app, reopen it offline, reconnect, and resume. Confirm one copy uploads with the selected audience. |
| Trip blog drafts, facts and who sees new posts | `server/__tests__/blog-journal-facts.test.ts` on pg-mem **and** the Firestore emulator. App: `tripBlogJournal.test.tsx`, `blogJournalDetails.test.tsx`, `blogJournalDraft.test.ts`, `blogOfflineQueue.test.ts`, `photoFirstComposer.test.tsx`, `incomingShareModal.test.tsx`. Anything that creates a post must start as Travelers only |
| Assistant photo suggestions | `server/__tests__/agents/mcpPhotos.test.ts` on pg-mem **and** the Firestore emulator (own photos only, private review, retention, revoked connection); `firestore-trip-deletion.test.ts` |
| Trip blog day editor | `server/__tests__/blog-day-editor.test.ts` on pg-mem **and** the Firestore emulator. App: `tripBlogDayEditor.test.tsx`, `publicTripBlogSimplified.test.tsx`, `photoFirstComposer.test.tsx`, `blogJournalDraft.test.ts`, `touchTargets.test.ts`. E2E at 390 px and 1280 px: `STARTUP_FORCE_ENABLE_FEATURE_FLAGS=trip_blog_day_editor npx playwright test app/e2e/blog-day-editor.test.ts` |
| Photo mosaics and trip pictures | `server/__tests__/blog-gallery.test.ts` and `blog-public-engagement.test.ts` on pg-mem **and** the Firestore emulator. App: `blogMosaics.test.tsx`, `photoFirstComposer.test.tsx`, `bannerPicturePicker.test.tsx`, `publicTripBlogLayout.test.tsx`, `keepsake.test.ts`. E2E: `app/e2e/blog-photo-engagement.test.ts`. By hand on phones: [trip blog photos](docs/operations/rollout-testing.md#trip-blog-photos) |
| Assistants adding photos, day coverage | `server/__tests__/agents/mcpPhotoUploads.test.ts` on pg-mem **and** the Firestore emulator |
| Photo details (date, place, camera) | `server/__tests__/agents/mcpPhotoUploads.test.ts` and `stories.test.ts` (read from the stored file, on pg-mem **and** Firestore). App: `exifCapture.test.ts`, `pickedPhotoDetails.test.ts`, `incomingShare.test.ts`. By hand on phones: an original HEIC photo through the picker, the camera and the share sheet. Android's photo picker removes the location |
| Google Photos picker | `server/__tests__/googlePhotos.test.ts` (Google is faked). App: `googlePhotos.test.tsx`. E2E: `STARTUP_FORCE_ENABLE_FEATURE_FLAGS=trip_blog_photo_composer npx playwright test app/e2e/google-photos.test.ts` (Google is faked). By hand against Google: the "Check" column in [feature activation](docs/operations/feature-activation.md) |
| Photo Stories | `server/__tests__/stories.test.ts` on pg-mem **and** the Firestore emulator; `firestoreIndexes.test.ts`. App: `stories.test.tsx`. E2E: `STARTUP_FORCE_ENABLE_FEATURE_FLAGS=home_feed,blog_following,trip_stories npx playwright test app/e2e/stories.test.ts` (skipped when the flag is off). Check by hand on a phone: choosing iPhone (HEIC) photos, holding to pause, and tapping forward and back |
| Deployment tooling | `npm --prefix server run test:single -- --runInBand __tests__/deploy __tests__/middleware/canarySafeMode.test.ts`; dry runs and paired artifact/evidence validation |

## Manual rollout testing

Follow the [rollout testing checklist](docs/operations/rollout-testing.md) for prerequisites, ordered actions, expected results, release evidence and rollback decisions. When turning on a feature that is switched off, use the "Check" column in the [feature activation guide](docs/operations/feature-activation.md). It includes ordinary-user checks, admin changes, participant/payer persistence, multi-user synchronization and native compatibility.

Feature flags are cached for up to 60 seconds; do not use an immediate click as the sole disablement assertion. The general entitlement service checks flags before tier entitlements; integration routes may use additional checks or response codes. Avoid hard-coding mutable tier limits in release expectations: inspect Admin → Tiers and record the tested values.

A successful `/api/healthz` or `scripts/smoke-test.*` only establishes HTTP liveness. It does not establish database readiness outside E2E, successful login, persisted writes or usable external integrations. A release needs recorded functional results as well as script evidence.
