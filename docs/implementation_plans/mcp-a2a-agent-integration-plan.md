# MCP and A2A Agent Integration Plan

**Status:** Proposal, nothing built. Written and reviewed 2026-12-09; product decisions recorded in §12, §12.1, §12.2 and §12.3. Read-only handling of unsupported generator suggestions and forked drafts are confirmed; reconciliation behavior is defined in §5.2. Phase 6 deferred. Protocol versions and SDK compatibility remain Phase 0 gates.
**Audience:** engineers who will build this, and reviewers checking Phase 0 gates and confirmed product policies in §12.

## 1. Goal

Let people use the AI model they already prefer (Claude, ChatGPT, Gemini or their own agent) to **generate and refine** a trip itinerary, while WanderBunnies stays the place where the group **reviews, edits, books, tracks and shares** it.

Two open standards make this possible:

| Standard | What it does for us | Direction |
|---|---|---|
| **Model Context Protocol (MCP)** | A person chatting with Claude, ChatGPT or another MCP client connects WanderBunnies as a tool. The model reads the trip and writes itinerary drafts back. | Their model → WanderBunnies |
| **Agent-to-Agent (A2A)** | (a) Other agents can send work to a WanderBunnies agent (Phase 5). (b) WanderBunnies can send "plan this trip" to an outside planning agent and keep refining with it from inside the app (Phase 6, **deferred**, §12). | Both directions |

The division of labour:

- **Models:** produce the itinerary, answer "make day 3 more relaxed", and respond to the group's feedback.
- **WanderBunnies:** is the record of truth for trips. It holds the details (bookings, costs, travelers, status), the human review step, group feedback, and sharing.

### Non-goals

- Replacing the built-in generator (`itineraryAsyncService`). It stays, and becomes one planner among several (§8.3).
- Letting a model book, pay, publish a link or send an invite without a human confirming. Every removal of a live item requires in-app human review, including the model's own unchanged `Proposed` or `Needs Booking` items.
- A model ever changing items that are `Booked` or `Completed`.

## 2. Core design decision: models write drafts, people apply them

Every model-authored itinerary change, whether over MCP or A2A, first lands in an **itinerary draft**. Applying it is a separate operation: human-reviewed by default, or explicitly delegated under the direct-apply policy below. A draft is a set of immutable revisions in one canonical JSON format (§4). WanderBunnies shows the group a diff ("4 added, 2 moved, 1 removed"). A person applies all of it or picks parts. New activities are created as `Needs Booking` when `needsBooking: true` and `Proposed` otherwise; updates preserve status (allowing transitions only between `Proposed` and `Needs Booking` on editable items), and itinerary detail rows have no status field (§4).

This one rule:

- keeps the itinerary status lifecycle and the Booked-item protections intact;
- limits unauthorized live writes; when direct apply is enabled, a hijacked model can also make permitted live changes, so scopes, item protections and conflict checks remain essential;
- gives the iteration loop a shared object. The model and the people both edit the draft, and each side sees what the other changed since revision *N*;
- lets us build and test the draft/review/apply core (§5) before any protocol work, and use it with the built-in generator and the existing document import too.

**Decided 2026-12-09:** a per-trip setting, **"Let connected models apply changes directly"**, lets a model apply its own drafts without a person. It is **off by default** and only the group owner can change it in the app. The calling grant must separately have `itinerary:apply` and the current group owner's explicit approval for that connection on that trip (`approvedBy` must match the current group owner, so ownership transfer invalidates prior approvals until re-approved); none of these conditions grants the others. An all-trips read/draft grant never implies direct-apply approval for future trips. New activities remain `Proposed` or `Needs Booking` (never `Booked`), protected items remain unchanged, each application has a receipt supporting conditional undo (§5.1), and the group gets a notification attributed to the connection and connecting person. Agents cannot change this setting, approve connections, grant themselves scopes, apply drafts belonging to another grant, or remove live items. Owners can revoke a connection's approval in the app; the next call must observe that revocation (§12.1).

## 3. Architecture

```
            Claude / ChatGPT / IDE                 Outside agents        Outside planning agents
              (MCP clients)                        (A2A clients)          (A2A servers)
                   │                                    │                        ▲
        Streamable HTTP + OAuth            JSON-RPC/HTTP + OAuth          WanderBunnies calls out
                   │                                    │                        │
   ┌───────────────▼──────────┐   ┌─────────────────────▼──────┐   ┌─────────────┴──────────────┐
   │ server/src/agents/mcp/   │   │ server/src/agents/a2a/     │   │ server/src/agents/a2a/     │
   │  tools, resources,       │   │  server: Agent Card,       │   │  client: planner registry, │
   │  prompts                 │   │  skills, task store        │   │  task runner, SSRF guard   │
   └───────────────┬──────────┘   └─────────────────────┬──────┘   └─────────────┬──────────────┘
                   └───────────────┬────────────────────┴────────────────────────┘
                                   ▼
               server/src/agents/core/   (protocol-neutral, unit-tested)
                tripContextService   – minimised, labelled trip context
                itineraryDraftService – drafts, revisions, diff, apply
                agentFeedbackService – reactions, comments, human edits since rev N
                agentShareService    – share links/invites (confirmation-gated)
                                   │
          existing services: planningBundleService, itineraryDocumentImportService
          (dedupe/matching), activity/itinerary detail insert paths, entitlementService,
          activityFeed, notificationService, audit_log
                                   │
                        db.ts → db.firebase.ts / db.postgres.ts
```

The right-hand column (WanderBunnies calling outside planners) is Phase 6, which is deferred. Both protocols are thin adapters over `agents/core`. The REST API used by the app (`/api/trips/:id/itinerary-drafts/...`) calls the same core. Nothing protocol-specific reaches the database layer.

**Endpoints** (mounted in `app.ts`):

| Path | Purpose |
|---|---|
| `POST /mcp` | MCP Streamable HTTP endpoint with no process-local session dependency; other HTTP methods follow the pinned transport profile, including explicit unsupported-method responses |
| `/.well-known/oauth-protected-resource/mcp` | Resource-specific metadata for the canonical `/mcp` resource, advertised in its `WWW-Authenticate` challenge; publish an unambiguous root alias if required by tested clients |
| `/.well-known/oauth-authorization-server`, `/oauth/authorize`, `/oauth/token`, `/oauth/register`, `/oauth/revoke` | OAuth 2.1 authorization server (§6) |
| `/.well-known/agent-card.json` | A2A Agent Card |
| `POST /a2a` | A2A JSON-RPC endpoint; exact method names and wire types come from the Phase 0 pinned version, not assumed legacy names |
| `/api/trips/:id/itinerary-drafts/*` | App REST for drafts: list, get revision, diff, apply, discard |
| `/api/agents/*` | App REST for connected apps (list/revoke grants) and outside planners |

**Deployment prerequisites** (each is a known collision with today's code):

- **Hosting rewrites.** `firebase.json` forwards only `/api/**` and `/socket.io/**` to the server and serves the SPA for everything else. Add explicit rewrites for `/mcp`, `/a2a`, the required `/.well-known/*` documents and the OAuth backend endpoints before that fallback. Keep `/oauth/consent` routed to the frontend.
- **Global middleware order.** In `server/src/app.ts`, the global `cors(corsOptions)` (403 for unknown origins) and the global `express.json()` (100 KiB default, below the 256 KiB draft ceiling in §4) run before routes are mounted. Mount `/mcp`, `/a2a`, `/.well-known/*` and `/oauth/*` ahead of them, with protocol-specific CORS/Origin checks and body limits. Mount draft REST with its own parser (as `/api/admin/trip-templates` does). Distinguish the 256 KiB itinerary payload limit from the HTTP envelope limit: use an initial 320 KiB request cap for draft-bearing REST/MCP/A2A messages, validate payload bytes separately, and reject oversized messages before parsing deeply. Preserve request logging/context and relevant security middleware when moving handlers.
- **Frontend routing.** In `app/App.tsx`, `parsePublicBlogPath` treats any two-segment path (`/{a}/{b}`) as a public blog page before auth mounts, so it would capture `/oauth/consent`. Reserve top-level routes (`oauth`, `app`, `trips`, …), add explicit web routes for `/oauth/consent` and `reviewUrl` deep links, and preserve `returnTo` through email, Google and Apple sign-in.
- **Content Security Policy.** `firebase.json` sets `form-action 'self'` globally, which blocks an HTML form POST that redirects to an external OAuth `redirect_uri`. Submit consent with an authenticated `fetch()` that returns `{ redirectTo }`, and navigate client-side.
- **Native apps.** No universal links / Android app links are configured (`expo.config.shared.cjs` has a custom `scheme` only), so a `reviewUrl` tapped on a phone opens the web app. v1 accepts this; adding associated domains is a separate, optional native-build change.
- **Canonical origin and caching.** Build issuer and resource URLs from configured canonical origins, never the request `Host` header. Send `Cache-Control: no-store` on `/oauth/*`, `/mcp`, `/a2a` and other authenticated responses.
- **Verify through the public URL.** Test JSON discovery, form-encoded token requests, auth challenges, protocol headers and streaming through Firebase Hosting, not only localhost.

## 4. The exchange format: `wb-itinerary/v1`

One JSON schema is shared by MCP tool inputs, A2A `DataPart`s, draft storage and the review UI. It is defined once with Zod in `server/src/agents/core/itinerarySchema.ts`, published as JSON Schema at `wanderbunnies://schema/itinerary-v1` (MCP resource) and in the Agent Card skill description, and documented next to [itinerary-import-export-schema.md](../itinerary-import-export-schema.md). It follows the conventions in that file's §2: ISO dates, 24-hour `HH:mm`, trip-level currency, the consolidated activity and transfer type lists, and people as display names, never IDs.

```jsonc
{
  "schema": "wb-itinerary/v1",
  "tripId": "…",                       // checked against the URL/grant, never trusted alone
  "basedOnRevision": 7,                // draft revision; null only for creation
  "basePlanningRevision": "…",         // server-issued live-trip version from get_trip_context
  "summary": "Slower mornings, moved the Louvre to Tuesday",
  "tripGuideMarkdown": "…",            // optional narrative → Itinerary.planMarkdown
  "days": [
    {
      "dayNumber": 1,                   // 1-based; required for undated/month-only trips
      "date": "2027-04-12",             // ISO YYYY-MM-DD; required for dated trips, null/omitted when undated
      "theme": "Le Marais and the islands",
      "items": [
        {
          "ref": "itm_louvre",          // model-chosen stable key, used for diffs across revisions
          "wbTarget": null,             // { type: "activity" | "itinerary_detail", id: "…" }; server validates ownership
          "kind": "activity",           // activity | place | note | checklist
          "title": "Louvre Museum",
          "activityType": "Ticketed Attraction",
          "time": "09:30", "durationMinutes": 180,
          "location": { "name": "Musée du Louvre", "address": "…", "lat": 48.8606, "lng": 2.3376 },
          "estimatedCost": 22, "estimatedCostCurrency": "EUR", "needsBooking": true,   // estimate only, never a ledger expense (§12.2)
          "notes": "Book the timed entry; Wednesdays open late."
        }
      ]
    }
  ],
  "unscheduled": [ /* same item shape, no date */ ],
  "assumptions": ["Travelers prefer public transit"],
  "openQuestions": [{ "id": "q_versailles_start", "text": "Is anyone OK with a 6am start for Versailles?" }]
}
```

Rules:

- **Limits (initial engineering defaults):** at most 60 unique days, 40 items a day, 100 unscheduled items, 1,000 items total, 256 KiB of UTF-8 JSON per revision, and bounded arrays/patches (100 patch operations). Text fields are at most 2 KiB except `tripGuideMarkdown` (32 KiB). Reject unknown fields, duplicate `ref`s, duplicate day keys, invalid calendar dates/times, non-finite or negative costs, and out-of-range coordinates. For dated trips (`startDate`/`endDate`), `date` is required and validated in trip-local dates (`assertDay`; if `dayNumber` is also supplied it must match the offset from `startDate`). For undated/month-only trips (`startMonth`/`startYear`/`durationDays` without concrete dates), accept 1-based `dayNumber` (`1..durationDays`, max 60) with `date` omitted or `null`. Do not shift dates through the server timezone. Bound context/feedback responses too; lists use stable pagination.
- **Cost estimates (decided 2026-12-09, §12.2):** `estimatedCost` is a non-negative estimate with an optional ISO 4217 `estimatedCostCurrency` (default: the trip currency). Store it in new estimate fields on `Activity` and `ItineraryDetail` (shared types, both adapters and SQL migrations). A newly created activity starts with real `cost: 0`; updates preserve any existing human-entered actual cost, currency, payer/split data and linked expenses. Applying an estimate must **not** call `upsertExpenseForSource` or remove an existing expense. The UI shows the estimate as "est. €22". Actual expense entry remains a human action. `ItineraryDetail.cost` creates no expense today, but model estimates still use the new estimate fields. Budget totals show estimates separately from actual spend; once actual cost is entered, do not count both for the same item. A currency change must not silently reinterpret stored estimates.
- **What the format leaves out on purpose:** flights, lodging and car rentals are *read-only context* in v1. A model may mention them in notes but cannot create or change them. Booking records come from people or from ingestion.
- **Text is data:** render ordinary strings as text. Render `tripGuideMarkdown` only through `app/utils/richText.tsx` (`renderRichTextBlocks`), **after** hardening it in Phase 1 to enforce an `https:`/`http:` URL scheme allowlist (it currently forwards Markdown link targets directly to `Linking.openURL` without scheme filtering), with raw HTML disabled; never execute supplied HTML or fetch model-supplied URLs server-side.
- **Identity and persistence:** `ref` is unique within a draft and stable across revisions. `wbTarget` is a typed, trip-scoped reference, never permission to mutate an arbitrary ID. Keep a server-owned mapping from refs to live records after apply. Existing `ItineraryDetail` rows have no `status`; place/note/checklist items use those rows, while scheduled and unscheduled activities use `Activity` (`needsBooking: true` creates new activities with status `Needs Booking`, otherwise `Proposed`). Because a trip may have zero or multiple `Itinerary` records (`planningBundleInventory` picks the latest), `applyDraft` must resolve or create the canonical `Itinerary` record inside the apply transaction when persisting `place`/`note`/`checklist` items or `tripGuideMarkdown`, and `get_itinerary`/`diffAgainstLive` must define how legacy `ItineraryDetail(kind: 'activity')` rows are projected alongside `Activity` rows without creating duplicates. Define and test the exact mapping—including day theme, duration, note body, checklist entries, undated `dayNumber` activity persistence (aligned with `ItineraryDetail.day` and existing placeholder-date conventions in `tripRoutes.ts`), and narrative—before freezing the schema. Any linked detail representing a protected activity inherits its protection. Include explicit checklist entries in the kind-specific Zod union. Do not create both a detail and an activity for the same ref unless their link and deduplication rule are defined.
- **`openQuestions`** show up in the review UI as prompts for the group. Their answers go back to the model as feedback (§7).

## 5. Phase 1 builds the draft core with no protocol

### Data model (Firestore and Postgres/pg-mem, same shape)

| Collection / table | Key fields | Notes |
|---|---|---|
| `itinerary_drafts` | `id, tripId, groupId, title, forkedFrom {draftId, revision}?, forkPointId?, visibility (private/group), sharedAt?, sharedBy?, status (open/partially_applied/applied/discarded/superseded), source {kind: mcp/a2a/builtin/import, grantId?, clientId?, agentName}, latestRevision, createdBy, createdAt, updatedAt` | Scope agent sources by grant, not just client name; parallel drafts are allowed. New drafts start `private` to `createdBy` (§12.2) |
| `itinerary_draft_revisions` | `draftId, revision, payload (wb-itinerary/v1), basePlanningRevision, baseSnapshot, summary, author {kind: agent/human, userId?, grantId?, clientId?}, createdAt` | Immutable; retain the newest 50 plus any revisions/bases required by applications or unresolved feedback |
| `itinerary_draft_applications` | `id, draftId, revision, grantId?, appliedBy, appliedAt, operationKey, requestHash, operations[], beforeImages[], afterHashes[], refMappings[], skippedRefs[], undoneAt?` | Atomic application receipt, repeat-safe retry and conditional undo |
| `itinerary_draft_feedback` | `id, tripId, draftId, revision, itemRef?, questionId?, kind (reaction/comment/answer), authorUserId, value, createdAt, sequence` | New draft-scoped feedback, separate from ratings of Completed items; immutable events support a cursor |
| `agent_share_requests` (Phase 4) | `id, tripId, grantId, requestedBy, revision, audience/recipients, mode, status, expiresAt, approvedBy?, executionReceipt?` | Any trip member with `share:manage` may stage a pending request; no publication/send until in-app approval by the current group owner; deduplicate retries and recheck ownership and `trip_sharing` rights at execution |
| `agent_direct_apply_approvals` (Phase 4) | `tripId, grantId, approvedBy, approvedAt, revokedAt?` | Unique trip/grant pair; owner-managed in app, checked against the trip switch, scope, and current group owner (`approvedBy === group.ownerId`) at apply commit; a new grant or ownership transfer requires new approval |

Firestore composite indexes, added to `firestore.indexes.json`, start with `itinerary_drafts (tripId, status, updatedAt desc)` and `itinerary_draft_revisions (draftId, revision desc)`. The applications, feedback (`draftId, sequence`), share-request and approval collections need their own indexes, derived from the actual list, cursor and cleanup queries once those are written; `__tests__/firestoreIndexes.test.ts` must cover each one.

Persist immutable fork-point snapshots and trip-scoped lineage-to-live mappings through both adapters. Lineage IDs are server-created, never accepted as authority from a model. Enforce one live mapping per logical lineage transactionally so two branches applying the same inherited addition concurrently cannot create duplicates. Fork-point evidence remains available for the dependent fork's retention period even if the source revision is pruned; it is internal merge evidence, not permission to read private source history.

Payload limits do not bound a whole stored document: a revision also contains a base snapshot, and receipts include before-images and inverse operations. Bound serialized document sizes and transaction bytes before writing. Store large base/operation records in bounded child documents if necessary, referenced by immutable manifest IDs; creation and the visible revision/application manifest must commit together. Never assume a 256 KiB input guarantees that derived Firestore documents fit.

### Service: `itineraryDraftService.ts`

- `createDraft`, `addRevision` (checks `basedOnRevision`, enforces size limits, validates `date` with `assertDay` for dated trips or 1-based `dayNumber` within `durationDays` with optional `date` for undated/month-only trips).
- `diffAgainstLive(draft, rev)` performs a three-way comparison: stored live base, proposed revision and current live state. Match validated `wbTarget` first, then server-owned ref mappings. `findExistingTripItemMatches` can suggest possible duplicates but must never authorize a fuzzy-matched overwrite; it currently handles import candidates and activities/bookings, not generic detail rows. Ambiguous matches require review. Operations are add, field update, move, explicit removal and conflict. Never infer deletion from omission in a full payload. `Booked`, `Completed` and `Cancelled` activities are protected; planning fields on `Proposed` (legacy `Needed` normalizes to `Proposed` in `itineraryStatus.ts`) and `Needs Booking` activities may change. Preserve booking references, payment allocations, ratings and unrelated human fields.
- `applyDraft(draftId, rev, selection, operationKey, expectedPlanningRevision)` rechecks permission, grant, direct-apply policy, current status and item versions at commit. Extract shared domain validation from route handlers rather than invoking HTTP routes. Implement an adapter-owned atomic apply operation through `db.ts` in both adapters. Postgres can use `withPlanningTransaction`; Firebase helpers do **not** automatically join a surrounding Firestore transaction. Add transaction-aware primitives that read before writing and commit live rows, canonical `Itinerary` resolution/creation, mirrors, ref mappings, receipt, audit/outbox and planning revision together. `planningBundleService` supplies a read fence, not a general cross-adapter write transaction. No provider calls, blog syncs or notification sends inside retryable transactions; after commit, trigger `triggerBlogSyncForTrip` once per batch (matching `itineraryAsyncService.ts`) and emit realtime refresh invalidation so open clients update.
- `recordHumanEdit`: when a person edits a draft in the review UI, a new revision with `author.kind = human` is created, so the model can see the edit.

### 5.1 Application, recovery and feedback contracts

- **Concurrency:** creation uses `basedOnRevision: null`; revision writes compare-and-swap `latestRevision`. Keep the opaque live planning version separately; draft revision 7 says nothing about changes to live bookings. Stale live state requires a new preview/rebase before apply. Human selection identifies exact operation IDs and a revision, never mutable array positions. Previews bind the draft revision, live version, operation set and actor/grant; clients cannot forge an operation by supplying an arbitrary ID. Rebase and restore create new revisions; they never rewrite history.
- **Retry and partial apply:** scope idempotency keys to actor/grant, trip and operation, and bind them to a canonical request hash. A committed retry returns its receipt; reuse with another payload conflicts. Store which operations have been applied so repeating or completing a partial selection cannot duplicate records. Unselected operations remain reviewable; status becomes `applied` only when no pending operations remain. Later refinements start from a fresh live base and preserve ref mappings.
- **Partial-apply continuation:** the first selection changes the live planning revision itself. Return that new revision and a refreshed preview of remaining operations; do not reuse the original preview token or treat the application's own writes as human conflicts. Keep per-operation base/after-image evidence from the receipt while comparing unrelated concurrent edits normally. Narrative, day theme and checklist changes are explicit selectable operations too. Omission means no change; clearing/removal requires an explicit operation, with the existing human-review rule for live removals. A validated revision with no pending differences is `applied` without creating duplicate application events.
- **Live removals:** agents may propose explicit removals of unchanged `Proposed` or `Needs Booking` items previously created by their draft, but only an authorized person can apply those removals in the app. Reject any agent apply selection containing a live removal with a stable `HUMAN_REVIEW_REQUIRED` code and review URL, before any mutation. The agent may submit a new selection containing only eligible additions/updates; removals stay pending. Removing an unapplied draft item remains allowed.
- **Atomicity limits:** a 1,000-item payload can exceed the safe Firestore write budget once mirrors, receipts and events are included. Phase 0 measures write amplification; choose and document a conservative maximum apply selection by actual write count and bytes. Reject oversized selections before mutation and offer explicit smaller selections; never silently split an allegedly atomic apply. Prove rollback and contention behavior against Firestore and real Postgres; pg-mem is insufficient for lock/isolation guarantees.
- **Undo:** an application receipt records the inverse operations and post-apply hashes. Undo is an in-app, permission-checked transaction that proceeds only if affected records and linked shared state are unchanged and no item has become protected. Otherwise show a conflict; never overwrite later human changes. Restoring a draft revision is different from undoing live changes. Receipts/bases needed for undo cannot be removed by the 50-revision cleanup rule.
- **Feedback:** reuse reaction presentation and value types from `itineraryReactionService`, not its live-detail storage. Draft refs do not yet have detail IDs, and draft comments/answers need new persistence and REST endpoints. Give open questions stable IDs. Return a cursor alongside revision numbers: comments can arrive without creating a revision. Bind item feedback to the reviewed revision and mark it outdated when the item changes. Add corresponding Firestore query indexes and adapter-parity tests.
- **Retention:** bound open drafts, stored bytes and revision creation per user/trip, not only requests per minute. Define draft/task/receipt retention and expiry cleanup in Phase 0; deleting a trip/account must handle dependent records, token families and minimized audit retention under the existing privacy workflow. A revision-count cap alone is not a retention policy.
- **Durable side effects:** commit a domain-event outbox entry with each share/revision/application receipt. A leased, repeat-safe dispatcher performs notifications, blog sync and realtime invalidation after commit, with stable event/recipient dedupe keys. Calling these services once in the HTTP handler after commit is insufficient: the process may die between commit and dispatch. Resolve recipients against current membership and visibility at delivery; do not send a queued private/group event to a removed member. Describe delivery as retryable with deduplication, not exactly-once email/push delivery.

### 5.2 Fork reconciliation (confirmed 2026-12-09)

Another connection must fork a shared draft into its own private draft before revising it. Reconcile through the live trip and the existing review/apply service; v1 does not need an automatic draft-to-draft merge engine. The original source grant can continue revising its own draft around human feedback; sharing never grants another agent write access to it.

- **Fork creation:** snapshot an authorized shared revision into a new private draft with `forkedFrom { draftId, revision }`. Retain immutable fork-point content, the original live base and server-owned item lineage/mappings. Use a new author/source grant; do not copy direct-apply approval, private revision history, comments or permission to modify the original draft. Recheck source visibility and trip membership on creation.
- **Apply either branch first:** review selected operations from one draft against current live state. When opening the other draft, refresh its preview against that resulting live state. Non-overlapping changes remain selectable; already-applied identical changes are no-ops. Competing changes to the same field, removal-versus-edit and conflicting moves require explicit human resolution. Never choose a winner by timestamp or overwrite a competing change silently. Protected-item rules still apply.
- **Identity across branches:** inherited refs carry a server-owned lineage key for the original logical item. When an inherited addition is applied from either branch, record its live mapping under that lineage in the same transaction. The other branch resolves to that record instead of creating a duplicate. Divergent versions of that item become update/conflict candidates. Independently invented similar items have no shared lineage: suggest a possible duplicate for human review rather than silently merging them.
- **Resolution:** the review UI offers keep current, use this draft's value, or edit a combined value on conflicting editable fields. Resolving a conflict creates a new revision/preview against the current live version; apply is still a separate, permission-checked transaction. Unchanged inherited fields do not undo changes already applied from another branch. The source and fork remain independently auditable; applying one never edits the other's history or marks its unapplied differences resolved.
- **Example:** both branches inherit a proposed Louvre visit. One moves it to Tuesday; the other adds a dinner. Apply the move, then the dinner: both survive, and the Louvre is not duplicated. If both branches move that Louvre visit to different days, the reviewer chooses the day before applying the second branch.

Lineage/fork-point persistence and these merge/conflict scenarios are required in Phase 1. Re-estimate Phase 1 and the MCP fork tool in Phase 0 before implementation; current totals do not yet include a validated fork implementation estimate. Forking grants no automatic live writes or permission to revise the source draft.

### App UI (in `app/tabs/overview.tsx`, plus a new `app/components/ItineraryDraftReview.tsx`)

- A banner on the trip overview: "Claude proposed changes to your itinerary (rev 3) · Review". A private draft shows this banner only to its author, with a **Share with group** button; a shared draft shows it to every traveler. Followers never see drafts.
- **Visibility rules (§12.2):** a private draft, its revisions and its review URL are readable only by the author (and admins through the audit tools). Other travelers cannot react, comment or answer questions until it is shared, so `get_feedback` returns nothing for a private draft except the author's own edits. Sharing is one-way (a shared draft cannot be made private again) and is done in the app or with the `share_draft_with_group` tool. The author may apply a private draft to the live trip with their normal rights; the group is then notified of the applied changes. Drafts from the built-in generator follow the same rule.
- **Visibility on every surface:** filter draft lists/counts, `list_trips.hasDraft`, search, resources, revision history, feedback, realtime events, trip feeds and notifications before exposing metadata. Private draft creation/revision produces no group-visible feed entry. A private draft application notifies the group about the live changes using an application/live-trip link, without exposing the private draft, its assumptions, unapplied items or base snapshot. Administrative reads require an explicit audited admin capability; the public agent interface has no admin bypass. Other agent connections must fork shared drafts before revising them (§5.2, §12.3).
- **Review data versus internal evidence:** `baseSnapshot`, before-images, raw adapter rows and stored event bodies are server-only evidence, not fields to serialize in draft/detail endpoints. Build review and protocol DTOs explicitly from authorized planning fields; return only the field changes needed for the review. Permission to read a shared draft does not grant access to another traveler's private profile, payment details or other draft history. List pagination and cursors must preserve this filtering, including inaccessible-record counts and not-found behavior.
- A review screen with a day-by-day diff, per-item checkboxes, inline edits, conflict badges, the model's `assumptions` and `openQuestions`, and Apply selected / Apply all / Discard.
- Group members see the draft and can react or comment through the new draft-scoped feedback paths (§5.1). Existing Completed-item ratings remain separate. Those reactions and comments are the feedback the model reads next (§7).
- Revision history with "restore this revision".

**This phase ships value without any agent support:** the built-in generator can write drafts instead of overwriting, and a "Paste itinerary JSON" import becomes possible. Flag: `itinerary_drafts`.

## 6. Authentication and authorization (shared by MCP and A2A)

MCP's authorization spec expects **OAuth 2.1** with PKCE, protected-resource metadata and audience-bound tokens. A2A Agent Cards declare `securitySchemes`, and we declare the same OAuth server. The current login (a session JWT in `localStorage`) cannot be handed to third-party clients. So:

1. **Authorization server decision gate.** The proposed deployment is inside Express using the MCP SDK auth router and a DB-backed provider, but the router does not by itself implement or certify secure grant/token storage. Phase 0 compares this with an established authorization server that can federate the existing WanderBunnies login; record a supported, maintained choice before Phase 2. Test authorization code + PKCE S256, refresh/revocation, DCR for Gemini and Client ID Metadata Documents (CIMD) for newer clients. Compile and run the selected SDK and auth libraries with the production CommonJS output and the repository's **Zod v4 (`zod@^4.3.6`)** dependency (including JSON Schema generation); do not reject a library solely from an assumed packaging constraint or assume SDK support from a class name.
2. **Consent screen** in the web app at `/oauth/consent` (explicitly excluded from `parsePublicBlogPath` in `app/App.tsx`). The person must be logged in; if unauthenticated or expired, redirect through login (email, Google, or Apple) while preserving `returnTo=/oauth/consent?interaction=...`. It shows the registered client's identity, requested scopes and a trip picker defaulting to selected trips. Access to all current and future trips requires a separate explicit opt-in explaining future memberships; newly joined trips do not enter a selected-trip grant automatically (the one exception is a trip that grant itself creates through `create_trip`). Neither choice grants owner approval for direct apply (§12.1). Store a short-lived, single-use authorization interaction server-side, bound to client, exact validated redirect URI, resource, scopes and PKCE challenge. The app submits approval via authenticated `fetch()` (with session auth + interaction binding/CSRF protection) and navigates to the returned `{ redirectTo }` URL (avoiding `firebase.json`'s `form-action 'self'` CSP on external redirects); OAuth redirects never carry the session JWT. Validate requested/granted scopes and trip access again on approval. Unknown client names/logos are untrusted; DCR is registration, not proof of client identity.
3. **Scopes:**

   | Scope | Allows |
   |---|---|
   | `trips:read` | List authorized trips, read minimised trip context and the itinerary |
   | `trips:create` | Discover active groups eligible for creation and create a group-visible trip shell (§7.1, §12.2) |
   | `itinerary:draft` | Create drafts and revisions |
   | `itinerary:apply` | Apply drafts directly. Necessary but not sufficient: also needs the per-trip setting and the group owner's approval of this grant for this trip (§2, §12.1) |
   | `feedback:read` | Read reactions, comments and human edits on drafts |
   | `share:manage` | Stage pending share requests (follow-code links and member/follower invites) for in-app approval by the group owner (§7.1, §12.1) |
   | `costs:read` | Include expense totals and budget in context |

4. **Tokens:** opaque high-entropy random strings, stored hashed (SHA-256) in `oauth_access_tokens` / `oauth_refresh_tokens`, bound to one canonical absolute `resource` (`https://<host>/mcp` or `https://<host>/a2a`), with a 1-hour access token and a rotating 30-day refresh token. Use short-lived, hashed, single-use authorization codes bound to client, redirect, resource and PKCE. Rotate refresh tokens atomically across instances, detect reuse and revoke the token family. Never expand scopes, resources or trip selection during refresh. **The `/api/*` routes never accept these tokens, and `/mcp` and `/a2a` never accept the session JWT.** `authenticateAgent` runs the same password-setup and age-gate checks, resolves and sets `res.locals.canarySafeMode` (since global `canarySafeMode` in `app.ts` runs before route-level auth), verifies a live user and unrevoked grant on every request, sets the request context user ID, and attaches `{ userId, grantId, clientId, scopes, tripIds, resource }`. Membership and current role are checked for every resource, feedback and task operation too; IDs supplied by clients are never authorization. Revocation disables all access/refresh tokens immediately on subsequent requests, independent of their expiry.
5. **Managing connections:** a "Connected apps and agents" section in `account.tsx` lists the grants with their last use and offers Revoke. Group owners also see, per trip, which connections they have approved for direct apply, and can revoke each one. Grants are revoked when the account is deleted (`privacyRightsService`) and listed (without credentials) in the user data export (`userDataExport.ts`). When the connecting person leaves or is removed from a trip, the grant keeps existing but loses that trip on the next call (membership is rechecked), any direct-apply approval for that grant and trip is revoked, drafts they already shared stay with the trip, and their private drafts on that trip are discarded.
6. **Entitlements and flags:** **Connecting a model is free (decided 2026-12-09).** MCP and A2A access keys are seeded as allowed in every tier. This does not bypass existing `cost_tracking` or other feature entitlements: `costs:read` is necessary but not sufficient. Built-in generation keeps its existing generation entitlement/counter. External drafts do not increment that counter, but still consume storage/CPU; live Places/LLM/geocoding fallbacks must not be hidden behind a free read tool. Flags `itinerary_drafts`, `agent_mcp_server`, `agent_a2a_server`, `agent_a2a_planners`, and a separate `agent_direct_apply` switch default **off**. Add them explicitly to `FAIL_CLOSED_FLAGS` in `entitlementService.ts`; seeding `enabled: false` alone does not make missing rows fail closed. Preserve existing fail-open behavior elsewhere. Server-side checks gate every entry point; disabling a protocol must still leave grant revocation available.
7. **Rate limits:** `httpRateLimitService`, per grant and per user (for example 60 tool calls a minute and 20 draft revisions an hour per trip).
8. **Audit:** extend the `AuditAction` union in `server/src/types.ts` and record writes, grants, policy changes, share approvals and revocations with `grantId`, `clientId`, acting user, trip, operation key and outcome. Trip actions also produce a trip activity entry; account-wide grant events do not leak the user's other trips to a group. Client display names are labels, not verified claims about which model produced content. Log metadata, never bearer tokens, auth codes, full prompts or private payloads.
9. **Public auth endpoints:** rate-limit registration, authorization and token attempts by IP/client independently of authenticated tool limits. CIMD/logo/JWKS URLs introduce SSRF before Phase 6: restrict HTTPS destinations, resolve and validate all IPv4/IPv6 targets at connection time, block private/metadata ranges, disallow or revalidate redirects, cap bytes/time and bound caching. Apply exact redirect matching and reject open redirects. Do not advertise registration/auth methods until tested.

**Scope enforcement across representations:** apply `costs:read` plus existing entitlements to structured monetary fields in live itineraries, draft revisions, diffs, feedback, resources and A2A artifacts—not just `get_trip_context`. Redacted/omitted cost fields mean "not disclosed", never zero or an instruction to clear a stored value. Preserve omitted fields when revising a redacted representation. Free-text notes can contain amounts; do not claim scope checks automatically remove sensitive information from arbitrary prose. Keep the documented allowlist and deliberate sharing rules for that text. Write scopes never imply read access to server-only snapshots or bypass draft visibility. Revocation or a scope reduction must affect subsequent task/artifact reads as well as new tool calls.

Persist clients, grants, token families, access/refresh tokens, authorization codes and consent interactions through both adapters and SQL migrations. Use token/code hashes as deterministic lookup keys where appropriate; define composite indexes from actual list/revoke/cleanup queries rather than treating collection names as index definitions. Use unique SQL constraints and transactional Firestore creation/compare-and-swap for single-use operations. Deny direct client Firestore access to all agent/auth collections; only authenticated server services access them. Never export live credentials in user data exports.

## 7. MCP server

Use a maintained official TypeScript SDK in `server/src/agents/mcp/`, with the exact package/API version selected in Phase 0. Test compiled production code, not just `tsx`. Pin a protocol revision actually supported by the target clients and SDK; record any compatibility support for older revisions. Stateless HTTP routing must not depend on process-local grants, drafts or consent state. Map validation/conflict/entitlement errors into the selected protocol's structured tool error shape (including stable application codes and retry/review guidance); OAuth transport failures use the proper HTTP challenge. A REST 409 is not automatically an MCP JSON-RPC error code.

### 7.1 Tools

| Tool | Scope | Behaviour |
|---|---|---|
| `list_trips` | `trips:read` | Trips in the grant: id, name, dates, destinations, role, whether a draft is open |
| `list_groups` | `trips:create` | Active groups where the person may create a trip: id, name and whether they own it, without member lists. Expose this account-level discovery only with trip-creation consent; a selected-trip read grant alone does not disclose unrelated groups |
| `create_trip` | `trips:create` | Creates a group-visible trip shell with `createdBy` set to the connecting person, without changing the group's owner. Accepts name, destination locations, dated or month/duration dates, and currency. Require active group membership at commit; never add/reactivate membership as a side effect. Reuse app domain checks for `trip_creation`, active-trip limit, past dates and usage. Atomically commit trip, calling-grant selection expansion, usage and receipt; serialize concurrent creation against the user's active-trip admission limit. An operation key prevents duplicate trips and usage on retry. Never create groups or invites. Returns `{ tripId, tripUrl }`; the itinerary then arrives as a private draft |
| `get_trip_context` | `trips:read` | Allowlisted context DTO: trip dates/destinations, traveler counts and optional display names, coarse age bands when needed, explicitly shareable trip preferences, must-sees/pace, safe anchor timing/location and current itinerary. Budget/costs require `costs:read` plus existing entitlements. Include `basePlanningRevision` and protected-item markers. Never serialize the planning bundle and merely subtract a few fields: nested booking references, notes, profiles and URLs may contain private data. Exclude passports, DOBs, email, payment/coverage allocations, provider credentials, confirmation codes and private individual traits |
| `get_itinerary` | `trips:read` | Live itinerary or a draft revision as `wb-itinerary/v1` |
| `propose_itinerary` | `itinerary:draft` | Full `wb-itinerary/v1` → new draft or revision. Returns `{ draftId, revision, diffSummary, conflicts[], reviewUrl }` |
| `revise_itinerary` | `itinerary:draft` | Bounded patch operations (`add_item`, `update_item`, `move_item`, `remove_item`, `set_day_theme`) with explicit `draftId`, `basedOnRevision` and operation key. Compare-and-swap; never silently patch a newer revision |
| `fork_itinerary_draft` | `trips:read` + `itinerary:draft` | Fork an exact authorized group-shared revision into a private draft owned by the caller/source grant. Requires an operation key; retries return the same fork. Preserve server-owned lineage and immutable fork-point evidence (§5.2). Returns `{ draftId, revision, reviewUrl }`; never writes to live records or changes the source draft |
| `share_draft_with_group` | `itinerary:draft` | Changes one of the person's own private drafts to group-visible. Allowed because it stays inside the trip and matches what the person can do in the app; it triggers the "draft shared" notification |
| `get_feedback` | `feedback:read` | Paginated feedback events since a cursor plus human revision diffs and application/rejection outcomes; stable question IDs connect answers. Recheck access to the draft/trip and filter private author data |
| `search_attractions` | `trips:read` | Curated catalog and existing cached Places only, with bounded queries/results. Do not invoke `placeService` paths that can fall through to a paid provider; any future live search needs explicit budget controls |
| `apply_draft` | `itinerary:apply` | Requires the trip switch, current owner's approval for this grant/trip, and existing write rights at commit. Live removals always return `HUMAN_REVIEW_REQUIRED` with a review URL. Missing delegation returns `{ requiresHumanApproval: true, reviewUrl }` |
| `share_itinerary` | `share:manage` | Creates a bounded, expiring pending share request for existing sharing modes (follow-code link or member/follower email invites) and returns an authenticated app review URL. Any trip member with `share:manage` may stage a request; only the current group owner can approve and execute it in-app. Approval binds exact recipients/audience, trip revision and expiry, rechecks current group ownership and `trip_sharing` entitlement, then reveals/publishes the follow-code link or sends the invite once. A printable link is not assumed public-safe. Client elicitation is optional when supported; it never substitutes for this approval |

Tool descriptions distinguish a group-visible trip shell, a private itinerary draft, sharing that draft, and applying permitted planning changes. They never describe estimates as actual expenses or proposed activities as booked. OAuth consent for `trips:create` explicitly explains group-shell visibility and the automatic addition of the newly created trip to this grant; it does not add it to any other selected-trip grant or approve direct apply. At proposal/apply time, read trip selection from the authoritative grant (not a stale list embedded in an access-token record).

### 7.2 Resources and prompts

- Resources: `wanderbunnies://trips/{id}/context`, `wanderbunnies://trips/{id}/itinerary`, `wanderbunnies://trips/{id}/drafts/{draftId}@{rev}`, `wanderbunnies://schema/itinerary-v1`.
- Prompts (shown as slash commands in clients that support them): `plan_trip`, `refine_day`, `incorporate_group_feedback`, `fit_around_bookings`. Each one tells the model to read the context first, respect the fixed anchors, fill in `assumptions` and `openQuestions`, and propose a draft rather than describe one.

### 7.3 The refinement loop

```
0. (No trip yet)               → list_groups → create_trip → new trip added to the grant
1. "Plan our Paris trip"        → get_trip_context → propose_itinerary (rev 1, private) → review link
1b. Author likes it             → share_draft_with_group (or the in-app button) → group notified
2. Group reviews in the app      → reactions/comments/answers advance feedback cursor; moving an item creates rev 2
3. "Update it for the group"    → get_feedback(cursor: …) → revise_itinerary (rev 3, based on 2)
4. A traveler applies rev 3      → new activities are Proposed or Needs Booking; receipt stored; status = applied if no pending ops
5. "Share it with my parents"   → share_itinerary → pending request/review URL → group owner approves in app
```

### 7.4 Untrusted content (prompt injection)

Trip context can include text other people wrote. Only allowlisted, deliberately shared notes/comments enter the agent DTO; imported email bodies are excluded by default. Label included text `untrusted_user_content` and never place it in tool descriptions. Scope checks, mandatory draft staging, conditional live apply, protected-item rules and in-app confirmation for invites/public links contain the risk. Direct apply increases the possible impact and must not be described as draft-only protection. The plan does not rely on the model ignoring injected text.

### 7.5 Optional later: rich previews in the client

The MCP Apps extension lets a tool return an interactive HTML view that the client renders, such as a day-by-day card preview inside Claude or ChatGPT. This is worth trying after §7.1 ships. It is deliberately not on the main path: the product goal is that detailed interaction happens in WanderBunnies.

## 8. A2A

Evaluate `@a2a-js/sdk` in Phase 0 under compiled CommonJS and pin a supported A2A version and JSON-RPC binding. The current specification's `SendMessage`/`GetTask` naming and Part representation differ from older `message/send` examples; wire shapes, task states and Agent Card fields must all come from the same pinned version (§14).

### 8.1 WanderBunnies as an A2A agent (server)

The public Agent Card at `/.well-known/agent-card.json` declares the OAuth `securitySchemes` from §6, a versioned application data contract and only implemented capabilities. It contains no trip/user data. Streaming is optional, and push callbacks are unsupported in Phase 5 unless explicitly implemented and tested. Skills describe our application contract; A2A itself does not enforce a skill's JSON input schema. Publish a fetchable HTTPS schema in addition to MCP's schema resource. Initial skills:

| Skill id | Input | Output |
|---|---|---|
| `trip-context` | `{ tripId }` DataPart | Context DataPart (same as `get_trip_context`) |
| `itinerary-intake` | `wb-itinerary/v1` DataPart, optional TextPart summary | Task completes with an Artifact `{ draftId, revision, diffSummary, reviewUrl }`, or `input-required` when there are conflicts the sender can resolve |
| `itinerary-feedback` | `{ tripId, draftId, cursor?, sinceRevision? }` | Paginated feedback DataPart and next cursor |
| `share-itinerary` | `{ tripId, mode, recipients? }` | Pending share request Artifact with authenticated `reviewUrl` (never publishes a link or sends an invite until in-app confirmation, matching §7.1) |

These call the same `agents/core` functions and scope checks as MCP. Persist tasks in both adapters, with `userId`, `grantId`, `tripId`, context, state, idempotency receipt, artifacts, timestamps and expiry. Every get/list/cancel/resume/stream operation reauthorizes the owning grant and current trip membership; possession of a task/context ID grants no access. Contexts cannot switch trips or grants. In-app review of a successfully stored draft does not leave an A2A intake task running: complete it with a review artifact. Cancellation cannot undo an already committed application.

Cloud Run can route task reads to another instance; persist before acknowledging work, make duplicate messages repeat-safe, and use request-bounded processing for intake/reads. If asynchronous work is introduced, add a durable leased queue and restart recovery: a task record alone is not a worker. See [horizontal-scaling-requirements.md](../horizontal-scaling-requirements.md). Do not depend on the built-in generator's in-process job map for A2A durability.

### 8.2 WanderBunnies as an A2A client: outside planners (deferred, see §12)

This is the in-app half of "use the models for generating and iterating".

- **Planner registry** (`agent_planners`): admin-curated in v1, managed in `AdminTab.tsx` (name, Agent Card URL, auth method, data-sharing summary, enabled). Each planner's Agent Card is fetched and checked, and its skills are cached.
- **Choosing a planner:** the Create Trip wizard and the Overview "Generate itinerary" action offer "WanderBunnies planner (built-in)" plus the enabled outside planners. Before the first use, a consent sheet shows exactly which trip fields will be sent to that agent.
- **Running it:** `a2aPlannerRunner.ts` uses the pinned version's send-message operation with a context DataPart, the trip's `wb-itinerary/v1` schema, and the user's request. Bind the remote `contextId` to planner, user/grant and trip so later refinement cannot cross those boundaries.
  - A `completed` task with an itinerary Artifact becomes a new draft revision (§5).
  - An `input-required` task appears in the review UI as the agent's question. The person's answer is sent as the next message.
  - Prefer A2A **push notifications** with signed, expiring, replay-protected callbacks bound to planner and local/remote task IDs. Deduplicate callbacks, tolerate reordering and verify final results with the authenticated planner endpoint. Otherwise poll using the pinned task-get operation from the scheduler with `scheduledJobLease`. Persist scheduling and deadlines; neither an idle stream nor an in-memory callback owns durable work.
- **Outbound safety:** extend the Phase 2 SSRF controls (§6.9) to Agent Cards, endpoints, callbacks and redirects. Bind credentials to approved endpoint origins; never forward our inbound agent token to a planner. Validate all responses and enforce deadlines/size caps. Credentials use the AES-256-GCM pattern from `pushTokenCrypto.ts`, with a separately managed key and rotation plan.
- **User-supplied planner URLs** (bring your own agent) are a later step behind a separate flag, after the curated list has proven out.

### 8.3 The built-in generator as a planner

In Phase 1, the built-in generator writes its result as a draft instead of overwriting the itinerary; that needs no planner abstraction. `itineraryAsyncService.persistResult` also handles generated transfers, lodgings and car rentals, which `wb-itinerary/v1` deliberately excludes. **Confirmed (§12.3): retain these as bounded, typed, read-only suggestions attached to the private draft**, visibly labeled "Suggestion — not applied". They are excluded from apply selections and direct apply, and have no automatic booking, ledger or live-record write path. A person can use the existing manual forms to add a chosen suggestion; the draft does not claim it was applied. Preserve suggestion visibility, provenance and limits with the draft. The generation path must branch before creating/updating a live `Itinerary`, details or generated booking records; producing a private draft must not change the canonical live itinerary or trigger public blog sync. With the draft flag off, preserve the existing path. Test both paths explicitly.

When Phase 6 is revived, wrap `itineraryAsyncService` behind the same `PlannerAdapter` interface the A2A runner implements. Optionally publish it later as its own A2A skill (`generate-itinerary`) so outside agents can use WanderBunnies' generator. That call is gated by the existing generation entitlement and counter (`assertAndIncrementGenerationCount`), because it spends our OpenAI budget. MCP and A2A writes from outside models cost us no model tokens and do not touch that counter.

## 9. Delivery phases

Estimates are directional engineer-days for one developer familiar with the codebase, not delivery commitments. They were revised upward on 2026-12-09 to cover the contracts added in §3–§6 (atomic apply with receipts and undo, draft feedback storage, the authorization-server decision, DCR plus CIMD, three-client compatibility). Re-estimate again after Phase 0: shared apply transactions, OAuth implementation/review, new feedback storage, privacy cleanup and multi-client compatibility are material work not proven by SDK availability.

| Phase | Scope | Days | Exit criteria |
|---|---|---|---|
| **0. Spike and contract** | Compile/run selected SDKs under CommonJS and Zod v4 (`zod@^4.3.6`); choose supported protocol versions and authorization-server approach; define schema/persistence mapping (including canonical `Itinerary` resolution and undated `dayNumber` persistence), web routing/`returnTo` contract, transaction write budget and retention; verify OAuth registration and feature support in each client; incorporate the confirmed §12.1 policies | 5–8 | Decision record with exact versions, auth choice, compatibility matrix, apply atomicity proof and revised estimates; remaining blockers explicitly listed |
| **1. Draft core** | §4 schema, §5 storage/migrations/indexes, atomic apply/receipts/undo (with post-commit blog sync), `richText.tsx` URL scheme allowlist, feedback REST, review UI (plus web deep-link routing), built-in draft adapter, fork creation/lineage/reconciliation UI and paste import. Flag `itinerary_drafts` | 15–20 | Generation → review → partial apply → retry → conditional undo works on Firestore and Postgres; no duplicate or lost edits under contention |
| **2. OAuth + read-only MCP** | §6 authorization server, consent screen, connected-apps UI, `authenticateAgent`; MCP `list_trips`, `get_trip_context`, `get_itinerary`, `search_attractions`, resources. Flag `agent_mcp_server` | 12–16 | Claude (Desktop and claude.ai), ChatGPT and Gemini connect via OAuth (Gemini through DCR) and read a trip |
| **3. MCP writes and refinement loop** | `create_trip`, `list_groups`, `propose_itinerary`, `revise_itinerary`, `fork_itinerary_draft`, `share_draft_with_group`, `get_feedback`, prompts, activity feed and the notification rules in §12.2 | 6–8 | §7.3 steps 1–4 work end to end in Claude, ChatGPT and Gemini |
| **4. Sharing and delegated apply** | Pending share requests and in-app confirmation; optional client elicitation; `apply_draft` with scope, owner policy and separate kill switch | 5–7 | No link publication/invite send without in-app approval; delegated apply cannot bypass live conflicts, grant ownership or protected items |
| **5. A2A server** | Agent Card, `/a2a`, task store in both adapters, four skills and authorization on every task operation. Flag `agent_a2a_server` | 5–7 | Pinned-version conformance checks pass; a sample agent submits a draft; another grant cannot read or cancel its task |
| **6. A2A outside planners (DEFERRED 2026-12-09)** | Registry and admin UI, consent sheet, runner, push callback plus polling fallback, SSRF guard, multi-turn refinement. Flag `agent_a2a_planners` | 8–12 | One curated outside planner generates and refines a trip from inside the app |
| **7. Optional** | MCP Apps previews, built-in generator as an A2A skill, bring-your-own planner URLs, listing in the Claude, ChatGPT and Gemini connector directories | — | Product decision |

Phases 1–4 deliver the main request for clients that pass the compatibility gate: generate and refine externally, then interact and share in WanderBunnies. Phase 5 makes WanderBunnies reachable over A2A. Phase 6 stays deferred (§12). Phases 0–5 now sum to 48–66 engineer-days (the first draft said 31–41). Allow additional time for Phase 0 findings, external client eligibility/review and the dedicated security review. Roll out internal → small opt-in cohort → wider use. Keep existing generation/import behavior when `itinerary_drafts` is off; switching the flag must not delete stored drafts or applied live items. Direct apply stays off independently of draft/MCP rollout. Do not ship deferred planner credentials, callbacks or registry UI in earlier phases.

## 10. Testing

- **Unit:** schema limits and kind mappings; three-way diff, typed targets, ambiguous fuzzy matches, stable refs and question IDs; stale draft/live bases; status/field protections; explicit removals; patch validation; `richText.tsx` rejecting `javascript:`/`data:`/custom-scheme URLs; `parsePublicBlogPath` excluding `/oauth/consent` and deep review paths; allowlisted context/feedback DTOs including nested secret-bearing notes/URLs; SSRF controls introduced by OAuth metadata retrieval.
- **Server integration (supertest):** the MCP SDK client over Streamable HTTP against the real `/mcp` endpoint, covering the OAuth flow, scope denial, revoked tokens, a session JWT rejected at `/mcp`, an agent token rejected at `/api`, trip membership checks, >100 KiB (up to 256 KiB) draft/MCP payloads bypassing the default global JSON parser, and `canarySafeMode` suppression on agent-triggered side effects. An A2A client against `/a2a`; the mock outside-planner runner suite belongs to deferred Phase 6.
- **Auth/adversarial integration:** PKCE/redirect/resource mismatch, reused/expired code, scope escalation, refresh races/reuse, revocation across instances, removed member/changed role, owner-policy revocation and group ownership transfer invalidating prior direct-apply approvals, guessed foreign draft/task IDs, CSRF/interaction swapping, bounded DCR/CIMD retrieval and Origin handling. Assert scopes on resources/prompts as well as tools. A missing rollout flag must deny agent access without changing the entitlement system's general fail-open behavior.
- **Confirmed policy coverage:** selected-trip consent excludes newly joined trips; all-current/future access requires explicit opt-in. Direct apply requires owner approval for the exact trip/grant, so approving one grant never approves another connection or a future trip. Revoking that approval blocks the next apply. Live `Needs Booking` items are editable on planning fields alongside `Proposed` (while `Booked`, `Completed`, and `Cancelled` stay protected). Agent apply selections containing live removals fail without partial mutation, including unchanged `Proposed` or `Needs Booking` items created by that same draft; an authorized person can review eligible removals in the app. Non-owner travelers with `share:manage` can stage a pending share request, while only the current group owner can approve and execute it in-app. Undated/month-only trips accept 1-based `dayNumber` with optional `date`, while dated trips still enforce `assertDay`.
- **§12.2 decisions:** `create_trip` enforces the trip-creation flag, active-trip limit and past-date rules, is repeat-safe, and adds the trip to only the calling grant. Applying an activity with `estimatedCost` creates no expense row and leaves `cost` at 0, on both adapters. Another traveler cannot read, react to or receive notifications about a private draft; sharing makes it visible and sends exactly one notification. A new revision of a shared draft creates an inbox item but no push or email; an apply (human or direct) notifies the group once per application receipt.
- **Creation boundary:** an arbitrary/non-member or formerly removed group ID cannot create a trip, restore membership or expand a grant. A traveler creating a trip in another person's group remains a traveler; owner-only settings stay with the group owner. Concurrent creates cannot exceed the active-trip limit; a lost-response retry returns the same trip/usage receipt. `list_groups` requires creation consent, and freshly created trips become available to the calling grant without refreshing or broadening scopes.
- **Privacy and financial preservation:** another traveler's trip counts, activity feed and realtime stream disclose no private-draft metadata. Applying a private draft exposes only the committed live changes to the group. Updating an estimated cost on an existing editable activity preserves its nonzero actual cost, ledger row and allocations. Estimate currencies survive changes to the trip currency, and actual spend does not double-count estimates.
- **Representation boundaries:** missing `costs:read` hides monetary fields in tools, resources, draft diffs, feedback and stored A2A artifacts, not just context. Round-tripping a redacted revision preserves undisclosed values. No public review/protocol response contains base snapshots, before-images or raw event bodies. Pagination cannot reveal private-draft counts.
- **Forks:** another grant cannot revise the source draft even when shared. Fork creation is repeat-safe, private by default and preserves lineage without copying source-grant approvals or private history. Apply independent branch edits in either order; inherited additions appear once, identical changes are no-ops, and competing field edits/moves require human resolution. Race two applies of the same inherited addition and verify only one live record. Source revision cleanup must not break a retained fork's merge evidence.
- **Generation and continuation:** with draft generation enabled, neither the canonical live itinerary nor generated transfers/lodgings/car rentals change before review; confirm the selected §12.3 handling of those extra results and the flag-off legacy path. Apply selection A, refresh the remaining preview, apply selection B, then retry A: no self-conflict, duplicate rows or duplicate events. A concurrent human edit still conflicts. Include narrative/theme/checklist selection and explicit clearing cases.
- **Crash/size boundaries:** a valid 256 KiB payload succeeds within a larger bounded protocol envelope; oversized derived revision/base/receipt documents are rejected or stored through bounded atomic manifests. Crash after domain commit but before dispatch does not lose events, and replay does not create duplicate inbox records. Removed members receive no queued draft content; revision events remain in-app-only even when a user enables push/email preferences.
- **Transactional integration:** concurrent revisions/applies, a booking or human edit between preview and commit, repeated/lost-response apply, partial selection completion, mirror/outbox failure rollback, no external sends from transaction retries, and undo after subsequent shared changes. Run critical concurrency/rollback suites against real Postgres as well as Firestore; pg-mem alone cannot validate them.
- **Firestore:** every new suite runs with `npm --prefix server run test:firestore -- <suites>`. New indexes are covered by `__tests__/firestoreIndexes.test.ts`. A pg-mem pass alone is not enough.
- **App (Jest):** `ItineraryDraftReview` diff rendering, selection, conflict states and connected-apps revoke.
- **E2E (Playwright):** seed a draft through the REST endpoint → review → apply part of it → items show as Proposed or Needs Booking (per `needsBooking`) on the right days, and no ledger expense is created for estimates (§12.2).
- **Manual and conformance:** MCP Inspector, the A2A Inspector, and scripted sessions in Claude Desktop, claude.ai, ChatGPT developer mode and Gemini custom connectors against a staging trip. Record the results in the [rollout testing checklist](../operations/rollout-testing.md).
- **Public deployment:** fetch metadata and Agent Card through Firebase Hosting; exercise token form parsing, correct protocol content types, challenges, CORS/preflight, protocol-version handling and any supported streams. Assert no protocol URL returns SPA HTML. Record client plan/region/workspace eligibility and test date; developer-mode success is not a public directory listing.
- **Model-quality eval:** a small fixture set (5 trips with fixed bookings) run through Claude, ChatGPT and Gemini with the `plan_trip` prompt. Score it with the existing `itineraryStructureValidator`/quality-gate rules for schema validity, respect for anchors, and day density.

## 11. Documentation and operations (same change as each phase)

- `server/config/feature-flags.yaml` → `npm run docs:flags`, plus rows in [feature-activation.md](../operations/feature-activation.md) for each flag that ships off.
- [architecture.md](../architecture.md): add an "Agents (MCP/A2A)" row to the subsystem table, and describe the new auth boundary.
- [horizontal-scaling-requirements.md](../horizontal-scaling-requirements.md): register new agent/OAuth/task components in §2 (confirming DB-backed state and zero process-local session dependencies).
- [configuration.md](../configuration.md): document canonical issuer/resource URLs and `MCP_ALLOWED_ORIGINS` through `getEnvValue()`. Token hashing uses SHA-256 for high-entropy opaque tokens; do not introduce an unexplained pepper setting. Add provider-specific auth configuration only after the Phase 0 choice. `A2A_PLANNER_CREDENTIAL_KEY` belongs to deferred Phase 6.
- New `docs/agents.md`: how a user connects Claude, ChatGPT or Gemini, the tools, scopes and the `wb-itinerary/v1` schema.
- [Privacy policy](../legal/privacy-policy.md) (then `npm run build:legal`): data shared with third-party AI clients and planners the user authorises, retention of drafts and grants. Update `app-store-review-packet.md` if the native apps show the connected-apps screen.
- Monitoring: metrics for tool calls, drafts created and applied, apply rate, conflicts, and A2A task failures by planner. Grant revocations go to `audit_log`.

## 12. Product decisions and remaining questions

Decided 2026-12-09:

1. **First-client targets:** Claude (Desktop + claude.ai), ChatGPT, and Google Gemini (consumer web app custom connectors). Preserve all three as product targets; prove actual account eligibility, supported protocol revision and OAuth behavior in Phase 0. Keep DCR in Phase 2 for Gemini's documented automatic credential setup, alongside CIMD support. This is a compatibility requirement, not a claim that DCR is mandatory in the latest MCP standard (§14).
2. **Price:** connecting a model is free (§6.6).
3. **Direct apply:** supported, optional, off by default (§2).
4. **Roles:** a connected model gets the same rights as the person who connected it. The model's grant never widens access, and every call re-checks the connecting user's current trip membership. As a result, followers cannot connect a model in v1 (they have no rights to plan). Only the group owner can turn on the per-trip direct-apply setting, because it lets a model change the trip for everyone.
5. **Outside A2A planners: Phase 6 is deferred.** MCP covers the first clients (Claude, ChatGPT, Gemini). Revisit Phase 6 when a concrete partner planning agent exists. Phase 5 (WanderBunnies as an A2A agent) stays in scope.

Background for decisions 4 and 5:

- **Roles that exist.** The app has only three trip roles: the **group owner**, **travelers** (group members) and **followers** (a read-only audience). There is no "editor" role. The options considered were: (a) only the owner can connect; (b) travelers can connect, but only the owner can apply or share; (c) the model has the same rights as the person who connected it. Option (c) was chosen.
- **Outside planners.** No concrete partner planner has been selected for this project. That is sufficient reason to defer Phase 6 without making an unsupported claim about the entire A2A market. Alternatives considered were our own model-powered planners, bring-your-own URLs, and travel-company partners.

### 12.1 Confirmed follow-up decisions (2026-12-09)

1. **Delegated apply breadth:** the owner approves each connection separately for each trip. Approval is bound to the grant, not just the client name, and revocation takes effect on the next call. The trip switch and `itinerary:apply` scope remain necessary. Newly created grants, ownership transfers, and future trips need their own owner approval.
2. **Live removals:** every removal of a live item requires in-app human review in v1, even for the model's own unchanged `Proposed` or `Needs Booking` items. Removing an item from an unapplied draft remains allowed; omission never implies deletion from live state.
3. **Trip consent default:** selected trips by default. All current and future trips require separate explicit opt-in with a future-trip warning. This does not change the existing decision that travelers can connect models with their own rights, and does not confer direct-apply approval.
4. **`Needs Booking` editability:** live `Needs Booking` activities are editable by drafts on planning fields alongside `Proposed` (legacy `Needed` normalizes to `Proposed` in `server/src/utils/itineraryStatus.ts`), and `needsBooking: true` maps new activities to `Needs Booking` (otherwise `Proposed`). `Booked`, `Completed`, and `Cancelled` remain strictly protected.
5. **Pending share requests by travelers:** any trip member (traveler or owner) connected with `share:manage` may stage a pending share request (for existing follow-code links or member/follower email invites) and receive a review URL, but only the current group owner can approve and execute it in-app (rechecking ownership and `trip_sharing` entitlement at execution).
6. **Undated / month-only trips:** `wb-itinerary/v1` `days[]` accepts 1-based `dayNumber` with optional `date` for undated/month-only trips (`startMonth`/`startYear`/`durationDays` without concrete `startDate`/`endDate`), while dated trips continue to require valid ISO `date` values inside the trip range (`assertDay`).

### 12.2 Decisions from the second review (2026-12-09)

1. **Models can create trips.** A `create_trip` tool (new `trips:create` scope) makes a group-visible trip shell with the connecting person as creator in a group where they are an active member. It preserves the existing group owner and uses the same product checks as creating a trip in the app, including the active-trip tier limit. The itinerary then arrives as a private draft. Agents cannot create groups, restore membership or invite people. `Trip.createdBy` is attribution, not authority to change owner-only settings.
2. **Cost estimates never become expenses.** A model's `estimatedCost` is stored separately and shown as an estimate. New activities start with real `cost: 0`; updates preserve existing actual costs and ledger data. No expense is created from an estimate. Actual costs come only from people (§4).
3. **Drafts are private to their author until shared.** The person who connected the model (or ran the built-in generator) sees and refines the draft alone, then shares it with the group in the app or through `share_draft_with_group`. Followers never see drafts (§5).
4. **Notifications:** the group gets a push/email notification (through the existing notification system and outbox, respecting user preferences and `canarySafeMode`) when a draft is **shared** with them and when changes are **applied** to the live trip, including direct apply. New revisions of an already-shared draft appear only in the in-app inbox. This needs new `NotificationCategory` values (`itinerary_draft_shared`, `itinerary_draft_applied`), sent after commit and never from inside a retryable transaction.

Implementation clarification: add a distinct `itinerary_draft_revised` category with a server-enforced in-app-only channel policy; changing preferences must never turn revision events into push/email. Wire all new categories through shared types, preference validation/UI, defaults, templates and outbox processing. Dispatch from the committed domain outbox (§5.1), respecting current access and preferences.

### 12.3 Confirmed latest-review decisions (2026-12-09)

1. **Forked drafts:** another traveler's model must create a separate private draft from an authorized shared revision, with `forkedFrom { draftId, revision }` provenance, rather than revising the source draft. Reconcile selected changes through the live itinerary using §5.2; competing changes require human resolution. The fork uses the calling grant's existing trip approval, if any; it never inherits the source grant's approval or ownership. The original source grant may continue refining its own draft around human feedback. Human review/edit permissions remain unchanged.
2. **Confirmed 2026-12-09 — built-in generator results outside v1:** retain bounded transfer/lodging/car-rental outputs as read-only suggestions attached to the private draft, with explicit "not applied" labels and no automatic live writes. Use a separate typed suggestion envelope; unsupported item kinds do not enter the mutable `wb-itinerary/v1` item union. Any live record must be added by a person through the existing manual flow. This resolves the generator-output policy gate; implementation/schema mapping is still required (§8.3).

## 13. Risks

| Risk | Mitigation |
|---|---|
| SDK packaging breaks the CommonJS server build | Phase 0 compiled-runtime spike; select a supported SDK release, supported module bridge or isolated ESM service. Do not substitute a hand-written protocol/auth stack as a supposedly small fallback; re-scope or re-estimate if necessary |
| The specs change (MCP and A2A both revise often) | Pin versions, keep protocol code in thin adapters over `agents/core`, and check the changelogs each quarter |
| Running our own OAuth server is security-critical | Phase 0 authorization-server decision; maintained libraries, PKCE, exact redirects, atomic code/refresh lifecycle, metadata SSRF protection and dedicated review before exposure. Do not assume the router or custom provider has been audited |
| Models produce drafts that are invalid or ignore bookings | Strict schema, conflict detection, human review, the eval fixture set |
| Prompt injection through shared trip text | Allowlisted context, mandatory draft staging, scoped/conditional delegated apply, owner policy, in-app confirmation for outward-facing actions and labelled untrusted fields (§7.4) |
| Long-running A2A tasks on Cloud Run | Phase 5 keeps intake and reads request-bounded and persists tasks in both adapters. Push callbacks and leased polling belong to deferred Phase 6 |
| Data sent to outside planners (deferred Phase 6) | Per-planner consent sheet, minimised context, privacy policy update, the user can revoke |
| Model cost estimates land in the group ledger | Activity cost currently creates a ledger expense on insert (`upsertExpenseForSource` in `activityRoutes.ts`). Estimates are stored separately and never create an expense (§12.2); tests assert the ledger stays unchanged |
| Draft and notification noise when several travelers each connect a model | Private-until-shared drafts and notification rules in §12.2; per-trip caps on open drafts (§5.1) |

## 14. Review evidence and Phase 0 compatibility record

Reviewed 2026-12-09 against repository code and primary documentation. These are reference points, not a completed SDK spike:

- [MCP authorization, revision 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization): prefers CIMD and retains DCR for compatibility. Keep DCR for the target clients that need it.
- [MCP Streamable HTTP, revision 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http): transport semantics have changed from earlier session-oriented revisions. Phase 0 must select a tested SDK/client profile rather than combine old APIs with an unqualified “latest spec” promise. Elicitation cannot be a required sharing dependency.
- [Official OpenAI authentication guidance](https://developers.openai.com/plugins/build/auth): documents CIMD/DCR, protected-resource metadata and PKCE, and recommends an established identity provider. This supports treating the authorization-server choice as a gate rather than assuming the SDK router is a complete audited authorization server.
- [Google Gemini custom-app setup](https://support.google.com/gemini/answer/17209137?hl=en) and [Gemini developer-mode testing](https://developers.google.com/connected-apps/mcp/dev-mode/usage): document DCR and pre-registered credentials. Record which path the actual target account can use; developer-mode support alone does not establish broad availability.
- [A2A specification](https://a2a-protocol.org/latest/specification/): current method mapping uses `SendMessage`, `SendStreamingMessage`, `GetTask` and `CancelTask`; older slash-style examples are not interchangeable. Pin a release/revision and SDK pair before writing wire contracts.
- Repository evidence: `firebase.json` lacks agent/OAuth rewrites and sets a global `form-action 'self'` CSP; `app/App.tsx` `parsePublicBlogPath` intercepts any two-segment path (`/{a}/{b}`) before auth mounts (colliding with `/oauth/consent`); `app.ts` has global app-specific CORS (403 on unknown origins) and a global 100 KiB `express.json()` parser ahead of route mounting; `server/package.json` uses `zod@^4.3.6` with CommonJS `tsc` output; `app/utils/richText.tsx` calls `Linking.openURL` without URL scheme validation; `server/src/utils/itineraryStatus.ts` uses `Proposed | Needs Booking | Booked | Cancelled | Completed` (`Needed` → `Proposed`); `getTripFollowCode` and `createTripShareInvite` are strictly group-owner-only; `db.providers.ts` excludes `withPlanningTransaction` from the adapter contract; `planningBundleService.ts` uses a Firebase read fence; `planningOperations.ts` demonstrates separate Postgres/Firestore transaction implementations and receipt-based conditional undo; `itineraryReactionService.ts` stores reactions on live detail IDs, while `ItineraryDetail` has no status field.

Phase 0 must append: exact SDK versions and lockfile changes; supported protocol revisions/bindings; auth-server decision; each client's OAuth registration/auth method, tools/resources/prompts/elicitation support and eligibility; public URL routing results; schema mapping and maximum atomic apply size; retention policy; revised estimates; owners for any unresolved blockers. No implementation or conformance success is claimed by this document review.

**Phase 0 record (2026-12-10):** [mcp-a2a-phase-0-decision-record.md](mcp-a2a-phase-0-decision-record.md). Pinned: MCP TypeScript SDK v2 (`@modelcontextprotocol/server` 2.5.0, protocol 2026-07-28 with the legacy 2025 stateless fallback) and `@a2a-js/sdk` 1.3.0 (A2A 1.0 JSON-RPC). Found: SDK v2 no longer ships an authorization-server router; the SDKs need Node ≥ 20.19 (`require(esm)` for `jose`). Apply budget: 120 operations, 400 writes, 4 MiB. Still open: the authorization-server choice, the runtime pin, the retention defaults and the three-client account matrix.
