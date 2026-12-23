# Feature activation guide

[README](../../README.md) · [Manual administration](manual-administration.md) · [Rollout testing](rollout-testing.md) · [Flag inventory](../feature-flag-inventory.md) · [Gap-closing status](../implementation_plans/implementation-plan-gap-closing.md#status-at-a-glance-2026-11-06)

Use this guide to turn on a feature that is built but switched off. It lists what each feature needs before you enable it, which flags to turn on (in order), how to check it works, and how to turn it back off. Reviewed against source on 2026-11-08. Production runs on **Firestore**; every step below assumes that.

Nothing here has been switched on in production by writing this guide. Check the live value of each flag in Admin → Feature Flags before you start.

## How to turn on any feature

1. **Read its row below** and do every "before you enable" item. Missing secrets or schedulers make the feature fail quietly or hide its controls.
2. **Deploy Firestore indexes** if anything changed in `firestore.indexes.json`: `.\scripts\deploy-firestore-indexes.ps1` (or `.sh`). Wait until Firebase shows them as built.
3. **Test in the isolated test environment first** ([rollout testing](rollout-testing.md)).
4. **In production, start with a cohort** when the flag supports one (marked **cohort** below). Use the [cohort procedure](manual-administration.md#limit-a-feature-to-a-cohort): add yourself and one ordinary test account, with an owner and a retirement date.
5. **Turn the flags on in the order listed.** Give a reason each time; it goes to the audit log. Wait 60 seconds for the cache, then reload the app.
6. **Check it works** using the "Check" column, as the cohort user **and** as a user outside the cohort, who must not see it.
7. **Widen the cohort, then remove it** (cohort `null` means everyone once the flag is on). Watch errors, cost and support reports between steps.
8. **Record the result** in the [release evidence](rollout-testing.md#release-evidence). For gap-closing features, also record it in the evidence packet (`npm run evidence:gap`, see [the evidence runbook](gap-closing-evidence.md)).

**To roll back:** turn the flag off (or empty its cohort) with a reason, wait 60 seconds and reload. Rollback never deletes data. Lists, manual entry, upload and saved copies keep working.

Admins don't bypass flags, so an admin account sees exactly what the flag allows. Use an ordinary account to check tier limits.

## Recommended order

Low-risk, read-only features first; features that write to shared trips last:

1. Web day map → Nearby and Add to day → Day order → Trips like this
2. Notification inbox → email and push delivery → deadline and digest reminders → Activity recap
3. Offline trip bundle
4. Structured import → forwarded mailbox → receiver trust → automatic adding
5. Native map, once a new native build has passed device checks

## Planning, maps and discovery

| Feature | Before you enable | Flags, in order | Check | Details |
|---|---|---|---|---|
| **Web day map** | Hosting CSP allows `https://tiles.openfreemap.org` (already in `firebase.json`) | `planning_web_map` (**cohort**) | Open a day → **Show map**: pins match the list; selecting a row highlights its pin; with tiles blocked, the list still shows "Map unavailable" | [Maps](gap-closing-maps.md) |
| **Nearby and Add to day** | None | `planning_nearby` (**cohort**) | Open a day → **Nearby** → **Add to [day]** once; a double tap creates one activity; **Undo** removes it | [P1](gap-closing-p1.md) |
| **Day order** | None | `planning_day_order` (**cohort**), then optionally `planning_optimize_order` | Move up/down and drag persist after reload; editing the same day in two sessions shows a conflict instead of overwriting; Optimize shows a preview and Undo | [Day order](gap-closing-day-order-inspiration.md) |
| **Blog follows and public profiles** | Privacy notice published with the "Blog follows and your public profile" entry; the step 1 Reports queue is being reviewed; no account has the username `people` (now reserved) | `blog_following` (fail-closed) | Sign in as someone on a public trip blog: `/people/{username}` shows only public trips with public posts; Follow, then Account → Privacy lists the follow; the follow gives no access to the trip; the person followed gets one "new blog follower" update; **Block** in their followers list removes the follow. For new-post alerts, also turn on `notifications_in_app` and `planning_notifications` (see [Notifications](#notifications)) and, for phones, `notifications_push`; then turn on **Notify me about new posts**, post publicly, and check that one alert arrives within about 15 minutes. Postgres only: migration `20270101_blog_follow_post_alerts.sql` applied | [Social plan, step 3](../social-feed-and-stories-plan.md#step-3-follow-public-blogs-with-a-simple-profile-page) |
| **Audience lists on blog posts** | Postgres only: migration `20261225_audience_lists.sql` applied. Privacy notice published with the "Audience lists" entry | `blog_audience_lists` (fail-closed) | With two Trip Followers on one trip: make a list in Account → Privacy with one of them, post a note to it, and check that only that follower and the travelers see it and its comments; delete the list and check that the post is travelers-only | [Social plan, step 4](../social-feed-and-stories-plan.md#step-4-named-audiences) |
| **Home feed** | `firestore.indexes.json` deployed and its four `home_feed` indexes finished building. Postgres only: migrations `20261226_home_feed.sql` and `20261229_social_visibility.sql` applied. Backfill run once after the deploy: `npx tsx scripts/backfill-feed-activity.ts` in `server/` for a dry run, then again with `--apply`. The hourly blog worker has run since the deploy, which fills in who travels on each public blog | `home_feed` (fail-closed). `blog_following` adds cards from people a person follows | With a traveler, a Trip Follower and a blog follower: Home → Feed shows the traveler every day, the Trip Follower no travelers-only post, and the blog follower only public posts, opening the public page. A joint card's **More** menu lists each contributor, and blocking one leaves the other's posts. Watch reads against [the measured numbers](#home-feed-and-stories-firestore-reads) | [Social plan, step 5](../social-feed-and-stories-plan.md#step-5-home-feed) |
| **Save to my trip** | `firestore.indexes.json` deployed and its `saved_places` index finished building. Postgres only: migration `20261227_saved_places.sql` applied. Privacy notice published with the "Saved places" entry | `save_to_trip` (fail-closed) | On a trip blog with an itinerary place: a Trip Follower and a signed-in reader of the public page each see **Save to my trip**; the place arrives in their trip as Proposed, with no day, cost, notes or booking details; Saved places shows on the Account page | [Social plan, step 6](../social-feed-and-stories-plan.md#step-6-save-to-my-trip) |
| **Photo Stories** | `home_feed` on. `firestore.indexes.json` deployed and its two `stories` indexes finished building. Postgres only: migrations `20261228_trip_stories.sql` and `20261229_social_visibility.sql` applied. Privacy notice published with the "Stories" entries. The hourly call to `/api/internal/blog/blog-visibility` is running: it deletes expired photos. The Reports queue is reviewed daily, because a Story is gone after 24 hours (copies its author added to the blog can still be hidden) | `trip_stories` (fail-closed). `blog_following` adds public Stories from people a person follows | Post one Story for travelers and one for everyone: a Trip Follower sees only the second, a blog follower sees it only while the trip's blog is public, and its **More** menu opens the public page, never the trip. React, report and hide one from Admin → Reports. After 24 hours it is gone from the row, and within the next hour its photos are gone from storage | [Social plan, step 7](../social-feed-and-stories-plan.md#step-7-photo-only-stories) |
| **AI Draft for the trip blog** (one press drafts an entry for each past day from photos and Completed activities) | `ANTHROPIC_API_KEY` set, or another provider with `AI_BLOG_DRAFT_PROVIDER` and `AI_BLOG_DRAFT_MODEL` (the model must read pictures and have a price in `api-limits.yaml`); without a key the button stays hidden. `monthlyBudgetUsd` under `blogAiDraft` in `api-limits.yaml` agreed. `INGESTION_WORKER_SHARED_SECRET` set, and a Cloud Scheduler job for `POST /api/internal/blog/ai-drafts` every 5 minutes, which carries on a run after a restart (deploying does not create the job). The provider's terms on training and retention for photos checked. Privacy notice 3.8 published: check `/privacy` shows it **before** turning the flag on. Postgres only: migration `20270102_blog_ai_drafts.sql` applied. Firestore: `firestore.rules` and `firestore.indexes.json` (`blog_photo_locations` cleanup index) deployed | `trip_blog_ai_drafts` (fail-closed, **cohort**), with `trip_blog` on | On a finished trip with photos: **AI Draft** asks permission once, then shows progress and one draft per day; leave the page and return, and it carries on; a second press adds nothing; **Post** shows the entry to travelers only unless you choose otherwise; a Trip Follower never sees a draft. Compare each named place with the photos. Watch spending for `BLOG_AI_DRAFT` in Admin | [AI Draft plan](../implementation_plans/ai-draft-trip-blog-plan.md) |
| **Trips like this** | Some public blogs with activity sharing turned on | `planning_trip_inspiration` (**cohort**) | Overview day details shows matching public trips; copied activities credit the source; private activities never appear | [Day order and inspiration](gap-closing-day-order-inspiration.md) |
| **Find locations** (geocode an item's own address) | `GEOAPIFY_API_KEY` in the server environment | `planning_locate_items` (seeded **on**) | Lodging/activity → Find location stores coordinates and attribution; without a key the button is hidden | [Maps](gap-closing-maps.md#find-locations-geoapify-2026-10-21) |
| **Native map (MapLibre)** | A new EAS build with `NATIVE_MAP_RENDERER=1`, passing [named-device checks](gap-closing-maps.md#native-renderer) | `planning_native_map` | On the new build the map draws on device; older builds keep the list or Google view | [Maps](gap-closing-maps.md#native-renderer) |
| **Native Google day map** (stopgap for old builds) | Server-only `GOOGLE_STATIC_MAPS_API_KEY` restricted to Maps Static | `trip_day_map` | Day map image loads; monthly cap and daily per-user caps hold | [Maps](gap-closing-maps.md) |
| **Optional geocoding** (public catalog places only) | Reviewed endpoint and policy settings ([maps record](gap-closing-maps.md#optional-public-poi-geocoding)), `server/migrations/20261020_add_geocoding_state.sql` on Postgres only, and a scheduler for `POST /api/internal/blog/geocoding` with `X-Ingestion-Worker-Secret`. Without the endpoint config nothing is looked up | `planning_geocoding` (seeded **on** since 2026-11-08; missing row = off. An existing database row keeps its value, so check it in Admin) | `GET /api/internal/blog/geocoding` shows pending/ready/dead counts; a catalog place without coordinates gains them; private addresses are never sent | [Maps](gap-closing-maps.md#optional-public-poi-geocoding) |
| **Legacy blog map images** | **Keep off** (stores Google images) | `trip_blog_day_map_render` must be **off** | Confirm the live value is off | Gap-closing §1 |

### Home feed and Stories: Firestore reads

Measured December 22, 2026 on the Firestore emulator with `server/scripts/measure-feed-reads.ts`. A query that returns nothing counts as one read. These are not a bill: compare them with real usage during the limited rollout.

Accounts: **typical** follows 3 trips and 10 people; **at the limits** follows 60 active trips and 300 people; **mostly hidden** has 60 recent days, 50 of them hidden from the viewer.

| Account | Request | Before | After | Trips and follows | Days | Posts and photos | Public-blog checks | Reactions and comments | Names | Stories | Other |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Typical | First page | 215 | **200** | 39 | 21 | 40 | 10 | 58 | 11 | 0 | 21 |
| Typical | First page, cached | 180 | **164** | 35 | 0 | 40 | 10 | 58 | 11 | 0 | 10 |
| Typical | Show earlier days | 157 | **159** | 27 | 21 | 40 | 5 | 60 | 1 | 0 | 5 |
| Typical | Stories row | 62 | **55** | 30 | 0 | 0 | 6 | 1 | 5 | 2 | 11 |
| Typical | Profile page | 46 | **37** | 11 | 3 | 4 | 7 | 0 | 7 | 0 | 5 |
| At the limits | First page | 821 | **823** | 606 | 40 | 40 | 71 | 60 | 1 | 0 | 5 |
| At the limits | First page, cached | 777 | **779** | 602 | 0 | 40 | 71 | 60 | 1 | 0 | 5 |
| At the limits | Show earlier days | 815 | **818** | 602 | 39 | 40 | 71 | 60 | 1 | 0 | 5 |
| At the limits | Stories row | 603 | **596** | 551 | 0 | 0 | 9 | 2 | 7 | 14 | 13 |
| At the limits | Profile page | 43 | **34** | 8 | 3 | 4 | 7 | 0 | 7 | 0 | 5 |
| Mostly hidden | First page | 285 | **283** | 39 | 63 | 120 | 10 | 28 | 11 | 0 | 12 |
| Mostly hidden | First page, cached | 260 | **258** | 35 | 42 | 120 | 10 | 28 | 11 | 0 | 12 |
| Mostly hidden | Show earlier days | 55 | **45** | 27 | 2 | 2 | 5 | 3 | 1 | 0 | 5 |
| Mostly hidden | Stories row | 87 | **80** | 36 | 0 | 0 | 12 | 3 | 9 | 4 | 16 |
| Mostly hidden | Profile page | 43 | **34** | 8 | 3 | 4 | 7 | 0 | 7 | 0 | 5 |

The columns after **After** break that number down. "Before" is the code of commit `5d4c8358`. It also asked for a fresh first page on every open; the app now uses the cached one except after **Refresh**, posting or blocking.

**When to act:** if `DATABASE_READ_UNIT` under `TRIP_BLOG_SOCIAL_STORAGE` passes **250,000 in a day**, halve `maxActiveTrips` (60 → 30) under `caching.homeFeed` in `api-limits.yaml`. If it stays above, halve `activeWindowDays` (30 → 15). That is half of the shared daily limit of 500,000. At the limit, the feed and the Stories row stop loading for everyone until the window moves on. This counter holds the reads *reserved*, which are higher than the reads made.

**Switch-on order for the followers' date.** Following it means no post is missed:

1. Deploy `firestore.indexes.json` and wait until `blog_days (tripId, followersActivityAt)` has finished building. Do this **before** the code: without the index, removing the newest post of a trip can't update that trip's dates.
2. Deploy the code, with `useFollowersActivity: 0`.
3. In `server/`, run `npx tsx scripts/backfill-feed-activity.ts` as a dry run, then again with `--apply`.
4. Set `useFollowersActivity: 1` and deploy again.

To go back, set it to 0. Postgres only: `20261229_social_visibility.rollback.sql` removes the columns.

## Notifications

| Feature | Before you enable | Flags, in order | Check | Details |
|---|---|---|---|---|
| **Inbox** | Deploy Firestore indexes. Run `server/scripts/backfill-planning-notifications.ts` (dry run first, then `--apply`). Schedule `POST /api/internal/ingestion/notifications/run` once a minute with header `X-Ingestion-Worker-Secret` (`INGESTION_WORKER_SHARED_SECRET`), and alert on non-2xx | `notifications_outbox_enabled` (seeded on), then `notifications_in_app` (**cohort**) | The bell shows an unread count; opening an item deep-links to the right trip; reconnecting catches up on missed items | [P1](gap-closing-p1.md) |
| **Email delivery** | SMTP configured | `notifications_email` (seeded on, **cohort**) | Web users get the email fallback; quiet hours delay it | [P1](gap-closing-p1.md) |
| **Mobile push** | A native build with push registration (EAS `projectId` in `expo.config.shared.cjs`) | `notifications_push` (**cohort**) | Lock-screen text is generic; tapping opens the item; denied permission leaves the inbox working | Gap-closing §4 |
| **Deadline and digest reminders** | The scheduler above is running | `planning_notifications` | A lodging `refund_by` or activity free-cancellation date 48 hours ahead creates one reminder; the daily summary arrives at the chosen local time | [Completion audit](gap-closing-remaining.md) |
| **Activity recap** | Inbox enabled | `activity_recap` | A completed activity prompts one dismissible recap; nothing is published automatically | Gap-closing §4 |
| **Web push** | Not built | `notifications_web_push` must stay **off** | — | — |

## Offline

| Feature | Before you enable | Flags, in order | Check | Details |
|---|---|---|---|---|
| **Trip bundle** (saved trips) | None | `trip_bundle` (**cohort**) | **Save for offline** shows progress and size; a failed download keeps the previous copy; a revoked member never receives data | [P1](gap-closing-p1.md) |
| **Native encrypted storage** | On by default in builds (`NATIVE_ENCRYPTED_STORAGE` not `0`). Ship only a build that passed the [device gate](gap-closing-native-storage.md) | Build setting, not a flag | Kill, relaunch, reinstall and key loss behave as the runbook says | [Native storage](gap-closing-native-storage.md) |
| **Offline expenses** | Bundle working | None (part of the expense flow) | Add an expense offline → "Saved on this device"; reconnect → one expense, no duplicate | Gap-closing §5 |
| **Web app shell** | On in production web builds | Build with `EXPO_PUBLIC_DISABLE_OFFLINE_SHELL=1` to turn it off | Reload offline opens the app; a new deploy replaces the cached build | Gap-closing §5.4 |

## Imports

Enable these strictly in order; each step depends on the one before.

| Feature | Before you enable | Flags, in order | Check | Details |
|---|---|---|---|---|
| **Manual upload** | Scanner configured (below) for production | `feature_ingest_manual_upload` (seeded on) | Upload a synthetic confirmation → review → assign to a test trip | [Ingestion rollout](../ingestion-rollout.md) |
| **Structured import** (ICS, JSON-LD) | None | `planning_structured_import` (**cohort**) | An `.ics` attachment imports with no model call (check Admin → Ingestion Ops) | [P1](gap-closing-p1.md) |
| **Forwarded mailbox** | Inbound subdomain MX for `INGESTION_ALIAS_DOMAIN`; `MAILGUN_WEBHOOK_SIGNING_KEY`; strong `INGESTION_ENCRYPTION_SECRET`; private scanner with `INGESTION_VIRUS_SCAN_PROVIDER=clamav_http`, `INGESTION_VIRUS_SCAN_URL`, `INGESTION_VIRUS_SCAN_AUTH_TOKEN`; scheduler for `POST /api/internal/ingestion/mail-receipts/drain` with `X-Ingestion-Worker-Secret` | `feature_ingest_forwarded_mailbox` | **Send a test** shows "Test received" and creates nothing; a forwarded booking appears as a **suggestion**; rotating the address stops the old one | [P0](gap-closing-p0.md), [mailbox deployment](../ingestion-mailbox-deployment.md) |
| **Receiver trust** (verified forwarder) | A trusted gateway that signs observations; `INGESTION_RECEIVER_AUTH_SECRET`, `INGESTION_RECEIVER_AUTH_ID`, `INGESTION_RECEIVER_AUTH_POLICY_VERSION`; real Gmail/Outlook/Apple fixtures validated | `feature_ingest_receiver_auth` | A forward from a verified address is marked trusted; anything else stays a suggestion | [Receiver auth](gap-closing-receiver-auth.md) |
| **Automatic adding** | All of the above, **plus** the pilot gate: ≥99% precision over ≥200 audited assignments, zero wrong-trip (gap-closing §10.1 #7) | `planning_auto_assign` (**cohort**): admins first, then everyone | A confident match is added with "Added to … · Undo"; Undo works for 7 days; ambiguous matches still ask | [Matching and review](gap-closing-matching-review.md) |

## Itinerary drafts

To launch drafts, outside assistants and daily reviews together, work through the [AI launch punch list](ai-launch-punch-list.md).

| Feature | Before you enable | Flags, in order | Check | Details |
|---|---|---|---|---|
| **Itinerary drafts** (review before applying; paste import; built-in generator saves a draft) | Migration `server/migrations/20261210_itinerary_drafts.sql` applied (Postgres); Firestore indexes from `firestore.indexes.json` deployed and **Enabled** (the emulator does not check them); privacy notice updated for draft retention (closed drafts 90 days, dispatched events 30 days) | `itinerary_drafts` (fail-closed: a missing row means off) | Generate an itinerary → a private draft appears in the overview banner and the trip is unchanged; apply some changes → items appear as Proposed/Needs Booking with "est." values and **no** ledger expense; apply again with the same key → nothing duplicates; Undo restores the trip; share → group members get a notification; a follower sees no banner. Turning the flag off returns generation to writing the trip directly | [Draft format](../itinerary-import-export-schema.md#13-format-e--wb-itineraryv1-drafts) |
| **Outside assistants: read-only MCP** (Claude, ChatGPT and Gemini connect through OAuth and read trips they were allowed) | Node 24.9+ runtime deployed; `itinerary_drafts` on; `AGENT_ISSUER_URL` set to an origin served by Cloud Run directly (the run.app URL or an API custom domain) with the path `/oauth`, because Firebase Hosting forwards only the `__session` cookie and the authorization server needs its own cookies; `MCP_RESOURCE_URL` (normally `https://wander-bunnies.com/mcp`); Hosting rewrites for `/mcp` and `/.well-known/oauth-*` deployed (`firebase.json` and the deploy scripts); migrations `server/migrations/20261211_agent_oauth.sql` and `20261212_trip_activity_draft_types.sql` applied (Postgres); Firestore indexes deployed and **Enabled**; privacy notice 3.2 or later published; security review of the OAuth code recorded ([Phase 2 notes](../agents.md#security-review)) | `agent_mcp_server` (fail-closed; allowed in every tier) | Connect each client from the [connection guide](../agents.md#connect-a-client); consent page says **Verified** for Claude and ChatGPT when they identify themselves with their own metadata document, and **Unverified** for anything else, lists scopes and requires choosing trips; the assistant lists only the chosen trips and cannot read others; costs appear only when `costs:read` was granted; Account → Preferences → Connected apps lists the assistant and **Disconnect** makes its next call fail; a removed traveler's call fails immediately; `https://wander-bunnies.com/mcp` and `/.well-known/oauth-protected-resource/mcp` return JSON, never the app's HTML. With the `itinerary_drafts` flag on, a connection granted `itinerary:draft` saves private drafts (a traveler without that flag gets `FEATURE_DISABLED`), and with `trips:create` it creates trips only through the `trip_creation` feature and the plan's active-trip limit; the consent page states that a created trip is visible to the whole group. Turning the flag off makes `/mcp`, `/oauth/*` and the metadata return 404 and leaves existing grants stored | [Outside assistants](../agents.md) |
| **Outside assistants: trip blog photo suggestions** (an assistant reads a traveler's own blog photos and suggests captions, tags and a day cover) | The MCP row above; Postgres only: migration `server/migrations/20261231_agent_photo_suggestions.sql` applied; Firestore index for `agent_photo_suggestions` deployed and **Enabled**; the privacy notice says that connected assistants can read blog photos, captions and tags and that suggestions are kept for 7 days (covered by version 3.6 in `docs/legal/privacy-policy.md`; deploy it and check `/privacy` shows 3.6 **before** turning the flag on) | `agent_blog_photos` (fail-closed), with `agent_mcp_server` and `trip_blog` on. The permission is offered only to connections made while the flag is on, so people who connected earlier must reconnect | Connect with `blog:photos` for one trip: the assistant lists only your own ready photos in that trip, without location coordinates; a suggestion appears under **Review photo suggestions** and changes nothing until you apply it; another traveler sees no suggestion; after **Disconnect** the next call fails | [Blog photo suggestions](../agents.md#blog-photo-suggestions) |
| **Daily trip reviews** (a private draft of suggestions each day) | `trip_review_schedules` Firestore index **Enabled**; itinerary AI provider configured; `INGESTION_WORKER_SHARED_SECRET` set; a Cloud Scheduler job for `POST /api/internal/ingestion/trip-reviews/run`. Deploying does not create the job | `itinerary_drafts`, `ai_itinerary_generation` (no flag of its own) | Turn on a review for a test trip a few minutes ahead: the panel shows a last run, one private draft appears and the trip is unchanged; a dismissed idea does not come back the next day. Pausing the scheduler job stops all reviews | [Daily reviews](../daily-trip-reviews.md) |
| **Outside assistants: direct apply** (an assistant applies its own draft to a trip without a traveler reviewing it) | The MCP row above; migration `server/migrations/20261213_agent_delegation.sql` applied (Postgres); Firestore index for `agent_share_requests` deployed and **Enabled** | `agent_direct_apply` for applying, `agent_share_requests` for asking to share (both fail-closed). Each permission is offered only to connections made while its flag is on, so people who connected earlier must reconnect. Every share request still waits for the owner's in-app approval | The group owner turns on **Assistants on this trip** (`/app/trips/<id>/assistants`) and approves a connection that holds `itinerary:apply`; the assistant's `apply_draft` then adds items as Proposed or Needs Booking and the travelers are told which connection applied it. Without approval it returns a review link and changes nothing; removals, conflicts, bookings and costs always stay with people. `share_itinerary` stages a request the owner approves at `/app/trips/<id>/share-requests/<id>`; nothing is sent or published before that. Transferring ownership or removing the connecting traveler ends the approval | [Outside assistants](../agents.md) |
| **Outside agents: A2A server** (other agents use the same trips through A2A 1.0) | The MCP row above (the OAuth server is shared, so `agent_mcp_server` must be on too); Node 24 runtime; migration `server/migrations/20261214_a2a_tasks.sql` applied (Postgres); Firestore index for `a2a_tasks` deployed and **Enabled**; Hosting rewrites for `/a2a/**` and `/.well-known/agent-card.json` deployed (`firebase.json` and the deploy scripts); `A2A_RESOURCE_URL` set if it is not `<site>/a2a`; privacy notice 3.2 or later published; security review of the A2A files recorded ([Phase 5 notes](../agents.md#security-review)) | `agent_a2a_server` (fail-closed; allowed in every tier) | `curl https://<site>/.well-known/agent-card.json` returns the card (JSON, never the app's HTML), `https://<site>/a2a/schemas/itinerary-v1.json` returns a JSON Schema, and an unauthenticated `POST /a2a` answers `401` naming `/.well-known/oauth-protected-resource/a2a`. With the A2A inspector or the SDK client: connect with `resource=<site>/a2a`, send `trip-context`, `itinerary-intake` (a private draft appears for the traveler) and `share-itinerary` (a pending request, nothing sent). An MCP token is refused at `/a2a` and the reverse. Turning the flag off makes the card, the schema and `/a2a` return 404 and leaves stored tasks to expire after 30 days | [Outside assistants](../agents.md#a2a-phase-5) |
| **Outside A2A planners** (WanderBunnies calling other agents) | Not built (Phase 6 is deferred) | `agent_a2a_planners` (fail-closed) | Keep off | n/a |

## Premium and billing features

These use the `premium` master flag plus per-option settings in Admin → Billing → Premium parsing. See [feature flags: Premium and parsing options](../feature-flags.md#premium-and-parsing-options) and the [subscription checklist](../stripe-premium-subscriptions-checklist.md). Bank import (`expense_import_plaid*`) has its own [plan](../plaid-transaction-import-plan.md); its flags are fail-closed and must never block disconnect or deletion cleanup.

## Planned, not built

Hotel links ("Find a stay") will use `stays_partner_links` and `stays_provider_stay22`. They aren't in the flag file yet. See the [Stay22 integration plan](../implementation_plans/stay22-integration-plan.md).
