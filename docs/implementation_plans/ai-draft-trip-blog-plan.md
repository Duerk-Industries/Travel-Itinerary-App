# AI Draft Trip Blog — Implementation Plan

## 1. Goal & Product Summary

Add an **AI Draft** button to the Trip Blog that lets a traveler use their **own paid AI subscription** (Claude, ChatGPT, Gemini, or any remote MCP client) at **\$0 AI token cost to WanderBunnies** to:

1. Inspect each undrafted day's **photos** (visual thumbnails + EXIF location coordinates & capture times + existing captions/tags) alongside the trip's **itinerary** (activities, destinations, schedule).
2. Draft a **separate background blog entry for each day**, adding historical, cultural, and geographical context about the places visited.
3. Save those drafts back into WanderBunnies as **private per-day reviewable drafts** (never auto-published or auto-shared) that the traveler edits and applies into the Trip Blog as `core.text` entries.
4. **Track which days have already been drafted** so repeat clicks, assistant retries, or multi-batch runs never create duplicate day entries.

---

## 2. Why This Works Without WanderBunnies Paying for AI Credits

Consumer subscriptions (ChatGPT Plus, Claude Pro, Gemini AI Pro) do not offer a third-party OAuth API that lets WanderBunnies silently spend a user's quota from our server. Instead, this builds directly on WanderBunnies' existing **MCP + OAuth** integration ([docs/agents.md](../agents.md)):

```mermaid
flowchart LR
  A["Traveler taps 'AI Draft' in Trip Blog"] --> B["App opens preferred AI assistant with pre-filled prompt (or Copy + Open)"]
  B --> C["Traveler's paid AI calls WanderBunnies /mcp"]
  C --> D["Reads undrafted days, itinerary, photo locations & thumbnails"]
  D --> E["AI drafts background write-up per undrafted day"]
  E --> F["AI calls suggest_trip_blog_day_drafts (1 draft per day)"]
  F --> G["Traveler reviews, edits & applies each day entry in Trip Blog"]
```

- **Zero LLM cost to WanderBunnies:** All vision and text generation runs inside the traveler's own Claude, ChatGPT, or Gemini account.
- **Reuses existing infrastructure:** OAuth/PKCE server (`server/src/agents/auth/`), assistant deep-link/setup registry (`server/src/agents/assistants.ts`, `app/tabs/agentAccess.tsx`), and the staged review pattern from `agent_blog_photos` (`server/src/services/agentPhotoService.ts`, `app/components/AssistantPhotoReview.tsx`).

---

## 3. Feature Flags, OAuth Scopes & Privacy Model

### 3.1 Feature Flag

Add a new fail-closed feature flag in `server/config/feature-flags.yaml`, `docs/feature-flag-inventory.md`, and `docs/operations/feature-activation.md`:

- **`agent_blog_day_drafts`** (default: `off`, fail-closed)
- Effective availability requires all three flags to be on: `agent_mcp_server`, `trip_blog`, and `agent_blog_day_drafts` (plus the user having write access to the trip).
- Expose `features.agent_blog_day_drafts` from `GET /api/trips/:tripId/blog/capabilities` in `server/src/routes/blogRoutes.ts`.

### 3.2 OAuth Scopes (`server/src/agents/auth/scopes.ts` & `agentAuthStoreTypes.ts`)

Add two explicit, least-privilege scopes advertised only when `agent_blog_day_drafts` is enabled:

| Scope | Purpose | Consent Disclosure |
|---|---|---|
| `blog:drafts` | Read trip blog day status, the traveler's own photos/thumbnails, and itinerary context; submit private per-day blog draft suggestions. | *"See your trip blog days, your uploaded photos (with thumbnails), captions, tags, and itinerary stop names on selected trips, and save private per-day blog entry drafts for you to review. It cannot publish or edit existing blog posts."* |
| `blog:photo_locations` | Optional opt-in scope that includes saved photo location metadata (capture coordinates & timestamps) on the traveler's own photos for landmark/place identification. | *"See the saved location coordinates and capture times of photos you uploaded on selected trips (when Photo Locations is enabled on the trip blog) so the assistant can identify where photos were taken."* |

> [!IMPORTANT]
> Because `blog:photo_locations` exposes photo GPS data to a third-party AI provider, it **must** be a separate, clearly disclosed OAuth scope—never bundled silently into `blog:photos` or `trips:read`.

### 3.3 Photo Location Privacy Safeguards

1. **Uploader-only boundary:** Only photos where `uploader_user_id === auth.userId` and `author_user_id === auth.userId` (and `state = 'ready'`, `moderation_state <> 'blocked'`, `deleted_at IS NULL`) are returned. Another traveler's photos or GPS coordinates are **never** exposed to an assistant.
2. **Respects trip blog location toggle:** `blog_media_assets` already stores `captured_lat` / `captured_lng` **only** when `trip_blogs.photo_location_enabled === true` (client-extracted EXIF at upload; server strips EXIF from stored image renditions).
   - If `photoLocationEnabled` is `false` on the trip blog, the **AI Draft** popover displays a clear notice with a quick link to Blog Settings so the user knows photo GPS isn't stored yet for this trip (and can still draft using itinerary + visual thumbnails).
3. **Lodging / private-anchor suppression:** Reuse `PRIVATE_ANCHOR_RADIUS_KM` (`1.5 km`) from `server/src/services/blogMapProjection.ts`. For any photo taken within 1.5 km of a trip lodging anchor (or flagged home/private anchor), omit exact street-level coordinates (or snap to ~1.1 km `APPROX_GRID_DEGREES` and mark `nearLodging: true`) so the AI never leaks a hotel/home address into blog prose.
4. **Coordinate precision:** Round non-suppressed photo coordinates to 4 decimal places (~11 m — sufficient to identify landmarks, parks, museums, and neighborhoods without exposing sub-meter precision).
5. **Zero-cost nearest-stop hint:** On the server, match each geotagged photo against the trip's itinerary activities/destinations (via Haversine distance against stored coordinates in `tours` / `locations`) to attach an optional `nearestItineraryStop: { name, distanceMeters }`. This improves accuracy even when an AI assistant does not reverse-geocode raw coordinates, at \$0 external API cost.
6. **Untrusted-content labelling & no raw originals:** Every response carries the `untrusted_user_content` warning header (matching `agentPhotoService.ts` and `tripContextService.ts`). Original full-resolution files and raw storage keys are never exposed.
7. **Privacy policy & retention:** Update `docs/legal/privacy-policy.md`, `app/public/privacy.html`, `docs/agents.md`, and `app/public/ai-assistants.html` before turning on `agent_blog_day_drafts`. Staged drafts expire after 14 days (or 7 days while `pending`, matching `agent_photo_suggestions`), while lightweight drafted-day tracking persists alongside the applied `blog_item` and is hard-deleted on trip deletion or account erasure.

---

## 4. Data Model & Deduplication (Tracking Already-Drafted Days)

### 4.1 Core Rule: One AI Draft Entry Per `(userId, tripId, localDate)`

To guarantee the AI does not generate multiple blog entries for the same day—even across repeated clicks of **AI Draft**, multi-day pagination, or tool retries—track drafted days in **both** the staging table/collection and the applied `blog_items` record.

### 4.2 Database Schema

#### Postgres Migration (`server/migrations/20270101_agent_blog_day_drafts.sql` + `.rollback.sql`)

```sql
CREATE TABLE IF NOT EXISTS agent_blog_day_drafts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  local_date DATE NOT NULL,
  grant_id TEXT NOT NULL,
  assistant_name TEXT,
  operation_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'applied', 'discarded')),
  headline TEXT,
  body TEXT NOT NULL,
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  places_mentioned JSONB NOT NULL DEFAULT '[]'::jsonb,
  source_photo_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  applied_item_id TEXT REFERENCES blog_items(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  applied_at TIMESTAMPTZ
);

-- At most one active (pending or applied) AI draft per user + trip + day.
CREATE UNIQUE INDEX IF NOT EXISTS agent_blog_day_drafts_active_day_uidx
  ON agent_blog_day_drafts (user_id, trip_id, local_date)
  WHERE status IN ('pending', 'applied');

-- Fast review list lookup & retention cleanup.
CREATE INDEX IF NOT EXISTS agent_blog_day_drafts_review_idx
  ON agent_blog_day_drafts (user_id, trip_id, status, local_date);

CREATE INDEX IF NOT EXISTS agent_blog_day_drafts_cleanup_idx
  ON agent_blog_day_drafts (status, created_at);
```

- Extend `BlogTextItem.sourceType` in `server/src/blog/types.ts` (and `blog_item_source_links` if applicable) to include `'ai_draft'` alongside `'itinerary_detail' | 'day_starter'`.
- When a traveler **deletes** an applied `core.text` item in the Trip Blog, `applied_item_id` becomes `NULL` (Postgres `ON DELETE SET NULL`, or cleared in Firestore) and the day's status transitions to `'discarded'` (or is checked against live `blog_items`) so the traveler can intentionally re-draft that day if they want to start over.

#### Firestore Collection (`agent_blog_day_drafts`)

- **Document ID:** Deterministic `sha256(`${userId}:${tripId}:${localDate}`)` (one document per `(userId, tripId, localDate)`).
  - Guarantees atomic deduplication without race conditions using Firestore transactions (`tx.get(ref)` → reject if `status === 'pending'` or (`status === 'applied'` and `appliedItemId` still exists and is not deleted)).
- **Document fields:** `userId`, `tripId`, `localDate`, `grantId`, `assistantName`, `operationKey`, `status` (`'pending' | 'applied' | 'discarded'`), `headline`, `body`, `tags`, `placesMentioned`, `sourcePhotoIds`, `appliedItemId`, `createdAt`, `updatedAt`, `appliedAt`.
- **Composite indexes (`firestore.indexes.json`):**
  1. `agent_blog_day_drafts`: `(userId ASC, tripId ASC, status ASC, localDate ASC)` — list pending/applied drafts for a trip.
  2. `agent_blog_day_drafts`: `(status ASC, createdAt ASC)` — scheduled pruning of stale `pending`/`discarded` drafts.
- **Security rules (`firestore.rules`):** Deny all direct client read/write (`allow read, write: if false;`), matching `agent_photo_suggestions` (server Admin SDK only).
- **Cascade deletion (`server/src/db.firebase.ts` & account erasure):** Add `agent_blog_day_drafts` to trip deletion cleanup (`deleteQueryBatch(...where('tripId', '==', tripId))`) and user erasure (`deleteBlogDayDraftsForUser(userId)`), plus cover it in `server/__tests__/firestore-trip-deletion.test.ts`.

### 4.3 Per-Day Draft State Machine

| State | Meaning | Included in "undrafted days"? | Can `suggest_trip_blog_day_drafts` write this day? |
|---|---|---|---|
| `none` | No AI draft exists for this `(userId, tripId, localDate)` | **Yes** | **Yes** → creates `pending` draft |
| `pending` | Staged AI draft waiting in Review panel | **No** | **No** (`ALREADY_DRAFTED_PENDING`), unless same `(grantId, operationKey)` replay → returns `replayed: true` |
| `applied` | Draft was applied and its `blog_items` row still exists (not deleted) | **No** | **No** (`ALREADY_DRAFTED_APPLIED`) |
| `discarded` | Traveler discarded the staged draft (or deleted the applied blog entry) | **Yes** (marked `previouslyDiscarded: true` in read status; eligible for fresh draft) | **Yes** → overwrites row back to `pending` with new `operationKey` |

> [!TIP]
> What if a traveler already wrote a *manual* blog post on a day, without using AI Draft?
> The read tool returns `existingManualPostCount` for each day so the AI knows what the traveler already wrote (and can complement it without duplicating it), while `draftStatus` tracks **AI-drafted days** specifically so a manual note doesn't block using AI Draft for background info.

---

## 5. Backend Services & MCP Tools

### 5.1 New Service: `server/src/services/agentBlogDraftService.ts`

Keep all Postgres + Firestore persistence and business rules in one service (mirroring `agentPhotoService.ts`):

- `blogDraftAssistantEnabled()` — checks `agent_blog_day_drafts && agent_mcp_server && trip_blog`.
- `getBlogDraftStatus(userId, tripId)` — returns every date in the trip (spanning `trip.startDate..trip.endDate` plus any `blog_days` dates with uploaded photos outside that span) with:
  - `localDate`
  - `draftStatus`: `'none' | 'pending' | 'applied' | 'discarded'`
  - `photoCount` (traveler's own ready photos on that day)
  - `geotaggedPhotoCount` (count of own photos with `captured_lat`/`captured_lng`)
  - `existingManualPostCount`
  - `hasItineraryItems` (boolean)
  - `photoLocationEnabled` (boolean, from `trip_blogs`)
- `readDayContextForDraft(userId, tripId, date, options: { includeLocations: boolean; includeThumbnails: boolean; cursor?: string })`:
  - Returns one day's rich drafting packet:
    - `draftStatus` (so the AI stops immediately if already drafted)
    - `itinerary`: that day's non-cancelled activities (`tours`), lodging names (city/property name only—no confirmation codes, addresses, or private notes), transfers (origin/destination city/airport names), and trip destination names.
    - `existingDay`: current `headline`, `summary`, and `existingManualPostCount` (no other travelers' private/list-restricted posts).
    - `photos` (paginated, up to 8 per call when `includeThumbnails=true`, up to 20 otherwise):
      - `assetId`, `capturedAt`, `caption`, `altText`, `tags`
      - When `includeLocations === true` (requires `blog:photo_locations` scope):
        - `location`: `{ lat, lng, precision: 'landmark' | 'approximate', nearLodging?: boolean } | null`
        - `nearestItineraryStop`: `{ name, distanceMeters } | null`
      - When `includeThumbnails === true`:
        - Short-lived `thumbnailUrl` (5 min) **and** compact MCP `image` content blocks (resized JPEG `thumb.jpg` fetched from storage, capped at e.g. 60 KB/image and 6 images per tool call, respecting a 200 KB total payload cap) so vision-capable clients like Claude and ChatGPT can reliably inspect photos even when outbound URL fetching is blocked.
- `stageBlogDayDrafts(userId, tripId, grantId, assistantName, operationKey, drafts[])`:
  - Accepts 1–7 days per call (`localDate`, `headline?`, `body` max 6,000 chars, `tags?` max 12, `placesMentioned?` max 20, `sourcePhotoIds?`).
  - Validates each `localDate` belongs to the trip (or has photos on the trip) and each `sourcePhotoId` belongs to `userId` on `tripId`.
  - Enforces the per-day deduplication rule inside a DB transaction:
    - Same `(grantId, operationKey)` → idempotent `replayed: true`.
    - Already `pending` or `applied` → returned in `skipped: [{ localDate, reason: 'ALREADY_DRAFTED_PENDING' | 'ALREADY_DRAFTED_APPLIED' }]` without creating a duplicate.
    - Eligible (`none` or `discarded`) → stored as `status = 'pending'`.
  - Returns `{ staged: [...], skipped: [...], reviewUrl }` so the AI can report cleanly which days were drafted and which were skipped.
- `listPendingDayDrafts(userId, tripId)` — returns all `pending` drafts for the Trip Blog review UI, ordered by `localDate ASC`, along with short-lived thumbnail URLs for referenced `sourcePhotoIds`.
- `reviewDayDraft(userId, tripId, draftId, action: 'apply' | 'discard', edits?)`:
  - **`discard`**: marks row `status = 'discarded'`.
  - **`apply`**:
    - Runs atomically: verifies draft is still `pending` and no active `ai_draft` `core.text` item already exists for `(userId, tripId, localDate)`.
    - Creates a new `core.text` blog item via `blogRepository().createTextItem(...)` with:
      - `body`: edited body text
      - `tags`: normalized tags
      - `audience`: edited audience, **defaulting to `'travelers'`** (never defaulting to `'public'`)
      - `sourceType`: `'ai_draft'`
    - Optionally sets `blog_days.headline` if the traveler checked *"Also use suggested day headline"* (only when headline is non-empty).
    - Marks the draft row `status = 'applied'`, `appliedItemId = createdItem.id`, `appliedAt = now`.
- `pruneBlogDayDrafts(now, limit)` & `deleteBlogDayDraftsForUser(userId)` — wired into the daily retention job (`server/src/services/blogRetentionService.ts` / `internalIngestionWorkerRoutes.ts`) and account deletion (`server/src/services/accountErasureService.ts`).

### 5.2 MCP Tools (`server/src/agents/mcp/tools/blogDrafts.ts`)

Register three tools when `auth.scopes.includes('blog:drafts')` and `blogDraftAssistantEnabled()`:

| Tool | Annotations | Rate Limit | Behavior |
|---|---|---|---|
| `get_trip_blog_draft_status` | `readOnlyHint: true`, `destructiveHint: false`, `openWorldHint: false` | Standard MCP 60/min | Lists every trip day with `draftStatus`, photo counts, geotag availability, and `undraftedDates[]`. |
| `get_trip_blog_day_context` | `readOnlyHint: true`, `destructiveHint: false`, `openWorldHint: false` | Standard MCP 60/min + storage read-unit budget | Returns itinerary details + traveler's own photos for a single `localDate`, including photo locations (if `blog:photo_locations` granted) and inline thumbnail `image` blocks (when `includeThumbnails: true`). |
| `suggest_trip_blog_day_drafts` | `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false` | 20 calls/hour per user (`mcp-blog-day-drafts`) | Stages 1–7 private per-day drafts. Refuses/skips days already in `pending` or `applied` state; never edits or publishes live blog posts. |

Register one MCP prompt in `server/src/agents/mcp/prompts.ts` (when `blog:drafts` is granted):
- `draft_trip_blog_days(tripId, date?)`: Instructs the assistant to call `get_trip_blog_draft_status` first, iterate only over `undraftedDates` (or the requested `date` if undrafted), call `get_trip_blog_day_context(tripId, date, includeThumbnails: true)` for each day, use photo visuals + photo locations + itinerary context to draft engaging, factual background info about the places visited (without inventing unverified personal events or naming hotel street addresses), and save each day via `suggest_trip_blog_day_drafts`.

### 5.3 App REST Endpoints (`server/src/routes/blogRoutes.ts`)

Session-authenticated (traveler write-access required, same auth pattern as `/blog/photo-suggestions`):

- `GET /api/trips/:tripId/blog/ai-drafts` — returns `{ summary: { totalDays, draftedDays, pendingDays, undraftedDates, photoLocationEnabled }, drafts: PendingDayDraft[] }`.
- `POST /api/trips/:tripId/blog/ai-drafts/:draftId` — body `{ action: 'apply', edits: { headline?, applyHeadline?, body, tags, audience } }` or `{ action: 'discard' }`.

---

## 6. Frontend UX (`app/`)

### 6.1 Prompt Helper (`app/utils/connectedAssistantPrompt.ts`)

Add `buildBlogDraftPrompt(trip, options: { undraftedDates: string[]; singleDate?: string | null; photoLocationEnabled: boolean })`:
- Explicitly names `trip.id`, `trip.name`, and the exact `undraftedDates` (or `singleDate`) to draft.
- Instructs the assistant:
  1. Call `get_trip_blog_draft_status` first and **skip any day already drafted or pending review**.
  2. For each undrafted day, call `get_trip_blog_day_context` with `includeThumbnails: true` so it sees both the photos (and their saved locations) and that day's itinerary.
  3. Draft a **separate blog entry for each undrafted day** with interesting, verified background info about the places visited, then save all drafts with `suggest_trip_blog_day_drafts` (one entry per day).

### 6.2 "AI Draft" Button & Drawer (`app/components/AssistantBlogDraftButton.tsx` + `app/tabs/tripBlog.tsx`)

Place the **AI Draft** button in the Trip Blog header beside `New post` and `Review photo suggestions` (gated on `!readOnly && capabilities.agent_blog_day_drafts`), plus an optional per-day **"AI Draft this day"** action on undrafted days:

1. **Badge & Status Counter:**
   - Shows a subtle badge when pending AI drafts are ready to review (e.g., `AI Draft (3 ready)`).
   - Inside the panel, displays a concise status bar: *"4 of 7 days drafted · 3 days remaining"*.
   - If all days are already drafted (`undraftedDates.length === 0`), shows *"All days have been drafted"* instead of prompting the AI to re-draft everything (while still letting the user review pending drafts or delete/discard a day to re-draft it).
2. **Photo Location Guidance:**
   - If `trip_blogs.photoLocationEnabled` is `false`, shows an inline hint: *"Photo locations are currently off for this blog. Turn on Photo Locations in Blog settings for new uploads, or continue using your itinerary and photo visuals."*
   - Notes that connecting with **Photo locations** permission lets the assistant use saved coordinates from uploaded photos.
3. **Launch Flow (reusing `useAssistants` + `assistantOpenUrl`):**
   - If the traveler has a preferred assistant set (Claude / ChatGPT / Gemini):
     - Shows **Open in Claude / ChatGPT** (pre-filled via `?q=`) + **Copy prompt** (and Copy-then-Open hint for Gemini).
     - Shows a **Connection steps / Reconnect** toggle in case they need to add `blog:drafts` and `blog:photo_locations` scopes.
   - If no assistant is configured yet:
     - Shows `AssistantSetupBody` inline so they can pick and connect their assistant in 2 minutes.
4. **Per-Day Draft Review & Apply UI:**
   - Lists each pending day draft as its own card (`localDate`, assistant name, thumbnails of photos referenced, editable `headline` with optional *"Set as day headline"* checkbox, editable `body`, editable `tags`, audience selector defaulting to **Travelers only**).
   - Actions per day card: **Apply as blog entry** and **Discard**.
   - **Refresh drafts** button (plus automatic refresh when the app window regains focus via `AppState` / `visibilitychange`, so returning from Claude/ChatGPT immediately surfaces the newly saved drafts!).
   - Also shows a collapsible **"Drafted days"** pill list (e.g., `May 12 ✓`, `May 13 ✓`, `May 14 Pending`) so the traveler always has clear visibility into which days are already covered.

---

## 7. Operational Limits, Cost & Performance

- **WanderBunnies LLM spend:** \$0 (uses traveler's Claude/ChatGPT/Gemini subscription).
- **Storage & read budgets (`server/config/api-limits.yaml`):**
  - Reuse `TRIP_BLOG_SOCIAL_STORAGE` `DATABASE_READ_UNIT` accounting on all MCP read/write operations.
  - Cap inline thumbnail `image` blocks to max 6 thumbnails per `get_trip_blog_day_context` call (and <= 200 KB total response size) to keep Cloud Run memory and egress tiny; trips with more photos on a day paginate via `cursor`.
  - Rate limit `suggest_trip_blog_day_drafts` to 20 calls/hour per user (sufficient for multi-week trips while preventing spam).
- **Retention:**
  - `pending` drafts expire after 7 days (pruned by daily retention worker).
  - `discarded` rows are pruned after 7 days.
  - `applied` rows are tiny metadata pointers (no duplicated body needed once applied, or cleared after apply) kept for the lifetime of the applied `blog_item` to prevent re-drafting, and deleted automatically when the trip or user account is deleted.

---

## 8. Phased Implementation Checklist

### Phase 1 — Schema, Storage & Privacy Foundation
1. Add Postgres migration `server/migrations/20270101_agent_blog_day_drafts.sql` + `.rollback.sql`.
2. Add Firestore indexes in `firestore.indexes.json` and deny-all rules in `firestore.rules`.
3. Add `agent_blog_day_drafts` feature flag in `server/config/feature-flags.yaml` (default `off`).
4. Add `blog:drafts` and `blog:photo_locations` scopes in `server/src/agents/auth/scopes.ts` and `server/src/agents/store/agentAuthStoreTypes.ts`.
5. Add `'ai_draft'` to `BlogTextItem.sourceType` in `server/src/blog/types.ts` and persist it in Postgres & Firestore blog repositories.
6. Wire cascade deletes into `db.firebase.ts`, `accountErasureService.ts`, and daily retention into `blogRetentionService.ts`.

### Phase 2 — Backend Service, MCP Tools & REST Routes
1. Implement `server/src/services/agentBlogDraftService.ts` (Postgres + Firestore adapters, Haversine nearest-stop matcher, lodging-anchor suppression, inline thumbnail fetcher with 200 KB cap, atomic per-day deduplication).
2. Implement `server/src/agents/mcp/tools/blogDrafts.ts` and register it in `server/src/agents/mcp/server.ts`.
3. Add `draft_trip_blog_days` prompt in `server/src/agents/mcp/prompts.ts`.
4. Add `GET /api/trips/:tripId/blog/ai-drafts`, `POST /api/trips/:tripId/blog/ai-drafts/:draftId`, and `features.agent_blog_day_drafts` capability in `server/src/routes/blogRoutes.ts`.

### Phase 3 — Frontend "AI Draft" UI
1. Add `buildBlogDraftPrompt` in `app/utils/connectedAssistantPrompt.ts`.
2. Build `app/components/AssistantBlogDraftButton.tsx` (launch drawer, drafted-day tracker, photo-location hint, auto-refresh on window focus, per-day editable review cards with **Apply as blog entry** / **Discard**).
3. Mount `AssistantBlogDraftButton` in `app/tabs/tripBlog.tsx` (header + optional per-day button on undrafted days) and add theme styles to `app/theme/theme.ts`.

### Phase 4 — Docs, Privacy Policy & Testing
1. Update `docs/agents.md`, `docs/feature-flag-inventory.md`, `docs/operations/feature-activation.md`, `docs/legal/privacy-policy.md`, `app/public/privacy.html`, and `app/public/ai-assistants.html`.
2. **Backend tests** (both pg-mem and Firestore emulator):
   - `server/__tests__/agents/mcpBlogDrafts.test.ts`:
     - Scope enforcement (`blog:drafts` required; `blog:photo_locations` required for GPS coords).
     - Photo isolation (never returns another traveler's photos or GPS; respects `photoLocationEnabled = false`; suppresses exact coords within 1.5 km of lodging).
     - Inline thumbnail `image` content blocks + 200 KB cap + cursor pagination.
     - Per-day deduplication: rejects/skips `pending` and `applied` days, idempotent replay on same `operationKey`, allows re-draft after `discard` or after deleting the applied `core.text` blog entry.
     - Apply creates one `core.text` entry defaulting to `audience = 'travelers'` and never auto-publishes.
     - Retention pruning, trip deletion, and account erasure cleanup.
   - Update `server/__tests__/agents/directoryReadiness.test.ts` (tool hints & vendor-neutral descriptions) and `server/__tests__/firestore-trip-deletion.test.ts`.
3. **Frontend tests**:
   - `app/tests/assistantBlogDraft.test.tsx`: prompt generation includes only undrafted dates, "All days drafted" state, photo-location disabled warning, review/edit/apply/discard flow, auto-refresh on focus.
4. **Live 3-client validation (staging)**:
   - Test end-to-end with Claude Pro, ChatGPT Plus (Developer mode / directory app), and Gemini (where MCP is supported) on a 3-day trip with geotagged photos, verifying that:
     - Each day gets its own draft entry with location-grounded background info.
     - Clicking **AI Draft** a second time only drafts newly added/undrafted days and never duplicates existing days.
     - Returning to WanderBunnies shows the pending drafts ready to edit and apply as `Travelers only`.
