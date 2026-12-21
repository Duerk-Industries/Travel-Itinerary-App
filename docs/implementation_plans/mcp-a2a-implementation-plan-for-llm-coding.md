# MCP and A2A Agent Integration — Implementation Plan for LLM Coding

**Source spec:** [mcp-a2a-agent-integration-plan.md](mcp-a2a-agent-integration-plan.md) (referred to below as "the spec"; `§n` means a section of the spec). Where this plan and the spec disagree, the spec wins. Raise the conflict instead of choosing silently.

**Status:** Phase 0 spike done 2026-12-10. Decisions and open items are in [mcp-a2a-phase-0-decision-record.md](mcp-a2a-phase-0-decision-record.md), which overrides the version, auth and limit guesses in this plan.

**How to use this document:** each numbered task is one mergeable unit of work. Implement it, add its tests, check its exit criteria, then move on. Do not start a task before the tasks it depends on have landed. Do not build anything marked **Deferred**. Tasks marked **⛔ Phase 0 gate** depend on a decision recorded in spec §14. If that decision is missing, stop and ask; do not guess an SDK version, protocol revision, wire shape or auth design.

**Repository conventions that apply to every task** (from `CLAUDE.md`):

- Every new DB operation goes through the `db.ts` facade and is implemented in `db.postgres.ts` **and** `db.firebase.ts`. `db.memory.ts` inherits Postgres through `...postgresAdapter`. Postgres schema changes need a dated `server/migrations/YYYYMMDD_name.sql` plus a `.rollback.sql`.
- Production runs on Firestore only. Run every new or affected server suite with `npm --prefix server run test:firestore -- <suites>`. Add each new composite query to `firestore.indexes.json`, covered by `server/__tests__/firestoreIndexes.test.ts`. Add deny rules for every new collection to `firestore.rules`, because only server services may read or write agent, draft and OAuth data.
- pg-mem has gaps: no `NOT EXISTS`, no `ANY($1::uuid[])`, no `INSERT…SELECT … ON CONFLICT`, and it drops rows on `IS NOT NULL` across joins. Concurrency and rollback suites must also run against real Postgres.
- Read env vars only through `getEnvValue()`/`getEnvFlag()`. Log only through `logInfo`/`logError`, and never log tokens, auth codes, prompts or draft payloads.
- Every new feature flag goes in `server/config/feature-flags.yaml`, followed by `npm run docs:flags`, a row in `docs/operations/feature-activation.md`, and an entry in `FAIL_CLOSED_FLAGS` in `server/src/services/entitlementService.ts`.
- Shared data models go in `server/src/types.ts`. Do not redefine them in the app or in services.
- testIDs follow `{entity}-{action}[-{id}]`.

---

## Dependency overview

```
Phase 0 (spike + decisions)
  ├─ 0.4–0.7 mapping / write budget / retention ──► Phase 1 (draft core, flag itinerary_drafts)
  └─ 0.1–0.3 SDK / protocol / auth decisions ─────► Phase 2 (OAuth + read-only MCP)
                                                       │
                              Phase 1 + Phase 2 ──────► Phase 3 (MCP writes + refinement loop)
                                                       │
                                                       ├─► Phase 4 (sharing + delegated apply)
                                                       └─► Phase 5 (A2A server)
Phase 6 (outside planners) — DEFERRED.  Phase 7 — optional, product decision.
```

Phase 1 depends only on the data and transaction decisions from Phase 0 (0.4–0.7), not on the SDK or auth choices. It can start as soon as those four tasks land, while 0.1–0.3 continue.

---

## Phase 0 — Spike and contract (spec §9 row 0, §14)

**Goal:** turn every open question into a recorded decision before production code depends on it. The spike code lives on a throwaway branch. Only the decision record and the test fixtures are merged.

| Task | Output | Detail |
|---|---|---|
| 0.1 | Spec §14: SDK record | Install the candidate MCP TypeScript SDK and `@a2a-js/sdk` on a spike branch. Run `npm --prefix server run build` and start `server/dist/index.js`, not `tsx`. Confirm that a minimal tool and a minimal A2A `SendMessage` handler run under CommonJS with `zod@^4.3.6`, including Zod-to-JSON-Schema output. Record exact versions, lockfile changes and any ESM bridge needed. Remember that `expo-server-sdk` failed for exactly this reason (see memory). If the SDK only runs as ESM, record the isolation option (`import()` inside a separate compiled entry, or a sidecar). Do not hand-write the protocol. |
| 0.2 | Spec §14: protocol pins | Pin one MCP protocol revision and transport profile, and one A2A release with its JSON-RPC binding (method names, Part shapes, task states, Agent Card fields). Note any older revisions you will also accept. |
| 0.3 | Spec §14: auth decision + client matrix | Compare (a) the MCP SDK auth router with a DB-backed provider written in this repo against (b) an established authorization server that federates the existing login. Record the choice, its owner and the security review it needs. For Claude Desktop, claude.ai, ChatGPT developer mode and Gemini custom connectors, record the OAuth registration method each actually uses (DCR, CIMD or pre-registered), whether it supports tools, resources, prompts and elicitation, and which account plans can use it. Use real test accounts. |
| 0.4 | Spec §14: schema/persistence mapping | Write the exact mapping from `wb-itinerary/v1` items to `Activity` and `ItineraryDetail` rows: each `kind`, day theme, duration, note body, checklist entries, `tripGuideMarkdown` → `Itinerary.planMarkdown`, undated `dayNumber` storage (aligned with `ItineraryDetail.day` and the placeholder-date convention in `tripRoutes.ts`), and canonical `Itinerary` selection when a trip has zero or several (`planningBundleInventory.ts`). Define how legacy `ItineraryDetail(kind: 'activity')` rows appear without duplicates. Deliver this as a table plus fixture JSON under `server/__tests__/fixtures/agents/`. |
| 0.5 | Spec §14: atomic apply budget | Prototype one apply of N mixed items in a Firestore transaction on the emulator, counting live rows, canonical itinerary, ref mappings, receipt, before-images, outbox and planning revision. Measure writes and bytes per item. Set and record the **maximum apply selection** (by write count and bytes) and the child-document layout for oversized revisions and receipts. Repeat against real Postgres with `withPlanningTransaction`. |
| 0.6 | Spec §14: retention policy | Record caps for open drafts per user and per trip, revisions retained (newest 50 plus pinned), receipt and feedback retention, expiry of authorization codes, consent interactions and A2A tasks, and how `privacyRightsService` deletion and `userDataExport` handle each new collection. |
| 0.7 | Spec §14: routing contract | Record the `firebase.json` rewrite list, the reserved top-level app routes (`oauth`, `app`, `trips`, …), the `/oauth/consent` and `reviewUrl` deep-link formats, and how `returnTo` survives email, Google and Apple sign-in. |
| 0.8 | Spec §9 | Re-estimate Phases 1–5, including the fork reconciliation work in spec §5.2, and list remaining blockers with owners. |

**Exit criteria:** spec §14 contains every item listed in its final paragraph. Each ⛔ task below points to a recorded decision.

---

## Phase 1 — Draft core with no protocol (spec §4, §5, §8.3, flag `itinerary_drafts`)

**Goal:** the built-in generator and a paste-JSON import write private drafts. People review, partially apply, retry and undo them on Firestore and Postgres. No agent code exists yet.

### 1A. Flag, types and schema

| Task | Files | Detail |
|---|---|---|
| 1.1 | `server/config/feature-flags.yaml`, `entitlementService.ts`, `docs/operations/feature-activation.md` | Add `itinerary_drafts` (`enabled: false`) and add it to `FAIL_CLOSED_FLAGS`. Run `npm run docs:flags`. Test that a missing row denies, and that an unrelated missing flag still fails open. |
| 1.2 | `server/src/types.ts` | Add `ItineraryDraft`, `ItineraryDraftRevision`, `ItineraryDraftApplication`, `ItineraryDraftFeedback`, `DraftSource`, `DraftAuthor`, `DraftVisibility`, `DraftStatus` and `DraftSuggestion` (the read-only transfer, lodging and car-rental envelope from spec §8.3 and §12.3). Add `estimatedCost?` and `estimatedCostCurrency?` to `Activity` and `ItineraryDetail`. Extend `AuditAction` with the draft actions. |
| 1.3 | `server/src/agents/core/itinerarySchema.ts` (new) | Zod definition of `wb-itinerary/v1` following spec §4: a kind-specific discriminated union (activity, place, note, checklist with entries), `.strict()` objects, every limit (60 days, 40 items per day, 100 unscheduled, 1,000 total, 2 KiB text, 32 KiB guide, 256 KiB serialized, 100 patch operations), duplicate `ref` and day-key rejection, calendar, time, cost and coordinate checks. Export `validateItineraryPayload(payload, trip)`: dated trips go through `assertDay` from `planningOperations.ts` (`dayNumber` must match the offset if given), and undated trips need `dayNumber` from 1 to `durationDays` with `date` absent or null. Never shift dates through the server timezone. Also export the patch-operation schema for `revise_itinerary`. |
| 1.4 | `server/src/agents/core/itinerarySchema.ts` | `toJsonSchema()` using Zod v4 JSON Schema output, plus a checked-in snapshot test. Any schema change must update the snapshot on purpose. |
| 1.5 | `server/__tests__/agents/itinerarySchema.test.ts` | Each limit at N and N+1, unknown fields, duplicate refs, invalid dates (Feb 30, out of trip range), dated versus undated trips, negative or non-finite costs, coordinates out of range, and the 0.4 fixtures round-tripping. |

### 1B. Persistence

| Task | Files | Detail |
|---|---|---|
| 1.6 | `server/migrations/2026MMDD_itinerary_drafts.sql` (+ rollback) | Tables from spec §5: `itinerary_drafts`, `itinerary_draft_revisions`, `itinerary_draft_applications`, `itinerary_draft_feedback`, `itinerary_draft_lineage` (lineage key to live record, **unique per trip and lineage**), `itinerary_draft_ref_mappings`, `domain_event_outbox`, plus the estimate columns on activities and itinerary details. Use unique constraints for `(draft_id, revision)`, `(actor, trip, operation_key)` and `(draft_id, sequence)`. Any composite payload over the 0.5 limit goes into child-row tables. |
| 1.7 | `db.postgres.ts`, `db.firebase.ts`, `db.ts` | CRUD and list functions: `createItineraryDraft`, `getItineraryDraft`, `listItineraryDraftsForTrip(tripId, viewerUserId, cursor)` (visibility filtering **inside the query**, not after it), `insertDraftRevisionCas(draftId, expectedLatest, revision)` as a compare-and-swap on `latestRevision`, `getDraftRevision`, `listDraftRevisions`, `appendDraftFeedback` (assigns `sequence` transactionally), `listDraftFeedbackSince(cursor)`, `updateDraftStatus`, `shareDraft` (one-way private → group). Firebase uses `runTransaction` reads before writes. |
| 1.8 | `firestore.indexes.json`, `firestore.rules` | Indexes `itinerary_drafts (tripId, status, updatedAt desc)`, `itinerary_draft_revisions (draftId, revision desc)` and `itinerary_draft_feedback (draftId, sequence)`, plus whatever the queries in 1.7 actually need. Deny all client access to the new collections. Extend `firestoreIndexes.test.ts`. |
| 1.9 | `server/__tests__/agents/draftRepository.test.ts` | Adapter-parity suite: CAS conflict on a stale `latestRevision`, a private draft hidden from another traveler and from followers in list, count and get, cursor pagination that leaks no counts, and revision pruning that keeps pinned revisions. Run on memory, `test:firestore` and real Postgres. |

### 1C. Diff engine (pure, no DB)

| Task | Files | Detail |
|---|---|---|
| 1.10 | `server/src/agents/core/liveProjection.ts` (new) | Project the live trip (`Activity` + `ItineraryDetail` + canonical `Itinerary`) into `wb-itinerary/v1` shape, applying the 0.4 rules for legacy activity-kind details. Mark protected items (`Booked`, `Completed` and `Cancelled` via `server/src/utils/itineraryStatus.ts`, plus linked details that inherit protection). Return an opaque `planningRevision`. |
| 1.11 | `server/src/agents/core/itineraryDiff.ts` (new) | `diffAgainstLive(base, proposed, live, refMappings, lineage)` is a three-way diff. Match by validated `wbTarget`, then by server ref mapping or lineage. Output stable operation IDs for add, field update, move, explicit remove, set theme, set guide, set checklist and conflict. Never infer removal from omission. Fuzzy matches from `findExistingTripItemMatches` produce a `possibleDuplicate` hint only. Protected-field edits produce a conflict. Changes between `Proposed` and `Needs Booking` are allowed; nothing else touches status. Leave booking references, payments, ratings and actual `cost` untouched. Redacted cost fields mean "not disclosed", never zero. |
| 1.12 | `server/__tests__/agents/itineraryDiff.test.ts` | A table-driven unit suite covering every row of spec §10 "Unit", plus omission versus explicit removal, a human edit between base and live, already-applied identical changes as no-ops, the theme, narrative and checklist operations, and redaction round-trips. |

### 1D. Draft service, apply, receipts and undo

| Task | Files | Detail |
|---|---|---|
| 1.13 | `server/src/agents/core/itineraryDraftService.ts` (new) | `createDraft`, `addRevision` (checks `basedOnRevision`, validates through 1.3, stores `baseSnapshot` and `basePlanningRevision`, enforces the 0.6 caps), `recordHumanEdit` (a revision with `author.kind = 'human'`), `restoreRevision` (a new revision, never a rewrite), `discardDraft`, `previewApply(draftId, rev, viewer)` returning operations plus a preview token bound to revision, live version, operation set and actor/grant. |
| 1.14 | `server/src/agents/core/tripDomainValidation.ts` (new) | Move the activity and detail validation used by `activityRoutes.ts`, `itineraryDataRoutes.ts` and `tripRoutes.ts` out of the route handlers, without changing behavior, so the apply path never calls HTTP routes. The existing route tests must pass unchanged. |
| 1.15 | `db.postgres.ts`, `db.firebase.ts`, `db.ts`: `applyItineraryDraftOperations` | **The highest-risk task.** One adapter-owned transaction that rechecks status, item versions and planning revision, creates or resolves the canonical `Itinerary`, writes live rows (new activities as `Proposed`, or `Needs Booking` when `needsBooking`, with `cost: 0` and the estimate fields), writes ref and lineage mappings (the unique lineage key makes a concurrent duplicate fail), and writes the receipt (operations, before-images, after-hashes, skipped refs), audit row, outbox events and a new planning revision. Postgres uses `withPlanningTransaction`. Firebase needs new transaction-aware primitives that take a `Transaction`. Existing helpers do not join a surrounding transaction (follow `planningOperations.ts` as the reference pattern). **Never call `upsertExpenseForSource`.** No network calls, blog sync or notifications inside the transaction. Reject selections over the 0.5 maximum before any write. |
| 1.16 | `itineraryDraftService.ts`: `applyDraft` | `applyDraft(draftId, rev, selection, operationKey, expectedPlanningRevision, actor)`: check the flag and permission, then check the idempotency key, scoped to actor, trip and operation and bound to a request hash. A matching hash returns the stored receipt; a different hash returns 409. Run 1.15, then compute status (`partially_applied`, or `applied` when nothing is pending) and return the new planning revision plus a refreshed preview of the remaining operations. A live removal in a non-human (agent) selection returns `HUMAN_REVIEW_REQUIRED` before any mutation. Phase 1 has only human actors, but build the check now. |
| 1.17 | `itineraryDraftService.ts`: `undoApplication` | Permission-checked transaction (both adapters) that undoes only if every affected record still matches its after-hash, nothing has become protected, and linked shared state is unchanged. Otherwise it returns a conflict listing the blocking items. It records `undoneAt` and an outbox event. |
| 1.18 | `server/__tests__/agents/draftApply.test.ts` | The spec §10 "Transactional integration", "Generation and continuation" and "Crash/size boundaries" cases: apply A, refresh, apply B, retry A (no duplicates or self-conflict); a human edit or booking between preview and commit conflicts; a lost-response retry returns the same receipt; an over-budget selection is rejected with no writes; an estimate creates no expense and leaves `cost` at 0; an update keeps a nonzero actual cost and its ledger row; undo after a later human edit conflicts. Run on `test:firestore` **and** real Postgres. |

### 1E. Outbox, notifications and realtime

| Task | Files | Detail |
|---|---|---|
| 1.19 | `server/src/types.ts`, `notificationTypes.ts`, `notificationService.ts`, notification preference validation and UI, templates | Add `NotificationCategory` values `itinerary_draft_shared` and `itinerary_draft_applied` (push, email and in-app according to preferences), and `itinerary_draft_revised` with a **server-enforced in-app-only** channel policy that preferences cannot override. |
| 1.20 | `server/src/agents/core/draftOutboxDispatcher.ts` (new) | A leased, repeat-safe dispatcher (reuse `scheduledJobLease.ts`) over `domain_event_outbox`. It sends notifications with a stable event and recipient dedupe key, resolving recipients against **current** membership and draft visibility at delivery. It calls `triggerBlogSyncForTrip` once per application and emits the Socket.IO refresh invalidation. It respects `canarySafeMode`. Kick it after commit and also on a schedule for crash recovery. |
| 1.21 | `server/__tests__/agents/draftOutbox.test.ts` | Crash between commit and dispatch: replay delivers once with no duplicate inbox rows. A member removed before dispatch gets nothing. Private-draft creation produces no group feed entry. Applying a private draft notifies the group with a live-trip link and no draft content. |

### 1F. Feedback

| Task | Files | Detail |
|---|---|---|
| 1.22 | `server/src/agents/core/agentFeedbackService.ts` (new) | Reactions (reusing value types from `itineraryReactionService.ts`, not its storage), comments and question answers keyed by `draftId`, `revision`, `itemRef?` and `questionId?`. `getFeedbackSince(cursor)` returns events, human revision diffs and application outcomes. Item feedback is marked outdated when the item changes in a later revision. A private draft accepts feedback only from its author. |

### 1G. REST routes

| Task | Files | Detail |
|---|---|---|
| 1.23 | `server/src/routes/itineraryDraftRoutes.ts` (new), `server/src/routes/itineraryDraftDtos.ts` (new), `app.ts` | Under `/api/trips/:id/itinerary-drafts`: list, get revision, preview/diff, create revision (human edit), share, apply, undo application, restore, discard, and feedback get/post. Mount it **before** the global `express.json()` with its own 320 KiB parser, the way `/api/admin/trip-templates` does. Validate the payload size separately at 256 KiB. DTOs are built explicitly from allowed fields and never include `baseSnapshot`, before-images or raw outbox bodies. Apply `costs:read`-equivalent redaction using existing `cost_tracking` entitlement checks. Map `EntitlementError` to 402. Gate on `itinerary_drafts`. |
| 1.24 | `server/__tests__/agents/itineraryDraftRoutes.test.ts` | Supertest: a 200 KiB payload succeeds and 330 KiB is rejected; a follower gets 404; another traveler gets 404 on a private draft and can read it after sharing; sharing is one-way; DTOs contain no snapshot fields; flag off returns 404 or 402 and existing endpoints are unaffected. |

### 1H. App: review UI, routing and rich-text hardening

| Task | Files | Detail |
|---|---|---|
| 1.25 | `app/utils/richText.tsx` | Allow only `https:` and `http:` link schemes before `Linking.openURL`, and disable raw HTML. Unit-test that `javascript:`, `data:` and custom schemes are rejected. Ship this first: it is a fix for an existing problem as well. |
| 1.26 | `app/App.tsx` | Make `parsePublicBlogPath` skip reserved top-level segments (`oauth`, `app`, `trips`, …, from 0.7). Add a web route for the draft `reviewUrl` deep link that keeps `returnTo` through login. Unit-test both. |
| 1.27 | `app/components/ItineraryDraftReview.tsx` (new) + fetch helpers co-located in `app/tabs/overview.tsx` | Day-by-day diff, per-operation checkboxes using stable operation IDs, conflict badges with keep current, use draft value or edit combined, inline edits (which create a human revision), "est. €22" estimate labels, a separate "Suggestion — not applied" section, `assumptions`, `openQuestions` with answer fields, reactions and comments, Apply selected, Apply all, Discard, revision history with restore, and an undo action on the receipt. |
| 1.28 | `app/tabs/overview.tsx` | Draft banner ("… proposed changes (rev N) · Review"). A private draft's banner shows only to its author, with **Share with group**. Followers never see it. |
| 1.29 | `app/tests/ItineraryDraftReview.test.tsx` | Diff rendering, selection, conflict states, private versus shared banner, estimate label, and suggestions excluded from selection. |

### 1I. Built-in generator writes drafts (spec §8.3)

| Task | Files | Detail |
|---|---|---|
| 1.30 | `server/src/services/itineraryAsyncService.ts` | When `itinerary_drafts` is on, branch **before** `persistResult` touches the live `Itinerary`, details or generated booking records. Convert the result to `wb-itinerary/v1` and create a private draft (`source.kind = 'builtin'`), and attach generated transfers, lodgings and car rentals as bounded `DraftSuggestion`s. No blog sync. With the flag off, the existing path is unchanged. |
| 1.31 | `server/__tests__/agents/builtinGeneratorDraft.test.ts` | Flag on: the live itinerary and booking collections are unchanged after generation, the draft exists and is private, and suggestions are present and not selectable. Flag off: the legacy test expectations still pass. |

### 1J. Forks and reconciliation (spec §5.2)

| Task | Files | Detail |
|---|---|---|
| 1.32 | `itineraryDraftService.ts`: `forkDraft` | `forkDraft(sourceDraftId, revision, actor, operationKey)` rechecks that the source is shared and the actor is a member. It snapshots fork-point content and the live base into an immutable record that is not pruned while the fork lives. It copies server lineage keys and nothing else (no approvals, history or comments). Retries return the same fork. |
| 1.33 | `server/__tests__/agents/draftForks.test.ts` | All "Forks" cases in spec §10, including two branches racing to apply the same inherited addition (exactly one live row, on Firestore and real Postgres) and source-revision pruning that leaves fork evidence intact. |
| 1.34 | `ItineraryDraftReview.tsx` | Show fork provenance and route competing-change conflicts through the 1.27 resolution controls. |

### 1K. Paste import, docs and E2E

| Task | Files | Detail |
|---|---|---|
| 1.35 | `app/components/ItineraryDocumentImport.tsx` or a sibling, plus a REST endpoint from 1.23 | "Paste itinerary JSON": validate through the server and create a private draft with `source.kind = 'import'`. |
| 1.36 | `docs/itinerary-import-export-schema.md`, `docs/architecture.md`, `docs/horizontal-scaling-requirements.md`, `TEST_PLAN.md`, privacy policy (then `npm run build:legal`) | Document `wb-itinerary/v1`, the draft subsystem, outbox state held in the DB, and draft retention. |
| 1.37 | `app/e2e/itineraryDrafts.spec.ts` | Seed a draft through REST, review it, apply part of it, check that items are `Proposed` or `Needs Booking` on the right days, and check that no ledger expense was created. |

**Exit criteria:** generation → review → partial apply → retry → conditional undo works on Firestore and real Postgres. The concurrency suites show no duplicate or lost edits. With the flag off, behavior is identical to today.

---

### Phase 1 as built (2026-12-10)

Phase 1 departs from the tasks above in these places. Later phases should build on what was built.

- **1.6.** There is no `itinerary_draft_ref_mappings` table. Each revision stores its ref → lineage-key map, and `itinerary_draft_lineage` maps a lineage key to the live record (unique per trip). Firestore keeps revision bases in a separate `itinerary_draft_bases` collection.
- **1.13.** There is no preview token. Operation ids are hashes of the change content and are recomputed inside the apply transaction. An id that no longer matches fails with `OPERATIONS_STALE`.
- **1.14.** `tripDomainValidation.ts` was not extracted. The apply path never calls HTTP routes: it validates through the `wb-itinerary/v1` schema and `isActivityType`, and it writes through the adapter's `DraftTx`. Extract the module when Phase 3 needs route-level rules (for example traveler assignment).
- **Outbox leasing.** Leases are taken per event with a conditional update or a transaction, not through `scheduled_job_leases`. Retention does use `scheduled_job_leases`.
- **Not implemented:**
  - the per-user rate limit of 200 revisions a day (Phase 3 adds it with MCP writes);
  - storing place locations on apply (there is no column).
- **Undo.** After an undo, the draft goes back to `open` when no other application stands.
- **Estimates and cost visibility.** A viewer without cost tracking is sent payloads without estimates. When that viewer saves an edit, the estimates are copied over from the previous revision.
- **Tests.**
  - The race tests are skipped on pg-mem, which has no transaction isolation. They pass on the Firestore emulator.
  - Real-Postgres contention runs and a check against deployed Firestore indexes are still open.
  - The e2e spec (`app/e2e/itinerary-drafts.test.ts`) runs only when the server starts with `STARTUP_FORCE_ENABLE_FEATURE_FLAGS=itinerary_drafts`.

## Phase 2 — OAuth and read-only MCP (spec §3 prerequisites, §6, §7.1 read tools, §7.2; flag `agent_mcp_server`)

**Goal:** Claude, ChatGPT and Gemini connect through OAuth and can read a trip.

### 2A. Platform prerequisites

| Task | Files | Detail |
|---|---|---|
| 2.1 | `server/config/feature-flags.yaml`, `entitlementService.ts` | Add `agent_mcp_server`, `agent_a2a_server`, `agent_direct_apply` and `agent_a2a_planners` (all `enabled: false`, all in `FAIL_CLOSED_FLAGS`). Seed MCP and A2A access as allowed in every tier (spec §6.6). Add rows to `feature-activation.md`. |
| 2.2 | `server/src/app.ts` | Mount `/.well-known/*`, `/oauth/*`, `/mcp` and `/a2a` (stub returning 404 until Phase 5) **ahead of** the global `cors(corsOptions)` and `express.json()`. Each gets its own Origin and CORS policy (`MCP_ALLOWED_ORIGINS`), body limit, `Cache-Control: no-store`, and request logging and context middleware. Build issuer and resource URLs from configured canonical origins, never from `Host`. |
| 2.3 | `firebase.json` | Add rewrites for `/mcp`, `/a2a`, the `/.well-known/*` documents and the backend `/oauth/*` endpoints before the SPA fallback, keeping `/oauth/consent` on the frontend. Leave the global `form-action 'self'` CSP as is (consent uses `fetch`, see 2.9). |
| 2.4 | `server/src/env.ts` consumers, `docs/configuration.md` | `AGENT_ISSUER_URL`, `MCP_RESOURCE_URL`, `A2A_RESOURCE_URL`, `MCP_ALLOWED_ORIGINS`, and any provider settings the 0.3 choice requires. |
| 2.5 | `server/src/agents/core/outboundFetchGuard.ts` (new) | SSRF guard for fetching CIMD documents, logos and JWKS: HTTPS only, resolve and check every IPv4 and IPv6 address at connect time, block private, link-local and metadata ranges, no redirects (or revalidate each hop), byte and time caps, bounded cache. Phase 6 will reuse this guard. |

### 2B. OAuth persistence and authorization server (⛔ Phase 0 gate 0.3)

| Task | Files | Detail |
|---|---|---|
| 2.6 | migration + both adapters + `firestore.indexes.json`/`firestore.rules` | `oauth_clients`, `agent_grants` (user, client, scopes, `tripIds`, `allTrips` opt-in, `createdAt`, `lastUsedAt`, `revokedAt`), `oauth_token_families`, `oauth_access_tokens` and `oauth_refresh_tokens` (keyed by SHA-256 hash), `oauth_authorization_codes` (single-use), and `oauth_consent_interactions` (single-use, bound to client, redirect, resource, scopes and PKCE). Use unique constraints and Firestore transactional create or compare-and-swap for single use. Derive indexes from the list, revoke and cleanup queries. |
| 2.7 | `server/src/agents/auth/` (new) | Implement whichever option 0.3 chose: authorization code with PKCE S256 only, exact redirect matching, DCR and CIMD (via 2.5), refresh rotation with reuse detection that revokes the whole family, revocation, metadata at `/.well-known/oauth-authorization-server` and `/.well-known/oauth-protected-resource/mcp`, 1-hour access tokens and 30-day rotating refresh tokens, and tokens bound to one canonical resource. Refresh never expands scope, resource or trips. Rate-limit `/oauth/register`, `/authorize` and `/token` by IP and client through `httpRateLimitService`. Do not advertise a method until it has been tested. |
| 2.8 | `server/src/agents/auth/authenticateAgent.ts` (new) | Middleware for `/mcp` and `/a2a` only. It verifies the token hash, an unrevoked grant, the resource match and a live user. It runs the password-setup and age-gate checks, sets `res.locals.canarySafeMode` and the request-context user ID, and attaches `{ userId, grantId, clientId, scopes, tripIds, resource }`. A session JWT is rejected here, and `/api/*` rejects agent tokens (add the assertion to the existing auth middleware). Invalid tokens get a proper `WWW-Authenticate` challenge. |

### 2C. Consent and connected apps

| Task | Files | Detail |
|---|---|---|
| 2.9 | `app/tabs/oauthConsent.tsx` (new), `App.tsx` route | `/oauth/consent?interaction=…`. Unauthenticated users go to login with `returnTo` kept (0.7). The screen shows the client name and logo labelled as unverified, the requested scopes, a trip picker defaulting to selected trips, and a separate all-current-and-future-trips opt-in with a warning. Approval is an authenticated `fetch()` with CSRF and interaction binding that returns `{ redirectTo }`, and the app navigates on the client. Followers cannot approve trip scopes. |
| 2.10 | `server/src/routes/agentRoutes.ts` (new) under `/api/agents` | Consent approve and deny endpoints (they recheck scopes and trip access), list my grants (with last use, no credentials), and revoke a grant (effective immediately on the next request). |
| 2.11 | `app/tabs/account.tsx` | "Connected apps and agents" section with a list and Revoke. |
| 2.12 | `privacyRightsService`, `userDataExport.ts`, trip membership removal path | Account deletion revokes grants and token families. The export lists grants without credentials. When a member is removed from a trip, the grant loses that trip on the next call and their private drafts on that trip are discarded. |
| 2.13 | `server/src/types.ts` `AuditAction`, audit writes | Grant create, revoke and refresh-reuse detection, with `grantId`, `clientId`, user and outcome. Account-level events do not appear in trip feeds. |

### 2D. Read-only MCP (⛔ Phase 0 gates 0.1, 0.2)

| Task | Files | Detail |
|---|---|---|
| 2.14 | `server/src/agents/core/tripContextService.ts` (new) | Allowlisted context DTO, **built field by field**, never by serializing the planning bundle and removing a few fields. It includes trip dates and destinations, traveler counts with optional display names, coarse age bands, shareable preferences, must-sees and pace, safe anchor timing and location (fixed bookings as read-only context, without confirmation codes), the current itinerary via 1.10, `basePlanningRevision` and protected markers. Money appears only with `costs:read` **and** the `cost_tracking` entitlement. Text written by other people is labelled `untrusted_user_content`, and imported email bodies are excluded. Size-bounded. |
| 2.15 | `server/src/agents/mcp/server.ts` (new), mounted at `POST /mcp` | Stateless Streamable HTTP using the pinned SDK, with no process-local session state. A per-request scope and trip check helper (`requireScope`, `requireTripAccess` with a live membership check on every call). Stable error mapping from validation, conflict, entitlement and flag errors to the SDK's tool-error shape with an application `code` and retry or review guidance. Unsupported HTTP methods get explicit responses. |
| 2.16 | `server/src/agents/mcp/tools/read.ts` | `list_trips` (only trips in the grant, with `hasDraft` respecting private-draft visibility), `get_trip_context`, `get_itinerary` (live or an authorized draft revision, redacted) and `search_attractions` (curated catalog and cached places only, so it can never reach a paid Places call). |
| 2.17 | `server/src/agents/mcp/resources.ts` | `wanderbunnies://trips/{id}/context`, `…/itinerary`, `…/drafts/{draftId}@{rev}` and `wanderbunnies://schema/itinerary-v1` (from 1.4), with the same scope checks as the tools. |
| 2.18 | `server/src/services/httpRateLimitService.ts` usage | Per-grant and per-user limits on `/mcp` (initially 60 calls a minute). |
| 2.19 | `server/__tests__/agents/mcpAuth.test.ts`, `mcpRead.test.ts`, `tripContextDto.test.ts` | The pinned SDK client over Streamable HTTP against the real `/mcp`, covering every case in spec §10 "Auth/adversarial", plus a DTO fixture full of secrets (passport, DOB, email, confirmation code, private trait, nested note URL) where none of them appear in the output. |
| 2.20 | `docs/agents.md` (new), `docs/operations/rollout-testing.md` | Steps to connect each client, the scopes, and the compatibility results. Use MCP Inspector, then each client against staging **through the public Hosting URL** (spec §10 "Public deployment"). |

**Exit criteria:** Claude (Desktop and claude.ai), ChatGPT and Gemini (through DCR) connect and read a trip on staging. No protocol URL returns SPA HTML. The adversarial auth suite passes on `test:firestore`. A security review of 2.6–2.8 is completed and recorded.

### Phase 2 as built (2026-12-10)

Phase 2 departs from the tasks above in these places. Guide: [docs/agents.md](../agents.md).

- **Prerequisites done first.** Node 22.12+ (Dockerfile `node:22-bookworm-slim`, every workflow, `engines`), and Jest 30 (`~30.5.2` in the root, app, server and plaid packages). Under Jest 30 a failing `expect(element).toBeNull()` takes about 6 s to format and starves RNTL `waitFor`, so 29 `waitFor(... toBeNull())` calls in `app/tests` became `.not.toBeOnTheScreen()`.
- **2.3 issuer origin.** Firebase Hosting forwards only the `__session` cookie to Cloud Run, but `oidc-provider` needs its own interaction and resume cookies. `AGENT_ISSUER_URL` therefore must be an origin served by Cloud Run directly (run.app or an API custom domain), with a path (`/oauth`). `/mcp` and the metadata documents stay on the Hosting origin, and `firebase.json` (plus both deploy scripts, which generate the Hosting config) rewrites `/mcp`, `/a2a` and `/.well-known/oauth-protected-resource/**` and `/.well-known/oauth-authorization-server/**`, but **not** `/oauth/**`, so `/oauth/consent` is the SPA's page.
- **2.6 persistence.** Two stores, not the five named collections: `oauth_records` (one row or document per oidc-provider model record, id SHA-256 hashed, with grant and uid hashes for family revocation and session lookup, and a compare-and-swap `consumed_at`) and `agent_grants`. Firestore uses a collection per model (`oauth_<model>`) plus `agent_grants`; all are denied to clients in `firestore.rules`. The one composite index is `agent_grants (userId, createdAt desc)`.
- **2.7.** Every authorization request asks for consent again (a custom interaction policy), so a person is never connected silently. Access tokens are opaque and bound to the MCP resource; refresh never widens scope or resource. A concurrent second use of a refresh token or code surfaces as `invalid_grant`, and a refresh reuse revokes the grant and writes `AGENT_REFRESH_REUSE_DETECTED`. Only `trips:read` and `costs:read` are advertised; later scopes join `ACTIVE_AGENT_SCOPES` with their tools.
- **2.9 consent binding.** There is no CSRF token. Approval requires the signed-in session JWT in an `Authorization` header (not a cookie), and resuming at the issuer requires a one-time approval code (hash stored in the interaction result) **and** the resume cookie of the browser that started the request.
- **2.11.** Connected apps sits under Account → Privacy and hides itself when `/api/agents/grants` answers 404 or 402, so no flag needed plumbing through the profile response.
- **2.12.** Member removal goes through `removeGroupMemberWithCleanup` (`server/src/agents/core/travelerRemoval.ts`) from both removal routes: the person's grants lose the group's trips and their private drafts there are discarded. Access is also re-checked on every call, so this is cleanup. Erasure has an `agent_grants` step that revokes tokens and deletes the rows (Firestore has no cascade). The export gains `connectedAssistants`.
- **2.13.** Audit actions `AGENT_GRANT_CREATED`, `AGENT_GRANT_REVOKED`, `AGENT_REFRESH_REUSE_DETECTED`. The grant `revokedReason` also allows `client` and `replaced`.
- **2.14.** The DTO reads both camelCase and snake_case keys: stored lodging, transfer and rental rows mix both across adapters, and the `Lodging` interface still declares snake_case. Traveler first names are supported by the service but not requested by any tool.
- **2.15.** The factory builds a fresh `McpServer` per request bound to the authenticated grant (`createMcpHandler(..., { legacy: 'stateless', responseMode: 'json' })`). Auth uses `authenticateAgent`, not the SDK's `requireBearerAuth`.
- **Not done here.**
  - The client matrix (Claude, ChatGPT, Gemini, MCP Inspector) needs real accounts and a staging deployment; the table in `docs/agents.md` is empty.
  - The security review of 2.6–2.8 is not recorded (table in `docs/agents.md`).
  - Real-Postgres runs; pg-mem and the Firestore emulator pass.
  - No browser-driven e2e of the consent screen (component tests only).
  - An Authorization Server Metadata alias for clients that look at the OIDC `openid-configuration` path is served by `oidc-provider` itself under `<issuer>/.well-known/openid-configuration`.

---

## Phase 3 — MCP writes and the refinement loop (spec §7.1 write tools, §7.2 prompts, §7.3, §12.2)

| Task | Files | Detail |
|---|---|---|
| 3.1 | `server/src/agents/mcp/tools/drafts.ts` | `propose_itinerary` (full payload, creates a new private draft or a revision of the caller's own draft with `source.grantId`, returns `{ draftId, revision, diffSummary, conflicts, reviewUrl }`) and `revise_itinerary` (patch operations from 1.3, compare-and-swap on `basedOnRevision`, operation key). A grant may revise only drafts it created. Body limit and size validation as in 1.23. Rate limit of 20 revisions per hour per trip. |
| 3.2 | same | `fork_itinerary_draft` (calls 1.32), `share_draft_with_group` (the caller's own private drafts only, one-way, sends `itinerary_draft_shared` through the outbox) and `get_feedback` (calls 1.22, with a cursor and redaction). |
| 3.3 | `server/src/agents/mcp/tools/trips.ts` | `list_groups` (only with the `trips:create` scope, active memberships only, no member lists) and `create_trip`. `create_trip` reuses the app's trip-creation domain checks (`trip_creation` flag, active-trip limit serialized against concurrent creates, past-date rule, usage). In one transaction with an operation key it creates the trip, adds it to **this grant only**, and records usage and a receipt. It never creates groups or memberships and never changes the owner. Extract the shared checks from `tripRoutes.ts` first, without behavior change. |
| 3.4 | `server/src/agents/mcp/prompts.ts` | `plan_trip`, `refine_day`, `incorporate_group_feedback` and `fit_around_bookings`. Each tells the model to read context first, respect anchors, fill `assumptions` and `openQuestions`, and call `propose_itinerary`. Never put untrusted trip text in tool descriptions. |
| 3.5 | `activityFeed.ts` usage | A shared draft and an applied draft produce trip feed entries attributed to the person and the connection. A private draft produces nothing visible to the group. |
| 3.6 | `server/__tests__/agents/mcpWrites.test.ts`, `createTripViaAgent.test.ts` | Spec §10 "§12.2 decisions", "Creation boundary" and "Representation boundaries" cases, plus another grant trying to revise a shared source draft (must fork instead). |
| 3.7 | Manual and eval | Run spec §7.3 steps 0–4 in Claude, ChatGPT and Gemini, and record the results. Build the 5-trip eval fixture set and score it with `itineraryStructureValidator` and the quality-gate rules (spec §10 "Model-quality eval"). |

**Exit criteria:** spec §7.3 steps 1–4 work end to end in all three clients. Estimates never create expenses. Notification counts match spec §12.2 exactly.

### Phase 3 as built (2026-12-11)

Built and tested on pg-mem and the Firestore emulator (`mcpWrites`, `createTripViaAgent`, `itineraryPatch`). Not done: 3.7 (the three-client run and the five-trip quality eval need real accounts and model calls).

- **Active scopes** are now `trips:read`, `costs:read`, `trips:create`, `itinerary:draft` and `feedback:read`. A tool or prompt is registered only when the grant holds its scope. `itinerary:apply` and `share:manage` stay inactive until Phase 4.
- **3.1.** `core/itineraryPatch.ts` is a pure engine (`add_item`, `update_item`, `move_item`, `remove_item`, `set_day_theme`). Its output goes through the ordinary revision path, so a patch cannot produce what a full proposal could not. `remove_item` on an item linked to a live record becomes a `removals` entry; refs, kinds and `wbTarget` cannot be changed. Repeat safety: revisions carry an `operationHash` (stored with the revision JSON in both stores, no schema change). A retry whose base is stale finds revision `basedOn + 1` with the same hash and returns it. A new draft uses a deterministic draft id derived from the grant and key, plus the same hash to detect a different request under one key. Limits: 20 changes an hour per person per trip and 200 a day per person (`httpRateLimitService`), payload size checked by the shared `assertItineraryPayloadSize`. Estimates are dropped for a caller without `costs:read` and the stored ones are restored when a whole-itinerary proposal revises a draft.
- **3.2.** `fork_itinerary_draft` passes the grant as the fork's source. `share_draft_with_group` is limited to drafts an assistant wrote (`source.grantId` set, same person); drafts a person pasted or edited are shared in the app. `get_feedback` never returns other travelers' ids or names, only `byYou`.
- **3.3.** `create_trip` (service `core/agentTripService.ts`). The shared checks moved to `services/tripCreationChecks.ts` (`assertMayCreateTrip`: feature, past date, active-trip limit) and the app's `POST /api/trips` uses them (the wizard path was left as it was). **Deviations:** there is no single transaction across the trip, the usage record, the grant update and the receipt. Instead the trip id is derived from the grant and operation key (`createTrip` takes `{ tripId, requireActiveMember }`; a retry finds the trip, re-adds it to the grant and does not spend usage again), `createTrip` refuses to reactivate a removed member, and creations by one person are serialized in-process. Across several server instances two simultaneous creations can still pass the plan's trip limit together. `addTripToGrant` is a transaction on Firestore and a read-retry on Postgres. Destinations are matched by name against the location catalog; unmatched names are returned as `unresolvedDestinations`.
- **3.4.** `mcp/prompts.ts` holds `plan_trip`, `refine_day`, `fit_around_bookings` (need `itinerary:draft`) and `incorporate_group_feedback` (also `feedback:read`). They take only ids and what the person typed.
- **3.5.** Sharing a draft writes a new trip-feed type, `ITINERARY_DRAFT_SHARED`, in the share transaction (migration `20261212_trip_activity_draft_types.sql` widens the Postgres check). An apply already wrote an `ITINERARY_ITEM_UPDATED` entry; both now carry `connection` (the client's registered name) when the draft came from an assistant and is group-visible. A private draft still produces nothing visible to the group.
- **Errors.** Tool errors are `{ error: { code, message, guidance? } }` with `isError: true`: `INSUFFICIENT_SCOPE`, `TRIP_NOT_FOUND`, `DRAFT_NOT_FOUND`, `DRAFT_NOT_YOURS`, `REVISION_CONFLICT`, `IDEMPOTENCY_CONFLICT`, `INVALID_PATCH`, `INVALID_ITINERARY`, `RATE_LIMITED`, `GROUP_NOT_FOUND`, `PAST_TRIP_DATE`, `TIER_LIMIT_REACHED`, `FEATURE_DISABLED`.
- **New audit actions** `AGENT_TRIP_CREATED`, `AGENT_DRAFT_WRITTEN`; new env `MCP_CALLS_PER_MINUTE_LIMIT` (optional).
- **Still open:** real-Postgres run of the new suites; a browser check of the consent screen with the new scopes; the per-trip owner view of connections (Phase 4).

---

## Phase 4 — Sharing and delegated apply (spec §2 direct-apply, §7.1 `share_itinerary`/`apply_draft`, §12.1)

| Task | Files | Detail |
|---|---|---|
| 4.1 | migration + both adapters + indexes and rules | `agent_share_requests` and `agent_direct_apply_approvals` (unique trip and grant), plus a per-trip `allowAgentDirectApply` setting on the trip or group record. |
| 4.2 | `server/src/agents/core/agentShareService.ts` (new) | Any member with `share:manage` can stage a bounded, expiring, deduplicated request (follow-code link or member/follower invites). Approval in the app is **current group owner only** and binds exact recipients, revision and expiry. At execution it rechecks ownership and the `trip_sharing` entitlement, then calls the existing owner-only `getTripFollowCode` or `createTripShareInvite` exactly once and stores the execution receipt. |
| 4.3 | `share_itinerary` MCP tool + `/api/agents/share-requests` REST + review screen in `app/` | Returns an authenticated review URL. Elicitation is optional and never replaces in-app approval. |
| 4.4 | Owner settings UI (trip settings) + `/api/agents/direct-apply` REST | The owner-only per-trip switch, per-connection approve and revoke for that trip, and a list of approved connections. Approval stores `approvedBy = group.ownerId`. Ownership transfer invalidates earlier approvals because they are checked against the current owner. Membership removal revokes. |
| 4.5 | `apply_draft` MCP tool → `applyDraft` (1.16) | At commit time it requires the `agent_direct_apply` flag, `itinerary:apply`, the trip switch, an approval for **this** grant and trip with `approvedBy === current owner`, the grant's own draft, and the user's current write rights. A live removal returns `HUMAN_REVIEW_REQUIRED` with no mutation. Missing delegation returns `{ requiresHumanApproval: true, reviewUrl }`. The `itinerary_draft_applied` notification names the connection and the person. |
| 4.6 | `server/__tests__/agents/directApply.test.ts`, `shareRequests.test.ts` | Spec §10 "Confirmed policy coverage" plus: revocation blocks the very next apply, ownership transfer blocks it, approving grant A does not approve grant B or a future trip, a traveler can stage but not approve a share request, and nothing is published or sent before approval. |

**Exit criteria:** no link is published or invite sent without in-app owner approval. Delegated apply cannot bypass live conflicts, grant ownership, protected items or the removal rule.

### Phase 4 as built (2026-12-13)

Built and tested on pg-mem and the Firestore emulator (`directApply`, `shareRequests`, `firestoreIndexes`) plus app tests (`agentAccess`, `appRoutes`, `oauthConsent`). Not done: a real-Postgres run, a browser check of the two new screens, the security review, and the three-client run.

- `itinerary:apply` and `share:manage` are now active scopes (all seven).
- **Deviations.** The per-trip setting is its own record (`agent_trip_settings`), not a field on the trip or group. The delegation recheck runs immediately before `applyDraft`, not inside its transaction, so a revocation racing the very call can lose by milliseconds. Approvals for an all-trips grant are not revoked on a traveler's removal; live membership is checked on every call instead. A share request's approval claims it with a compare-and-swap (`pending → executing → executed`) and a retry returns the stored receipt.
- Review screens: `/app/trips/<id>/share-requests/<id>` and `/app/trips/<id>/assistants` (`app/tabs/agentAccess.tsx`); Account → Preferences → Connected apps links to the second for apps holding `itinerary:apply` (web).
- New audit actions `AGENT_DRAFT_APPLIED`, `AGENT_DIRECT_APPLY_CHANGED`, `AGENT_SHARE_REQUESTED`, `AGENT_SHARE_DECIDED`; retention prunes share requests after 30 days.

---

## Phase 5 — A2A server (spec §8.1; flag `agent_a2a_server`; ⛔ Phase 0 gates 0.1, 0.2)

| Task | Files | Detail |
|---|---|---|
| 5.1 | `server/src/agents/a2a/agentCard.ts`, `/.well-known/agent-card.json` | Generated from the pinned version. It declares the same OAuth `securitySchemes` and only the capabilities actually implemented: no push, and streaming only if tested. Skill descriptions link to a fetchable HTTPS JSON Schema (served from 1.4). No user data. |
| 5.2 | migration + both adapters + indexes and rules | `a2a_tasks`: user, grant, trip, contextId, state, idempotency receipt, artifacts, timestamps and expiry (from 0.6). |
| 5.3 | `server/src/agents/a2a/server.ts`, `POST /a2a` | A JSON-RPC handler with the pinned method names, behind `authenticateAgent`. Every get, list, cancel, resume or stream call reauthorizes the owning grant and current membership, so knowing a task ID grants nothing. A context is bound to one trip and one grant. Persist before acknowledging; duplicate messages are safe to repeat. Work stays within the request: no in-process job map. |
| 5.4 | `server/src/agents/a2a/skills/*.ts` | `trip-context` (2.14), `itinerary-intake` (3.1 logic, finishing with a review Artifact, or `input-required` for conflicts the sender can resolve), `itinerary-feedback` (1.22) and `share-itinerary` (4.2). All of them call `agents/core` with the same scope checks as MCP. Stored artifacts are redacted at read time against the grant's **current** scopes. |
| 5.5 | `server/__tests__/agents/a2aServer.test.ts` | Pinned-version conformance checks (A2A Inspector or SDK client), a sample agent submitting a draft, another grant unable to read or cancel the task, a scope reduction hiding stored artifact cost fields, and cancellation not undoing a committed application. |
| 5.6 | `docs/agents.md`, `docs/architecture.md`, `docs/horizontal-scaling-requirements.md` | A2A section and the new components registered. |

**Exit criteria:** conformance passes, a sample agent submits a draft through the public URL, and cross-grant task access is denied.

### Phase 5 as built (2026-12-14)

Built and tested on pg-mem and the Firestore emulator (`a2aServer`, 14 tests, including the pinned `@a2a-js/sdk` 1.3.0 client driving card discovery, `SendMessage` and `GetTask`). Not done: the A2A Inspector run, a run through Firebase Hosting, a real-Postgres run, the security review and a test of the `input-required` follow-up path (producing a deterministic live conflict through the wire needs a fixture I did not build).

- **5.1.** `a2a/agentCard.ts` builds the card in wire (proto-JSON) form and converts it with the SDK's `AgentCard.fromJSON` for the request handler. It declares the same OAuth server, no streaming, no push, no extended card, and four skills with their scopes. The itinerary JSON Schema is public at `<a2a>/schemas/itinerary-v1.json`. Hosting rewrites added for `/a2a/**` and `/.well-known/agent-card.json`.
- **5.2.** Migration `20261214_a2a_tasks.sql`; both stores; Firestore index `grantId, updatedAt desc` (guarded) and deny rules; trip deletion cascades; retention prunes after 30 days; account erasure deletes a person's tasks. Duplicate-message receipt: the client's `messageId` is stored on the task and the skill's own idempotency does the work.
- **5.3.** `a2a/server.ts` is the SDK's `DefaultRequestHandler` (a subclass that filters costs at read) with our `TaskStore` and executor, behind `authenticateAgentFor(A2A_RESOURCE)`. **Deviation: one authorization server, two resources.** The provider now accepts `resource=<a2a>` as well as `<mcp>`; consent binds the grant to the resource the client asked for; `authenticateAgentFor` requires the token audience and the grant resource to match the endpoint. So an MCP token fails at `/a2a` and the reverse. The 401 challenge names the A2A protected-resource metadata.
- **5.4.** The four skills call `core/agentOperations.ts`, which now also backs `get_trip_context`, `propose_itinerary`, `get_feedback` and `share_itinerary` (extracted from the MCP tool bodies; the existing MCP suites pass unchanged), so the checks cannot drift. **Deviations:** the skill is chosen by a `skill` field in the message's data part (A2A has no skill selector); a request refused before any state exists (unknown skill, bad input, missing scope, trip outside the grant or no longer accessible, context used elsewhere) returns a plain reply message and keeps no task, so ids cannot be probed and no row ever points at an inaccessible trip; a task is one request, so there is no `working` state on the wire and `keepBusAliveStates` is empty (no in-process bus). Drafts written through A2A carry `source.kind = 'a2a'` and show the connection name like MCP drafts.
- **5.5.** `a2aServer.test.ts`: card and schema; flag off is 404; challenge and resource binding both ways; version header and streaming refusal; `trip-context` with and without `costs:read`; intake creates one private draft per message; feedback; share is pending until the owner acts; refusals keep no task; another grant, a removed traveler and a stolen `contextId` get nothing; a task cannot change trip or grant; cancelling a finished task fails; costs disappear from stored tasks when the scope is dropped; MCP and A2A return the same draft shape.
- **5.6.** `docs/agents.md` (A2A section, tests, security-review row), `docs/architecture.md`, `docs/horizontal-scaling-requirements.md` (row 25), `docs/configuration.md`, `docs/operations/feature-activation.md` and `rollout-testing.md`, the `agent_a2a_server` flag text, and privacy notice 3.2 (A2A tasks kept 30 days, erased with the account).
- **New dependency:** `@a2a-js/sdk` 1.3.0 (exact). It needs the Node 22 runtime already pinned.
- **Known gaps.** A person who connects the same assistant through both MCP and A2A has two grants, shown as two entries in Connected apps. The Agent Card is not signed.

---

## Phase 6 — Outside A2A planners: **Deferred** (spec §8.2, §12 decision 5)

Do not build the planner registry, consent sheet, `a2aPlannerRunner.ts`, push callbacks, polling or `A2A_PLANNER_CREDENTIAL_KEY` in any earlier phase. `agent_a2a_planners` exists only as a fail-closed flag from task 2.1.

## Phase 7 — Optional (product decision)

MCP Apps previews (spec §7.5), the built-in generator as an A2A `generate-itinerary` skill (gated by `assertAndIncrementGenerationCount`), user-supplied planner URLs, and connector directory listings.

---

## Cross-cutting rules for every phase

1. **Protocol code is thin.** `server/src/agents/mcp/` and `server/src/agents/a2a/` only parse, authenticate, check scopes and map errors. All behavior lives in `server/src/agents/core/` and is tested without a protocol.
2. **Never trust client IDs.** Trip, draft, task, `wbTarget` and lineage IDs supplied by a model are lookups, never authorization. Recheck membership and role on every call.
3. **No side effects inside retryable transactions.** Notifications, blog sync, realtime events and network calls go through the outbox (1.20).
4. **Repeat safety.** Every write tool and endpoint takes an operation key bound to a request hash. A matching retry returns the stored receipt; a mismatched one returns a conflict.
5. **Estimates are not expenses.** No draft path may call `upsertExpenseForSource` or change actual `cost`, payer, split or ledger data.
6. **Redaction means "not disclosed".** A missing `costs:read` hides money everywhere (tools, resources, diffs, feedback, artifacts), and round-trips never turn hidden values into zero.
7. **Private drafts stay private** across lists, counts, `hasDraft`, search, feeds, realtime events and notifications. Filter before you count.
8. **Flags off means today's behavior.** Turning `itinerary_drafts` off does not delete drafts or applied items. Disabling a protocol still leaves grant revocation working.
9. **Docs change in the same PR** (spec §11): flags, configuration, architecture, scaling, `docs/agents.md`, privacy policy.

## Critical test suites (release blockers)

| Suite | Why it blocks |
|---|---|
| `draftApply.test.ts` on Firestore **and** real Postgres | Atomicity, idempotency and no-expense guarantees for every live write |
| `draftForks.test.ts` concurrent inherited-addition race | The only protection against duplicate live items across branches |
| `draftOutbox.test.ts` crash replay | Notifications and blog sync survive process death without duplicates |
| `mcpAuth.test.ts` adversarial cases | The OAuth server is security-critical (spec §13) |
| `tripContextDto.test.ts` secret fixture | Third-party models must never receive passports, DOBs, confirmation codes or private traits |
| `directApply.test.ts` approval binding | Prevents a model from changing the trip for everyone without the owner's per-grant consent |
| `richText` scheme allowlist | Model-written Markdown must not open `javascript:` or custom-scheme links |
