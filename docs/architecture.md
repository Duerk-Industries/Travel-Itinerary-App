# Application architecture

[README](../README.md) · [Documentation hub](README.md) · [Configuration](configuration.md) · [Tests](../TEST_PLAN.md)

This describes the checked-in implementation as of 2026-11-08. Feature availability also depends on deployment configuration, database flags, cohorts, tiers, and credentials. Implementation plans describe intent and are not proof that a feature is enabled in production.

## Runtime and repository boundaries

| Area | Responsibility and source |
|---|---|
| `app/` | React 19, React Native 0.81, Expo 54 and TypeScript; one client for web, iOS and Android |
| `app/App.tsx` | Session bootstrap, selected trip, shared state and tab composition; `app/navigationConfig.ts` supplies React Navigation screen/deep-link mappings, including Admin/AI Operations; root `App.tsx` re-exports it |
| `app/hooks/` | Extracted data/session behavior, including `useTripsData.ts` for groups, trips and the active member roster |
| `app/tabs/` | Feature screens and their fetch helpers; `overview.tsx`, `activities.tsx`, lodging, transfers, expenses, ledger, account and `AdminTab.tsx` |
| `app/components/` | Shared forms, modal/keyboard boundaries, selectors, grids, maps and admin sections; `ActivityEditForm.tsx` is shared by activity and overview editing |
| `app/utils/` | Dates, map links, parsing, sessions, currency and client-side expense splitting/coverage |
| `server/src/` | Express 4 API, JWT/OAuth, authorization, database facade, services and integration boundaries |
| `packages/` | Workspaces: `domain`, `messaging`, `analytics`, `plaid-transactions`, `image-size-safe` |
| `functions/` | Firebase functions and emulator-related deployment assets; separate from the Express entry point |
| `scripts/`, `.github/workflows/` | Operational tools, release manifests/evidence, CI and deployment automation |

Canonical shared models are in [`server/src/types.ts`](../server/src/types.ts). Use the existing shared contracts rather than introducing screen-specific copies.

## Request and data flow

The client obtains a session and sends `Authorization: Bearer <token>` to the API. [`server/src/app.ts`](../server/src/app.ts) installs middleware and route groups; [`server/src/index.ts`](../server/src/index.ts) binds the server, initializes data/defaults and starts configured background work. Webhooks needing original request bytes are registered before ordinary JSON parsing.

Routes authorize account/group/trip access, apply feature and entitlement checks, and delegate to services and repositories. [`db.ts`](../server/src/db.ts) delegates to the cached adapter selected by [`db.providers.ts`](../server/src/db.providers.ts):

1. `USE_IN_MEMORY_DB=1` selects pg-mem.
2. Explicit `DB_PROVIDER` selects `postgres`, `firebase`, or `memory` (`dynamodb` is an unimplemented stub).
3. A Firestore emulator host selects Firebase.
4. Cloud Run/GCP runtime markers select Firebase; other runtimes default to Postgres.

Some rarely-changing Firestore reads are cached in process: the packing preset catalog, trip templates, the user email search index and display feature flags for 60 seconds, and airport search records for an hour. A write on the same instance clears the matching cache; other instances catch up when it expires.

**Production runs on Firestore** (Cloud Run selects the Firebase adapter). Postgres and pg-mem are used locally and in tests. Every data change must work on Firestore; see [Database variants](../TEST_PLAN.md#database-variants).

`DatabaseAdapter` is derived from the Postgres implementation, excluding internal transaction/query helpers. Firebase must match that public contract. Postgres migrations and Firestore indexes/access backfills are separate operational concerns; a memory test pass does not validate Firestore queries or rules.

## API areas

| Prefix | Scope |
|---|---|
| `/api/auth`, `/api/web-auth` | Authentication; web-auth compatibility alias |
| `/api/trips`, `/api/groups`, `/api/account` | Trips, membership, profiles, privacy/account flows and trip-blog functionality |
| `/api/transfers`, `/api/flights` | Transfers; `/api/flights` remains a permanent alias |
| `/api/lodgings`, `/api/activities`, `/api/car-rentals` | Trip items and completed-item ratings |
| `/api/expenses`, `/api/payments` | Expenses and ledger payments |
| `/api/itinerary`, `/api/itineraries` | Generation jobs and stored itinerary/day records |
| `/api/trips/:id/itinerary-drafts` | Itinerary drafts: review, partial apply, undo, revisions, forks and feedback (flag `itinerary_drafts`) |
| `/api/ingestion`, `/api/ingestion/gmail` | Document/mail intake, review and Gmail integration |
| `/api/billing`, `/api/plaid` | Optional subscription billing and bank transaction import |
| `/api/places`, `/api/maps`, `/api/affiliate` | Place lookup, maps and affiliate descriptors |
| `/api/trip-templates`, `/api/template-images`, `/api/traits` | Templates, images and travel preferences |
| `/api/notifications`, `/api/analytics` | Notifications and analytics intake |
| `/api/people`, `/api/account/blog-follows`, `/api/account/blog-followers` | Public profiles and blog follows (flag `blog_following`, fail-closed); not Trip Followers |
| `/api/account/audience-lists` | A person's private lists of Trip Followers, to limit a blog post to some of them (flag `blog_audience_lists`, fail-closed) |
| `/api/feed` | Home feed: the latest blog days a person may see, 20 at a time (flag `home_feed`, fail-closed) |
| `/api/stories` | Photo Stories: the row, posting, reactions, add to the day (flag `trip_stories`, fail-closed) |
| `/api/trips/:id/blog/ai-drafts`, `/api/account/blog-ai-draft` | AI drafts of blog days for travelers, and each person's permission (flag `trip_blog_ai_drafts`, fail-closed) |
| `/api/account/saved-places` | Places saved from trip blogs, and adding one to a trip (flag `save_to_trip`, fail-closed) |
| `/api/safety` | Blocking people and reporting content (flags `user_blocking`, `content_reports`); the admin review queue is under `/api/admin/reports` |
| `/api/admin` | Server-authorized administration, including billing/ingestion sections |
| `/api/internal/*` | Worker, billing, deploy and blog callbacks with their own authentication |
| `/public/blog`, sitemap routes | Published blog output |

Two more mounts aren't obvious from the table. `dataTransferRoutes` is mounted directly on `/api` and handles CSV/JSON import and export for activities, lodging, transfers, car rentals and day plans. `/api/admin/trip-templates` handles template administration. Real-time chat and presence use Socket.IO on the same HTTP port (`server/src/socket/`, shared types in `packages/messaging/`). See `app.ts` for exact mounts and each route file for validation. `/api/healthz` returns `ok`, `sha` and `revision`; outside E2E it is a liveness check, not a full database/provider readiness test. `/metrics` is the Prometheus route.

## Jobs, providers and collaboration

AI routing/capture/evaluation code lives under `server/src/ai/`; provider/model selection can be managed through Admin → AI Operations. Itinerary orchestration and async jobs live under `services/`. Ingestion has intake, extraction, review, assignment and worker paths; its queue mode determines whether work runs in-process or through authenticated callbacks. Configured schedulers also handle retention, retries, billing reconciliation, notifications, blog reconciliation and catalogs. Inspect `index.ts` and the relevant worker before relying on restart recovery or multi-instance behavior.

### Subsystems

Many subsystems ship switched off behind flags. The [feature activation guide](operations/feature-activation.md) says how to turn each one on.

| Subsystem | Main source | Flags (see [inventory](feature-flag-inventory.md)) | Reference |
|---|---|---|---|
| Maps (web, public, native) | `app/components/TripMap*.tsx`, `server/src/services/planningPointsService.ts`, `server/src/routes/staticMapRoutes.ts` (native stopgap) | `planning_web_map`, `planning_native_map`, `trip_day_map` | [Maps](operations/gap-closing-maps.md) |
| Discovery and day planning | `nearbyPlacesService.ts`, `planningOperations.ts`, `packages/domain/src/dayOrder.ts` | `planning_nearby`, `planning_day_order`, `planning_optimize_order`, `planning_trip_inspiration` | [Day order and inspiration](operations/gap-closing-day-order-inspiration.md) |
| Geocoding | `server/src/services/geocoder/`, `geocodingService.ts` | `planning_locate_items`, `planning_geocoding` | [Maps](operations/gap-closing-maps.md) |
| Imports | `server/src/ingestion/` (intake, extraction, assignment, workers) | `feature_ingest_*`, `planning_structured_import`, `planning_auto_assign` | [Ingestion rollout](ingestion-rollout.md), [P0](operations/gap-closing-p0.md) |
| Notifications | `notificationService.ts`, `notificationOutboxWorker.ts`, `planningNotificationScheduler.ts`; client `NotificationInbox.tsx` | `notifications_*`, `planning_notifications`, `activity_recap` | [P1](operations/gap-closing-p1.md) |
| Offline | `planningBundleService.ts` (server bundle); `app/utils/offlineTripCache.ts`, `offlineSnapshotStorage.*`, `app/hooks/usePendingWrites.ts`, `app/public/sw.js` | `trip_bundle`; native build `NATIVE_ENCRYPTED_STORAGE` | [Native storage](operations/gap-closing-native-storage.md) |
| Affiliate links | `getYourGuide*` config, service and routes (`/api/affiliate`); planned provider-neutral stays layer | `getyourguide_activity_suggestions` | [Stay22 plan](implementation_plans/stay22-integration-plan.md) |
| Trip blog | `server/src/routes/blog*.ts`, `publicBlogRoutes.ts` | `trip_blog_*` | [Blog architecture](trip-blog-social-architecture.md) |
| AI | `server/src/ai/`, itinerary services | `ai_*`, `itinerary_*` | [AI chapters](implementation_plans/Chapter_02_Core_AI_Platform_Architecture.md) |
| Billing and bank import | `server/src/billing/`, `packages/plaid-transactions/` | `premium`, `expense_import_plaid*` | [Tiers](tiers.md), [subscriptions](stripe-premium-subscriptions-checklist.md) |
| Blog follows and profiles | `blogFollowService.ts`, `blogFollowRoutes.ts`, `publicBlogRoutes.ts` (`/travelers`), `postAlertQueue.ts` and `postAlertService.ts` (new-post alerts, sent by `planningNotificationScheduler.ts`); client `PublicProfilePage.tsx`, `FollowButton.tsx`, `PostAlertToggle.tsx`, `BlockFollowerButton.tsx`, `BlogFollowsSection.tsx`, `app/tabs/blogFollows.ts` | `blog_following` (fail-closed) | [Social plan, step 3](social-feed-and-stories-plan.md#step-3-follow-public-blogs-with-a-simple-profile-page) |
| Blog day editor | `server/src/blog/dayOrder.ts` (photos by time taken until a day is ordered by hand), `legacySummary*.ts` (day summary to story, excerpts), `generatedFragment.ts` (copied itinerary text it hides), `blogPlaceReviewService.ts` (Rate a place: the itinerary's own star rating plus a blog entry); client `tabs/tripBlog.tsx`, `BlogRatePlaceDialog.tsx`, `PhotoFirstComposer.tsx` | `trip_blog_day_editor` (fail-closed) | [Plan status](implementation_plans/blog-simplification-discovery.md#phases-2-to-4) |
| AI Draft | `blogAiDraftRoutes.ts`, `blogAiDraftService.ts` (rules), `blogAiDraftWorker.ts` (saved runs, resumed by a sweep and `POST /api/internal/blog/ai-drafts`), `blogAiDraftDay.ts`, `blogAiDraftPlaces.ts`, `blogAiDraftWriter.ts` (prompt and checks); storage `blog/aiDraftStore.ts` in `blog_ai_day_drafts`, `blog_ai_draft_runs` and `blog_photo_locations`, which nothing else reads; client `useAiDrafts.ts`, `BlogAiDraftCard.tsx`, `BlogAiDraftControls.tsx`, `BlogAiDraftSection.tsx` | `trip_blog_ai_drafts` (fail-closed) | [AI Draft plan](implementation_plans/ai-draft-trip-blog-plan.md) |
| Who can see a blog item | `server/src/blog/viewerAccess.ts` (every blog read path uses it), `dayMedia.ts`, `audienceListService.ts`, `audienceListRoutes.ts`; client `AudienceListsSection.tsx`, `BlogAudiencePicker.tsx`, `BlogItemAudienceEditor.tsx`, `app/tabs/audienceLists.ts` | `blog_audience_lists` (fail-closed) for lists; the visibility check itself is always on | [Social plan, step 4](social-feed-and-stories-plan.md#step-4-named-audiences) |
| Home feed | `homeFeedService.ts` (built at read time, checks every item with `viewerAccess.ts`), `server/src/blog/dayActivity.ts` (keeps the dates the feed sorts by; `feedReconciliation.ts` checks them daily), `homeFeedFirebase.ts` / `homeFeedPostgres.ts`, `homeFeedRoutes.ts`; client `app/tabs/homeFeed.tsx`, `app/utils/publicReactions.ts` | `home_feed` (fail-closed); blog-follow cards also need `blog_following` | [Social plan, step 5](social-feed-and-stories-plan.md#step-5-home-feed) |
| Save to my trip | `savedPlaceService.ts`, `savedPlaceRoutes.ts`, `server/src/blog/placeName.ts`, `savedPlacesFirebase.ts` / `savedPlacesPostgres.ts`; client `SaveToTripButton.tsx`, `SavedPlacesSection.tsx`, `app/tabs/savedPlaces.ts` | `save_to_trip` (fail-closed) | [Social plan, step 6](social-feed-and-stories-plan.md#step-6-save-to-my-trip) |
| Photo details | `packages/domain/src/photoMetadata.ts` (one reader for date, place and camera in JPEG, PNG, WebP and HEIC; copied to `server/src/utils/` by `scripts/sync-planning-points.cjs`). The app reads a photo before converting it; `blogMediaProcessingService.ts` reads the uploaded file and fills in the rest, then stores pictures without any of it. `presentItem` in `viewerAccess.ts` keeps the details from everyone but the uploader | none | [Privacy notice](legal/privacy-policy.md) |
| Google Photos picker | `googlePhotosService.ts`, `googlePhotosRoutes.ts` (`/api/photos/google`; stores nothing, the access token travels sealed); client `GooglePhotosDialog.tsx`, `app/utils/googlePhotos.ts` | `google_photos_picker` (fail-closed) | [Activation](operations/feature-activation.md) |
| Photo Stories | `storyService.ts` (visibility through `viewerAccess.ts`; `runStoryExpiryJob` runs in the hourly blog worker), `storyRoutes.ts`, `server/src/blog/storyFirebase.ts` / `storyPostgres.ts`; client `StoriesRow.tsx`, `StoryViewer.tsx`, `StoryComposer.tsx`, `app/tabs/stories.ts` | `trip_stories` (fail-closed); shown on the Home feed, so also needs `home_feed` | [Social plan, step 7](social-feed-and-stories-plan.md#step-7-photo-only-stories) |
| Photo mosaics (a `core.gallery` blog item each) | `createGalleryItem` / `updateGalleryCaption` in `server/src/blog/*Repository.ts`, `moveMediaToGallery` in `*MediaRepository.ts`; client `BlogMosaicDetails.tsx`, `BlogMosaicMover.tsx`, `PhotoFirstComposer.tsx` | `trip_blog_galleries` | [Blog plan](implementation_plans/trip-blog-benchmark-implementation.md) |
| Blocking and reporting | `userBlockService.ts`, `contentReportService.ts`, `safetyRoutes.ts`; client `app/tabs/safety.ts`, `BlockedPeopleSection.tsx`, `ReportContentButton.tsx`, `admin/ReportsSection.tsx` | `user_blocking`, `content_reports` | [Social plan, step 1](social-feed-and-stories-plan.md#step-1-blocking-and-reporting), [Admin](admin.md#content-reports-and-posting-suspension) |
| Chat and presence | `server/src/socket/`, `packages/messaging/` | — | [WebSockets and chat](websockets-and-chat.md) |
| Outside agents (A2A) | `server/src/agents/a2a/` (Agent Card, JSON-RPC server, task store, executor, skills); shares `server/src/agents/core/agentOperations.ts` with the MCP tools | `agent_a2a_server` (fail-closed) | [Outside assistants](agents.md#a2a-phase-5) |
| Itinerary drafts | `server/src/agents/core/` (service, diff, outbox, retention), `server/src/agents/store/` (one store per adapter), `itineraryDraftRoutes.ts`; client `ItineraryDraftsPanel.tsx`, `ItineraryDraftReview.tsx` | `itinerary_drafts` (fail-closed) | [Draft format](itinerary-import-export-schema.md#13-format-e--wb-itineraryv1-drafts), [plan](implementation_plans/mcp-a2a-implementation-plan-for-llm-coding.md) |

#### Itinerary drafts

A generated or imported itinerary is stored as a **draft**, not written to the trip. People review the difference against the live trip and apply the changes they pick. The parts:

- **Format.** Drafts hold `wb-itinerary/v1` payloads, validated by `server/src/agents/core/itinerarySchema.ts`.
- **Revisions.** Each draft keeps numbered revisions. The 50 newest are kept; any revision an application or a piece of feedback refers to is never pruned.
- **Store.** Business rules live once in `itineraryDraftService.ts`. Each adapter supplies a `DraftTx` transaction:
  - Postgres takes a row lock on the trip.
  - Firestore runs a buffered transaction, and a document create fails on duplicates.
- **Diff.** `itineraryDiff.ts` compares three ways: the draft, the trip as it was when the item entered the draft (the base), and the trip now. Booked, Completed and Cancelled items are never changed.
- **Apply and undo.** An apply is idempotent per operation key and records before-images. Undo restores the before-images, and only while nothing changed since the apply.
- **Estimates.** Estimates are stored as `estimatedCost`. They never become expenses.
- **Side effects.** Notifications, blog sync and the socket event `itinerary:drafts_changed` go through `domain_event_outbox`. The outbox is written in the same transaction as the change and dispatched by a leased sweep, so its state lives in the database rather than in process memory.
- **Built-in generator.** When the flag is on, the generator saves its result as a private draft instead of writing to the trip.

Use [WebSockets and chat](websockets-and-chat.md), [blog architecture](trip-blog-social-architecture.md), [ingestion rollout](ingestion-rollout.md), and the [AI implementation chapters](implementation_plans/Chapter_02_Core_AI_Platform_Architecture.md) for subsystem detail. The chapters include design/planning material; the checked-in service and flags determine actual behavior.

## Authorization and financial calculations

Authentication, trip membership and server RBAC remain authoritative. Admin visibility in the client is only an affordance. Admins bypass tier limits/entitlements and certain past-date checks, but do not bypass flags. General entitlement gaps are fail-open; designated rollout-sensitive flags are fail-closed. See [feature flags](feature-flags.md) and [tiers](tiers.md).

Expense splitting and coverage rollups run in `app/utils/costs.ts` and `coveredBy.ts`; server validation has a mirrored coverage helper. Keep both coverage implementations synchronized. Participant and payer selectors use active group members; an empty roster affects both controls. Test trip switches and refresh failures when changing roster loading.

## Client data caching

The app shell now supplies an account/environment/session-scoped TanStack Query client. Packing lists use declarative cached queries; trip items, financial views, directories, itineraries, blogs and supporting fetch-based screens use the shared response bridge with guarded cached callbacks. Sensitive authorization, admin, billing and bank-import reads stay fresh and unpersisted. See [shared screen caching](client-data-cache.md) for policies, encrypted native persistence, invalidation and migration instructions.

## Delivery boundaries

Web assets are exported with `npm --prefix app run export:web`. Express can serve static SPA assets, and hosted web delivery also uses Firebase Hosting. `npm run build` builds the backend, not every client artifact. Native releases go through EAS/store workflows and cannot be rolled back by a web/API traffic switch. [Deployment](production-deployment-guide.md) and [rollout testing](operations/rollout-testing.md) cover the different release paths.
