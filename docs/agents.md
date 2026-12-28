# Outside assistants (MCP)

[README](../README.md) · [Configuration](configuration.md) · [Feature activation](operations/feature-activation.md) · [Rollout testing](operations/rollout-testing.md) · [Implementation plan](implementation_plans/mcp-a2a-implementation-plan-for-llm-coding.md)

WanderBunnies lets a traveler connect an outside AI assistant (Claude, ChatGPT, Gemini or any MCP client) so it can read the trips they choose, save itinerary drafts for them to review and, if they allow it, create trips. **By default an assistant never changes a trip itself.** Everything it writes is a private draft the traveler reviews and applies in the app (Phase 3). Only if the group owner turns on direct apply for a trip and approves that connection can the assistant apply its own drafts (Phase 4), and it can never publish a link or send an invite without the owner approving in the app.

Everything here is behind the `agent_mcp_server` flag (fail-closed, off until switched on). While it is off, `/mcp`, `/oauth/*`, the metadata documents and feature-gated `/api/agents` operations answer 404. Session-authenticated grant listing/disconnect, group-owner direct-apply inspection/disable/revoke, and share-request inspection/rejection remain available so people and group owners can always revoke existing access.

## How it works

```
assistant ──(1) register / authorize──▶ OAuth server  <issuer>/oauth/*     (Cloud Run origin)
   ▲                                       │ (2) sends the traveler's browser to
   │                                       ▼
   │                              WanderBunnies web app  /oauth/consent    (signs in, picks trips)
   │                                       │ (3) POST /api/agents/consent/:id/approve
   │                                       ▼
   └────(5) tokens ◀── OAuth server ◀──(4) browser resumes with a one-time approval code
assistant ──(6) Bearer token──▶ POST /mcp   (any origin that reaches the API)
```

- **Authorization server:** [`oidc-provider`](https://github.com/panva/node-oidc-provider) 9.x (decision 0.3 in the [Phase 0 record](implementation_plans/mcp-a2a-phase-0-decision-record.md)). Authorization code with PKCE (`S256` only), exact redirect matching, dynamic client registration, Client ID Metadata Documents (fetched only through the SSRF guard in `server/src/agents/core/outboundFetchGuard.ts`), pre-registered static OAuth clients via `AGENT_STATIC_CLIENTS_JSON` (for platforms/directories such as Google Connected Console that use static `client_id`/`client_secret` credentials), refresh rotation with reuse detection (except for a static client with a secret and `rotate_refresh_token: false`, which Google's account linking needs), revocation. Opaque access tokens last 1 hour; refresh tokens last 30 days and rotate on every use. Every token is bound to the one MCP resource URL.
- **MCP server:** `@modelcontextprotocol/server` 2.x, stateless Streamable HTTP, protocol revision 2026-07-28 with the 2025 revisions accepted through the stateless fallback.
- **Code:** `server/src/agents/` (`auth/` OAuth and consent, `mcp/` tools and resources, `core/` trip context and SSRF guard), `server/src/routes/agentRoutes.ts`, `app/tabs/oauthConsent.tsx`.

### Why the issuer is not the Hosting origin

Firebase Hosting forwards only the `__session` cookie to Cloud Run. The authorization server keeps its own cookies (interaction and resume), so its browser endpoints (`/oauth/auth`, the resume step) must be reached on an origin served by Cloud Run directly. Set `AGENT_ISSUER_URL` to that origin plus `/oauth`, for example `https://<service>-<hash>.run.app/oauth` or `https://api.wander-bunnies.com/oauth`. The MCP endpoint and the protected-resource metadata need no cookies and stay on the public site: `https://wander-bunnies.com/mcp`. The consent screen is part of the web app at `https://wander-bunnies.com/oauth/consent`. `firebase.json` rewrites `/mcp`, `/a2a` and the two `/.well-known/` documents to Cloud Run; it deliberately does **not** rewrite `/oauth/**`, so `/oauth/consent` stays the app's own page.

## What an assistant can see

A traveler chooses trips on the consent screen (or opts in separately to all current and future trips). Access is re-checked on every call: the trip must be in the grant, and the traveler must still be an active member (a removed traveler or a follower gets nothing). Disconnecting in Account → Preferences → Connected apps stops the next call.

| Scope | Phase | Allows |
|---|---|---|
| `trips:read` | 2 | `list_trips`, `get_trip_context`, `get_itinerary`, `search_attractions` and the matching resources |
| `costs:read` | 2 | Booking totals and itinerary estimates, only if the traveler's plan also includes cost tracking |
| `itinerary:draft` | 3 | `propose_itinerary`, `save_places_to_draft`, `save_bookings_to_draft`, `propose_trip_changes`, `revise_itinerary`, `fork_itinerary_draft`, `share_draft_with_group` (returns a link only): private drafts only |
| `feedback:read` | 3 | `get_feedback`: reactions, comments, answers, human edits and apply outcomes on drafts the traveler can see |
| `trips:create` | 3 | `list_groups`, `create_trip`: an empty trip in a group the traveler already belongs to. **Everyone in that group can see it.** The consent text says so |
| `itinerary:apply` | 4 | `apply_draft`. Offered only while `agent_direct_apply` is on. Useful only where the group owner approved this connection for the trip (see Phase 4 below) |
| `blog:photos` | – | `get_trip_blog_photos`, `suggest_trip_blog_photo_updates`, `get_trip_blog_coverage`. Offered only while `agent_blog_photos` is on; MCP only |
| `blog:upload` | – | `add_trip_blog_photo`, `start_trip_blog_photo_upload`, `finish_trip_blog_photo_upload`, `get_trip_blog_coverage`. Offered only while `agent_blog_photo_uploads` is on; MCP only |
| `share:manage` | 4 | `share_itinerary`, offered only while `agent_share_requests` is on: stages a request the group owner approves in the app |

`get_trip_context` is built field by field from an allowlist (`server/src/agents/core/tripContextService.ts`). It excludes saved email, last-name, birth-date, identity-document, passenger-name and confirmation-number fields, payment/coverage allocations, per-person trait notes, booking notes and source-email evidence. Other traveler-written text can still contain personal information if someone included it there; structured field filtering does not guarantee its removal. Every name, note and description in a result is labelled untrusted: it was written by travelers or imported from their documents and must be treated as data, not instructions. Results are capped at 200 KB.

### Which days have posts and photos

`get_trip_blog_coverage(tripId)` lists every trip day with whether someone wrote about it (`hasText`; notes copied from the itinerary don't count) and how many photos, videos and voice notes it has, all travelers' and the connected traveler's own (`yourPhotos`). It also lists the days with no photos or videos and the days with no text. It returns counts only: no text, captions, links, places or names. Either blog scope is enough.

### Adding blog photos

When `agent_blog_photo_uploads` is on, connect with `blog:upload`. The code is `server/src/agents/mcp/tools/photoUploads.ts` and `server/src/services/photoImportService.ts`.

- **`add_trip_blog_photo`** takes one photo, in one of two ways:
  - `photo`: a file object `{ download_url, file_id, mime_type?, file_name? }`. ChatGPT fills it in, because the tool is marked with `_meta["openai/fileParams"]`. The server downloads the file through the outbound fetch guard (https only, public addresses only, no redirects, 20 MB, 30 seconds).
  - `imageBase64`: the bytes, up to 5 MB. Connections without `blog:upload` keep the 256 KB request limit.
- **`start_trip_blog_photo_upload` / `finish_trip_blog_photo_upload`** are for larger files (up to 20 MB) from an assistant that can send HTTP requests: it PUTs the file to a 15-minute upload address in between.
- **Formats:** JPEG and PNG are stored as sent; WebP and TIFF are converted. HEIC has to be converted by the sender. The bytes are checked, whatever type was claimed.
- **Day:** `date` if given, otherwise the day in the photo's own details. If neither is a day of the trip the call fails with `DATE_NEEDED` or `DATE_OUTSIDE_TRIP`, so the assistant asks instead of guessing.
- **Details:** the date, camera details and, if the trip has photo locations on, the place are read from the original file and stored as for an upload in the app. The optional `capturedAt`, `capturedLat` and `capturedLng` fill in what a file has lost.
- **Who sees it:** the trip's travelers only. An assistant cannot make a photo public, change it or delete it; the traveler does that in the app.
- **Limits:** the traveler's own blog storage, plan and posting suspension apply, plus 100 uploads an hour. The same `operationKey` never adds a photo twice.

### Blog photo suggestions

When `agent_blog_photos` is enabled, connect with `blog:photos` for the chosen trips, or tick it for an existing connection (see [New permissions on an existing connection](#new-permissions-on-an-existing-connection)). Ask the assistant to organize photos for a date or the whole trip. It can call `get_trip_blog_photos` in pages and `suggest_trip_blog_photo_updates` to submit private suggestions. Thumbnail links are optional and expire after five minutes. The assistant can see your ready uploads in those trips, their dates, captions, tags and itinerary activity names. Images and authored metadata can still contain personal details. Raw geotags and original files are excluded.

Open **Review photo suggestions** in the trip blog. Edit or discard the caption and tags, and decide whether to use the photo as a day cover. Confirming an edit updates the photo with its current audience. Suggestions stop appearing after seven days, and the daily retention run then deletes them, reviewed or not. They are also deleted with the trip or the account. If you've disconnected the assistant, it cannot fetch or suggest anything further.

Read tools: `list_trips`, `get_trip_context(tripId)`, `get_itinerary(tripId, draftId?, revision?)`, `search_attractions(destination, limit?)` (catalog only; it never calls a paid service). A tool or prompt is listed only if the grant has its scope. Resources: `wanderbunnies://trips/{id}/context`, `…/itinerary`, `…/drafts/{draftId}@{rev}`, `wanderbunnies://schema/itinerary-v1`. Limits: 60 calls a minute per grant and per person (`MCP_CALLS_PER_MINUTE_LIMIT` overrides it), 20 draft changes an hour per person per trip and 200 a day per person.

Trip context includes destination-local `today`, `localTime`, `timezone` and `timezoneSource` (latest arrived flight, stored trip timezone, or an explicitly labelled UTC fallback). See [daily reviews and email evidence](daily-trip-reviews.md) for native scheduling, richer proposal cards, email deduplication keys and booking times.

### Writing (Phase 3)

- **Drafts are private.** `propose_itinerary` (a whole `wb-itinerary/v1` plan), `save_places_to_draft` (a lightweight batch of 1–20 discovered spots, for example from Google Maps or Search, appended to the connection's latest open **private** draft or a new private draft with optional `location.mapsUrl` and optional `placeDetails` such as hours, neighborhood, transit, rating/review count, price tier, highlights, booking tips, website, phone, accessibility and saved list—unfilled fields are omitted and filled details are formatted into notes, with URLs never fetched server-side) and `revise_itinerary` (patch operations: `add_item`, `update_item`, `move_item`, `remove_item`, `set_day_theme`) write a private draft and return `{ draftId, revision, diffSummary, conflicts, reviewUrl }`. Nothing in the live trip changes. A connection may revise only drafts it created; another connection (even the same person's) calls `fork_itinerary_draft` on a **shared** draft to get its own private copy.
- **Repeat safety.** Every write takes an `operationKey`. The same key with the same request returns the first result (`replayed: true`); the same key with a different request is `IDEMPOTENCY_CONFLICT`. `revise_itinerary` needs `basedOnRevision`; if people edited the draft meanwhile it returns `REVISION_CONFLICT` naming the current revision.
- **Removals.** `remove_item` on an item that exists in the live trip becomes an explicit removal request in the draft. Only a person can apply a removal. Lodging, transfers and car rentals are never removed by a draft.
- **Bookings.** Lodging, flights and other transfers, and car rentals go in the payload's `bookings` (or `revise_itinerary`'s `add_booking`), new or changing one already in the trip by the `wbTarget` that `get_itinerary` returns. From a confirmation (for example an email) an assistant may set `status: "Booked"`, `cost` (the real total, in the trip currency) and `reference` (the confirmation number), with a `source` that says what confirms it ([email evidence](daily-trip-reviews.md)); activities take the same fields. Each such change is marked `requiresHuman` with `humanReason: "booking"`: the traveler accepts it in the review screen, and `apply_draft` never applies it. A change to an item that is already Booked is marked the same way; Completed and Cancelled items cannot be changed. An assistant never reads structured booking notes, confirmation numbers or (without `costs:read`) costs back, including from drafts. Other traveler-written planning text can still contain personal information and is disclosed as such on consent.
- **Trip dates and destinations.** `propose_trip_changes(tripId, operationKey, startDate + endDate?, destinations?, reason?)` proposes new real dates (both together, at most 60 days) or the full new destination list, as a private draft of its own. It is always `requiresHuman` with `humanReason: "trip"`, so `apply_draft` never applies it, and date changes are not preselected in the review screen. Items already in the trip keep their own dates; the proposal notes how many would fall outside the new ones. A newer proposal replaces the connection's earlier unshared one. Destination names are matched by `server/src/services/tripPlaceCatalog.ts`, which covers both the catalogs behind the app's own picker and the `locations` store; a name nothing matches returns `DESTINATION_NOT_FOUND`. Other errors: `PAST_TRIP_DATE` (an end date in the past, for non-admins) and, when applying new dates together with item changes, `TRIP_DATES_FIRST`.
- **Updating by `wbTarget`.** An update from `save_places_to_draft` changes only the fields it gives. The item keeps its day, time and type unless new ones are sent.
- **Estimates are not expenses.** `estimatedCost` is stored as an estimate and never creates an expense. Without `costs:read` (or without the plan's cost tracking) estimates and costs in a write are dropped, and revising keeps the ones already stored. A real `cost`, once a person applies it, keeps the item's ledger expense in step as saving the item in the app does.
- **Sharing.** Only a person shares a draft, in the app, after a confirmation. `share_draft_with_group` shares nothing: it returns `requiresHumanApproval` and the review link. The app sends the revision the person was shown, and sharing is refused (`REVISION_CONFLICT`) if a newer one exists. Sharing is one-way and sends one notification plus one trip-feed entry that names the connection. **A shared draft is closed to assistants:** writing to it returns `DRAFT_SHARED`, and saves without a `draftId` go to a private draft instead. To continue, the assistant forks it (`fork_itinerary_draft`) and the person shares the copy. Otherwise a later revision, with any confirmation number in it, would reach the group unseen. A person's own revisions of a shared draft reach the in-app inbox only, never push or email.
- **Feedback.** `get_feedback` returns what other travelers did, with a cursor. A dismissed or restored proposal arrives as `kind: "decision"`. It says only whether an entry was the connecting person's own (`byYou`), never another traveler's name or id, and labels the text untrusted.
- **Creating trips.** `list_groups` shows the groups where the traveler is an active member (no member lists). `create_trip` runs the same checks as the app (`trip_creation` feature, no end date in the past for non-admins, the plan's active-trip limit) and puts the trip into that group. It never creates groups, invites people, restores a removed member or changes the group's owner; the traveler is recorded as the trip's creator. The new trip is added to **this connection's** selection only. A retry with the same `operationKey` returns the same trip (its id is derived from the grant and the key), and creations by one person are serialized inside a server process so a burst cannot step past the plan limit.
- **Prompts.** `plan_trip`, `refine_day`, `fit_around_bookings`, `save_places` and `incorporate_group_feedback` carry only what the person typed (ids and a request), never trip text.
- **Audit.** `AGENT_TRIP_CREATED` and `AGENT_DRAFT_WRITTEN` record grant, client, trip and draft ids, never content.

### Sharing and delegated apply (Phase 4)

- **Owner approval, not the connecting person's.** Direct apply needs all of these at the moment of the call: the `agent_direct_apply` flag, the `itinerary:apply` scope, the trip's switch (**Assistants on this trip**, `/app/trips/<id>/assistants`), and an approval of **this connection on this trip** made by the **current** group owner. If ownership changes, earlier approvals stop working. Removing the connecting traveler revokes theirs. Turning the switch off or revoking takes effect on the very next call.
- **`apply_draft(tripId, draftId, selection?, operationKey)`** applies the connection's own draft. By default it applies each operation that is selectable, not marked for a person and not in conflict; it returns what it left for a person (`leftForPerson`). New items arrive as Proposed or Needs Booking with no cost: Booked status, costs and confirmation numbers are left for a person. An explicit removal or booking change returns `HUMAN_REVIEW_REQUIRED` and an explicit conflict `CONFLICT_REQUIRES_HUMAN`, both without any change. Without delegation it returns `{ requiresHumanApproval: true, reason, reviewUrl }` and changes nothing. A retry with the same `operationKey` returns the first result. Travelers are notified: "N changes were applied to the trip itinerary by {connection} for {person}", where the person is a name from the group, never an email.
- **`share_itinerary(tripId, mode: follow_link | invites, recipients?, operationKey)`** stages a request (up to 10 recipients, 5 pending a trip, 7-day expiry, repeats deduplicated) and returns a review link. **Nothing is shared.** Only the current group owner can approve it at `/app/trips/<id>/share-requests/<id>`. Approval is bound to the recipients and the planning revision it was made against (a stale revision must be reviewed again), rechecks the `trip_sharing` entitlement and the live grant, and executes once. A follow code is shown to the owner on that screen and is never stored or returned to the assistant; invites report a result per address. The requester can withdraw. Requests (with their recipient emails) are deleted after 30 days and with the account.
- **REST** (session token, used by the app): `GET|PUT /api/agents/trips/:tripId/direct-apply`, `POST|DELETE /api/agents/trips/:tripId/direct-apply/connections/:grantId`, `GET /api/agents/trips/:tripId/share-requests`, `GET /api/agents/share-requests/:id`, `POST /api/agents/share-requests/:id/approve|reject`.
- **Audit:** `AGENT_DRAFT_APPLIED`, `AGENT_DIRECT_APPLY_CHANGED`, `AGENT_SHARE_REQUESTED`, `AGENT_SHARE_DECIDED` (ids only). Data: tables/collections `agent_trip_settings`, `agent_direct_apply_approvals`, `agent_share_requests` (migration `20261213_agent_delegation.sql`).

### A2A (Phase 5)

WanderBunnies is also an A2A 1.0 agent (JSON-RPC binding), behind the `agent_a2a_server` flag and the same OAuth server as MCP. A2A is a second door onto the same operations, not a second set of rules: each skill calls the same `agents/core/agentOperations.ts` functions the MCP tools call, so scopes, features, trip access and rate limits are identical.

- **Discovery.** `GET /.well-known/agent-card.json` (public, no user data; no streaming, no push, no extended card), `GET /.well-known/oauth-protected-resource/a2a` and the itinerary JSON Schema at `/a2a/schemas/itinerary-v1.json`. A client sends `A2A-Version: 1.0` on every call; a call without it is refused (the SDK's 0.3 compatibility is off).
- **Authentication.** The same authorization server. A client asks for `resource=<A2A_RESOURCE_URL>`; a token and its grant are bound to that one resource, so an MCP token is refused at `/a2a` and an A2A token at `/mcp`. Both flags (`agent_mcp_server`, `agent_a2a_server`) must be on.
- **Methods.** `SendMessage`, `GetTask`, `ListTasks`, `CancelTask`. Streaming and subscriptions answer `-32004`. The message carries one data part `{"skill": …, "tripId": …, …}` and optionally a text part.
- **Skills.** `trip-context` (= `get_trip_context`), `itinerary-intake` (= `propose_itinerary`; completes with `{draftId, revision, diffSummary, conflicts, reviewUrl}`, or `input-required` when there are conflicts the sender can resolve, and a follow-up on the same task continues the same draft), `itinerary-feedback` (= `get_feedback`), `share-itinerary` (= `share_itinerary`: a request the owner approves in the app; nothing is sent).
- **Tasks.** One task is one request: the skill runs inside it and the finished task is stored before the caller gets the answer. There is no background worker and no in-process job map, so any instance can serve `GetTask`. A repeated `messageId` repeats the skill, whose own repeat safety returns the same draft or request (`replayed: true`). A request refused up front (unknown skill, bad input, scope missing, trip not in the grant or not accessible, context used elsewhere) gets a plain reply message and **no task is kept**.
- **Authorization on every operation.** A task belongs to one grant and one trip. `GetTask`, `ListTasks`, `CancelTask` and a follow-up message check the grant and the person's current membership of the trip again; another connection of the same person, or the same person after removal, gets "task not found". A `contextId` is bound to one trip and one grant for life. A task never moves to another trip.
- **Costs at read time.** Stored artifacts are filtered against the grant's **current** rights each time they are read: if `costs:read` or the cost-tracking plan is gone, cost fields disappear from tasks already stored.
- **Retention.** Tasks expire 30 days after they last changed (retention job) and are deleted with the trip or the account. Table/collection `a2a_tasks` (migration `20261214_a2a_tasks.sql`, Firestore index `grantId, updatedAt desc`).
- **Not built.** Streaming, push-notification callbacks, the authenticated extended card and a REST binding. Cancelling cannot undo anything already committed: drafts stay.

## Starting from the app

People do not have to know the connector address or what to ask. Both screens hide themselves when `agent_mcp_server` is off or not in the person's plan.

- **Profile, Preferences page, Your AI assistant** (`AssistantSetupSection`): pick Claude, ChatGPT, Gemini or another assistant. The choice is saved on the person's account (`users.preferred_assistant`, migration `20261215_user_preferred_assistant.sql`; Firestore `preferredAssistant`) and shows the connector address with a Copy button and the steps for that assistant. It is a preference only: it grants nothing, and connecting still goes through the consent page.
- **Trip overview, Ask your AI assistant** (`AskAssistantPanel`, shown beside the drafts panel when `itinerary_drafts` is on and the trip is editable): a starter prompt that names the trip and asks for a draft, with Copy and Open buttons. Open pre-fills the prompt for assistants that accept it (Claude and ChatGPT, through a `q` parameter) and otherwise says to paste it. A person with no assistant chosen sees the setup steps first. What the assistant writes arrives as a private draft in the drafts panel below.
- The assistant list, steps, notes and open links come from the server (`server/src/agents/assistants.ts`, `GET /api/agents/assistants`, `PUT /api/agents/assistants/preferred`), so a vendor's menu change is a server edit. Check them against each vendor's current settings when you run the three-client matrix. Open links must be https; the app refuses others.
- **Draft history:** fully applied drafts leave the review banner; open and partially applied drafts remain. Choose **Itinerary drafts** from the menu to browse available past drafts, including discarded and superseded ones. Open a draft to use **Undo the last apply** (subject to the existing conflict checks). Closed drafts remain subject to the normal retention policy.
- Not the on-device guide assistant (`AssistantChat`), which answers how-to questions about the app.

## Connect a client

Use the public MCP URL `https://wander-bunnies.com/mcp`. The client discovers the rest from `/.well-known/oauth-protected-resource/mcp`.

- **MCP Inspector:** `npx @modelcontextprotocol/inspector`, transport **Streamable HTTP**, URL as above, then **Open Auth Settings → Quick OAuth Flow**.
- **Claude (claude.ai and Desktop):** Settings → Connectors → Add custom connector, paste the URL.
- **ChatGPT:** Settings → Connectors → Developer mode → create a connector with the URL; choose OAuth. ChatGPT registers itself by dynamic client registration.
- **Gemini:** add the URL as a remote MCP server in the Gemini app or CLI that supports OAuth.

### New permissions on an existing connection

An assistant asks for permissions once, when it connects, and then only refreshes its token. Turning on a feature later therefore changes nothing for it, even in a new chat: `tools/list` still answers for the old permissions. Gemini did exactly this on December 28, 2026.

For the two trip blog photo permissions the traveler can fix that without reconnecting: **Account → Preferences → Connected apps and agents**, tick **Add photos to trip blogs** (or **See your blog photos and suggest captions**), then start a new chat. It is `PATCH /api/agents/grants/:id/permissions`, limited to `SWITCHABLE_SCOPES` in `scopes.ts`. For these the saved grant decides, not the scopes in the token, so unticking stops access on the next call. Each change is in the audit log (`AGENT_GRANT_CHANGED`). Every other permission still needs a reconnect.

Until then the assistant sees `get_trip_blog_coverage`, which answers `INSUFFICIENT_SCOPE` with these steps.

### Input rules

Assistants read each tool's input rules as JSON Schema, and some support only part of it. On December 28, 2026 Gemini stopped offering WanderBunnies right after it fetched a tool list with `exclusiveMinimum` and the `date` and `uri` formats in it. That they were the cause is not confirmed, but no tool uses them now, and `mcpPhotoUploads.test.ts` fails on any rule not already seen to work. Use `calendarDay` (`mcp/access.ts`) for dates and `.min(1)` instead of `.positive()`.

### Assistants that can't send photo files

Some assistants can search a person's Google Photos but get only descriptions, not files or links, so they have nothing to upload. `get_trip_blog_coverage` returns `addPhotosUrl` (`/app/trips/{id}/photos`) for them to pass on. It opens the trip blog with the Google Photos picker, or the ordinary photo picker if Google Photos is not set up. The traveler chooses the photos and each goes to the day it was taken.

In each case the browser opens the consent page: sign in, read the (unverified) client name, pick trips, **Allow**.

## Directory listings

How WanderBunnies meets the rules of the Claude, ChatGPT and Google app directories. The steps to submit are in the [punch list](operations/ai-launch-punch-list.md#7-official-listings).

- **Domain proofs.** `/.well-known/openai-apps-challenge` serves `OPENAI_APPS_CHALLENGE_TOKEN` as plain text, and `/.well-known/google-connected-apps` serves `GOOGLE_CONNECTED_APPS_VERIFICATION_JSON`. Both work while `agent_mcp_server` is off, and answer 404 when unset.
- **Tool labels.** Every tool sets `readOnlyHint`, `destructiveHint` and `openWorldHint`. `destructiveHint` is true for tools that replace, remove or cannot take back something, even in a draft: `propose_itinerary`, `revise_itinerary`, `propose_trip_changes`, `apply_draft`. Assistants may ask the person before those. Tool text names no other product. `directoryReadiness.test.ts` checks this.
- **Google.** Choose **Pre-registered** for OAuth in the Connected Console and add the client to `AGENT_STATIC_CLIENTS_JSON` with a secret, the exact redirect addresses the console shows (no wildcards) and `"rotate_refresh_token": false`.
- **Behind a load balancer.** On the `api.` domain, a Google load balancer adds its own address after the caller's, so every traveler would share one rate limit. Set `AGENT_PROXY_HOPS=2` once the sign-in address points at the balancer.
- **After approval.** Set `ASSISTANT_LISTING_URLS_JSON`. The app then shows a **Connect in …** button instead of the custom-connector steps. Only pages on the vendor's own site are accepted.
- **Public guide:** `https://wander-bunnies.com/ai-assistants.html` (`app/public/ai-assistants.html`).

## Operating it

- Everything still to do by hand before launch is in the [AI launch punch list](operations/ai-launch-punch-list.md).
- Switch on with the checklist in the [feature activation guide](operations/feature-activation.md); test through the public Hosting URL ([rollout testing](operations/rollout-testing.md)).
- Roll back by turning `agent_mcp_server` off. Grants and records stay stored; nothing is deleted.
- Grant enumeration exhausts bounded pages in both adapters, including revoked history, so older active connections remain manageable and are included in replacement, export and erasure. Re-consent completes only after earlier grants for that client/resource have been revoked; a failed attempt issues no authorization result and can be retried.
- Revoked grant records (identifiers, scopes, selected trips and timestamps) and their direct-apply approvals are deleted 30 days after revocation for bounded security troubleshooting. This runs in the existing retention scheduler even while assistant features are off. Postgres index migration: `20261220_agent_grant_retention.sql`; Firestore uses its single-field `revokedAt` index.
- Expired OAuth records and unused dynamically registered OAuth clients (no active grants, older than 90 days) are pruned by the daily retention tick (`unusedOAuthClientsPruned`). Grant creation, revocation and refresh-token reuse are written to the audit log (`AGENT_GRANT_CREATED`, `AGENT_GRANT_REVOKED`, `AGENT_REFRESH_REUSE_DETECTED`); the audit entries carry grant and client ids, never tokens.
- Account deletion revokes every grant and token and deletes the grant records, share requests and A2A tasks. The data export lists connected assistants (with verified status and callback host, without credentials), share requests and A2A tasks.
- Rotating `AUTH_SECRET` invalidates the OAuth signing and cookie keys (it already invalidates sessions); assistants reconnect.
- Tokens, authorization codes, prompts and tool payloads are never logged; request logs omit query strings.
- Behind a load balancer, `AGENT_PROXY_HOPS` also scopes the pre-auth per-IP rate limits on `/mcp` (`MCP_IP_PER_MINUTE_LIMIT`) and `/a2a` (`A2A_IP_PER_MINUTE_LIMIT`).

## Tests

`server/__tests__/agents/mcpAuth.test.ts` (flow and adversarial cases), `mcpRead.test.ts` (the pinned SDK client against the real endpoint), `tripContextDto.test.ts` (a fixture full of secrets), `mcpWrites.test.ts` (draft tools, privacy, forks, notifications, estimates, rate limit), `createTripViaAgent.test.ts` (the creation boundary) `itineraryPatch.test.ts`, `tripChanges.test.ts` (new dates and destinations), `directApply.test.ts` (delegation boundary), `shareRequests.test.ts` (nothing sent before owner approval) and `a2aServer.test.ts` (the Agent Card, resource-bound tokens, the four skills, the pinned SDK client, grant and trip isolation, read-time cost filtering). Run them on both stores: `npm --prefix server test -- <file>` and `npm --prefix server run test:firestore -- <files>`. `assistantSetup.test.ts` (the setup endpoints and the saved choice) and `directoryReadiness.test.ts` (what the app directories check). App: `app/tests/oauthConsent.test.tsx`, `agentAccess.test.tsx`, `assistantSetup.test.tsx`.

## Security review

The plan requires a recorded review of the persistence, authorization server and authentication code before the flag is switched on in production.

The review below was done by Claude, an AI that also wrote part of this code. It is not an independent review: **a person should confirm the high-severity fix and accept the remaining risks before the flag goes on.**

| Area | Files | Reviewer | Date | Result |
|---|---|---|---|---|
| OAuth persistence | `server/src/agents/store/*AgentAuthStore.ts`, migration `20261211_agent_oauth.sql`, `firestore.rules` | Claude (AI) | 2026-12-19 | Passed; see accepted risks 1 and 2 |
| Authorization server and consent | `server/src/agents/auth/provider.ts`, `consentService.ts`, `oidcAdapter.ts`, `server/src/agents/mount.ts` | Claude (AI) | 2026-12-19 | Passed after fixing findings 1, 3 and 5 |
| Bearer authentication | `server/src/agents/auth/authenticateAgent.ts`, `server/src/agents/mcp/` | Claude (AI) | 2026-12-19 | Passed after fixing finding 2 |
| Write tools, trip creation and trip changes | `server/src/agents/mcp/tools/drafts.ts`, `trips.ts`, `server/src/agents/core/agentTripService.ts`, `itineraryPatch.ts`, `agentOperations.ts`, `itineraryDraftService.ts` (trip changes) | Claude (AI) | 2026-12-19 | Passed after fixing findings 2 and 4 |
| A2A endpoint and task store | `server/src/agents/a2a/`, `core/agentOperations.ts`, `store/*AgentAuthStore.ts` (tasks), migration `20261214_a2a_tasks.sql` | Claude (AI) | 2026-12-19 | Passed after limiting the page size of task lists |
| Delegated apply and sharing | `server/src/agents/mcp/tools/delegation.ts`, `core/agentDelegationService.ts`, `core/agentShareService.ts`, `routes/agentRoutes.ts` | Claude (AI) | 2026-12-19 | Passed after fixing finding 6 |

### Findings fixed

| # | Severity | Finding | Fix and test |
|---|---|---|---|
| 1 | High | **Account takeover.** The address that receives the one-time approval code was built from the request's `X-Forwarded-Host`. An attacker could start a sign-in with a forged host and send the link to a traveler; pressing Allow would deliver the code to the attacker, who could then finish the sign-in as that traveler. | The OAuth server only ever sees the configured issuer as its host (`mount.ts`), and the return address is built from the issuer (`consentService.ts`). `mcpAuth.test.ts` sends the forged header; it failed before the fix. |
| 2 | Medium | An assistant reading a draft received the confirmation numbers in it, including one saved by another traveler's assistant in a shared draft. | Always removed; a replacement draft that leaves one out keeps the saved one (`mcpWrites.test.ts`). |
| 3 | Low | The consent page said "It cannot change your trips" even when the request allowed creating trips or applying drafts, and did not say that an assistant could share its own draft (since 2026-12-20 it cannot). | The text follows the requested scopes (`oauthConsent.test.tsx`). |
| 4 | Low | `update_item` accepted built-in object names such as `__proto__`. Not exploitable: the input schema already drops it. | Refused in `itineraryPatch.ts` as well. |
| 5 | Low | Another site could show the consent page in a frame and trick a person into pressing Allow. | `X-Frame-Options` and `frame-ancestors` in Hosting, `X-Frame-Options` from the server. Takes effect on the next deploy. |
| 6 | Low | A second approval of a share request arriving while the first was still running could send the invitations twice. | Refused for five minutes, then allowed so an approval that stopped halfway can be finished (`shareRequests.test.ts`). |

Also checked by test: no other spelling of the resume address skips the approval code.

### Changes after the review (2026-12-20, not yet reviewed by a person)

| Change | Where |
|---|---|
| Only a person can share a draft, and assistants cannot write to a shared one. | `itineraryDraftService.ts`, `agentOperations.ts`, `mcpWrites.test.ts` |
| A password change ends all earlier sessions (`sessions_valid_after` on the user, checked on every request and socket connection), returns a new one to the device that made the change, and disconnects assistants unless the person unticks the box. Resetting a forgotten password by email also ends all sessions and always disconnects assistants. | `auth.ts`, `accountRoutes.ts`, `agentGrantLifecycle.test.ts` |
| The account owner gets an email when an assistant is connected. Notification preferences do not apply, and a mail failure never blocks the connection. | `consentService.ts`, `mailer.ts` |
| Every traveler sees which assistants are connected to a trip, on the trip overview and on **Assistants on this trip**. | `agentDelegationService.ts`, `directApply.test.ts` |
| The daily deletion can be started by Cloud Scheduler: `POST /api/internal/ingestion/retention/run`. | `internalIngestionWorkerRoutes.ts` |

### Accepted risks

1. Anyone can register a client (limited to 120 a minute per address, because assistants register from shared servers). A client can do nothing without a traveler's approval, and unused registrations with no active grants are pruned after 90 days by the daily retention tick.
2. Session rows keep their own id in readable form, because the library needs it. They are only readable with database access.
3. A client's name is whatever it claims. A traveler can still be tricked into approving a hostile client, so the consent page shows "Unverified" and the site it returns to. Only a client served from and returning to the vendor's own site, or one the operator registered with a secret, shows "Verified" (`server/src/agents/auth/knownClients.ts`).
4. Changing a password disconnects assistants only if the box in the form stays ticked (it is by default). A first password set by someone who signs in with Google or Apple ends nothing.
5. `create_trip` is capped at 10 creations per hour per person (`AGENT_CREATE_TRIP_PER_HOUR_LIMIT`) in addition to the general 60 calls a minute and the plan's active-trip limit; in-process serialization prevents same-instance races on the active-trip limit, while cross-instance races remain possible on Cloud Run.

Not covered: the live configuration, Google Cloud permissions, real assistants, and penetration testing from outside.

Points worth the reviewer's attention: ids are SHA-256 hashed before storage; single use of codes and refresh tokens is a compare-and-swap in both stores; consent resumes only with a one-time approval code **and** the browser that started the request; an A2A follow-up on a waiting task builds on the revision that task last returned, so it can replace the draft the task made but never a revision people have edited since; the `/api/*` middleware rejects agent tokens (they are not JWTs) and `/mcp` rejects session tokens; a client's own name and logo are never trusted.

## Compatibility results

Not yet run. The automated suite uses the pinned SDK client; the real clients need accounts and a staging deployment.

| Client | Version / date | Connects | Reads a trip | Disconnect works | Notes |
|---|---|---|---|---|---|
| MCP Inspector | | | | | |
| Claude (Desktop) | | | | | |
| Claude (claude.ai) | | | | | |
| ChatGPT | | | | | |
| Gemini | | | | | |
