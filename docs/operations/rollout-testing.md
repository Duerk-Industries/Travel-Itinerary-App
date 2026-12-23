# Rollout testing checklist

[README](../../README.md) · [Test commands](../../TEST_PLAN.md) · [Manual administration](manual-administration.md) · [Deployment and rollback](../production-deployment-guide.md)

Use this for every web/API release and relevant native release. This is an operator checklist, not a record that a release passed. Mark each check PASS, FAIL or N/A with a reason. Reviewed against deployment scripts on 2026-11-08.

## 1. Identify the release path

**Pushing or merging to `main` triggers production API and Hosting deployments independently of CI.** The separate staged scripts do not prevent those automatic deployments. Decide which path you are using before merging and coordinate the two workflows. The repository does not prove the current GitHub branch protection or cloud configuration; verify those in the target environment.

Prefer the [staged test-to-production path](../production-deployment-guide.md#deploy-to-test) when collecting test evidence. It pairs a backend digest and frontend artifact in a release manifest. Native EAS/store builds are separate releases; record the supported client versions as well.

## 2. Prepare and run automated checks

- [ ] Record operator, commit SHA, change scope, environment and intended flag/cohort state.
- [ ] Confirm test service, Hosting site, database ID, storage/capture buckets, provider credentials and account data are isolated from production. Use synthetic travelers and documents.
- [ ] Review schema changes, Firestore indexes/ACL backfills, worker settings and new secrets. Identify whether rollback remains compatible with the changed data.
- [ ] Run `npm run typecheck`, relevant focused tests and `npm test`; record any excluded suites and why.
- [ ] Run `npm --prefix app run export:web`, `npm run build` and `npm run test:e2e` for web/API release confidence. Use emulator/device checks for affected adapters/native features.
- [ ] **Production runs on Firestore.** For any database change, run the affected server suites on the Firestore emulator (`npm --prefix server run test:firestore -- <suites>`). Run `npm --prefix server run test:firestore-rules` for rule changes. If `firestore.indexes.json` changed, deploy indexes with `scripts/deploy-firestore-indexes.ps1` and wait for them to build **before** the code that needs them goes live. A pg-mem pass alone isn't enough.
- [ ] Run `npm run check:legal` and `npm run check:docs:flags` if legal pages or `feature-flags.yaml` changed.
- [ ] For deployment changes, run the deploy/canary suites listed in the [test guide](../../TEST_PLAN.md) and the [dry-run commands](../production-deployment-guide.md#local-dry-runs).

## 3. Deploy to isolated test

Follow one-time setup in the [production guide](../production-deployment-guide.md#one-time-setup). From repository-root PowerShell:

```powershell
.\scripts\current-state.ps1
.\scripts\deploy-test.ps1
```

Use `-Reseed` only if intentionally recreating synthetic fixtures. Keep the resulting `release-manifest-*.json` and matching `release-test-evidence-*.json` from `dist/release` or workflow artifacts. Use the exact pair for promotion; do not select an unrelated latest file. Bash counterparts are documented in the production guide.

The script's smoke check only calls `/api/healthz` and expects 200. Outside E2E the server may report liveness before initialization has completed. Run the functional checks below after startup and inspect errors even if the smoke script passed.

## 4. Manual functional checks in test

Use at least an admin, an ordinary Free account and a Premium account. Use two browser sessions for collaboration. Test at desktop and phone widths; use an actual device for affected native capabilities.

| Action | Expected result / evidence |
|---|---|
| Load the app, sign in, reload, sign out and sign in again | Correct environment/API origin; session survives reload; sign-out removes access; OAuth/deep links work if changed |
| Create a disposable trip with two travelers; switch to another trip and return | Correct trip and member roster each time; no stale data from the previous trip |
| Open a new and an existing activity from both Overview and Activities | Participant names appear; toggle participants, choose one payer, save/reopen; selections persist and appear consistently in costs/details |
| Refresh the roster with a simulated network failure in local test, then retry | Existing names remain on transient refresh failure; later success restores loading; an old trip's response cannot clear the current roster |
| Add/edit lodging, transfer, car rental and an expense | Dates, status and references persist; participant/payer and expense totals remain consistent; invalid input produces a useful error |
| Edit a shared trip in session A and observe/reload session B | Authorized members see the update; unrelated accounts cannot read or mutate it |
| Exercise flags and tier limits using ordinary users | Target access matches recorded settings; disabled/excluded access is denied by the API without writes; admin does not bypass flags |
| Open Admin as admin and as ordinary user | Admin sections load for admin; ordinary user cannot call protected admin APIs |
| Change and restore one test flag/tier with a reason | Correct runtime behavior after cache expiry (up to 60 seconds for flags); audit log contains actor, target and change |
| At phone width, open keyboard and long selectors | Modal remains usable; participants/payer can be selected; Save/Cancel remain reachable without occlusion |
| Check logs, metrics and browser errors | No new startup, permission, asset, worker or failed-save errors; record baseline and observation period |

Run additional feature checks only when enabled or affected; mark N/A explicitly:

- **AI:** submit one controlled itinerary request, wait for completion, inspect selected provider/model and usage; test failure/retry/idempotency where changed.
- **Imports:** synthetic upload → review → assign to disposable trip → reopen item; replay for duplicates; verify disabled intake and worker authentication. Use the [ingestion runbook](../ingestion-rollout.md).
- **Billing:** use the test provider environment, verify signed webhook and resulting tier; use the [subscription checklist](../stripe-premium-subscriptions-checklist.md).
- **Blog/notifications/storage:** verify visibility, authoring, upload and recipients; use [blog enablement](../trip-blog-enablement-runbook.md) and applicable operations guides.
- **Analytics/privacy:** verify consent, kill switches and release evidence using the [analytics runbook](../analytics-runbook.md) and [manual follow-ups](../analytics-manual-followups.md).
- **Native:** installed supported builds must still sign in, edit/save, open deep links and handle keyboard/storage/notification flows. Web/API rollback cannot undo a distributed store binary.

### Turning on a built feature

A release that only changes a flag still needs testing. Turning on a feature that is switched off is its own rollout:

1. Do the feature's "before you enable" items in the [feature activation guide](feature-activation.md), in test first.
2. In production, enable it for a cohort (yourself plus an ordinary account), run its "Check" column as a listed **and** an unlisted user, then widen.
3. For gap-closing features (maps, discovery, imports, notifications, offline), record device, deployment, accessibility, performance and import-quality evidence in a packet:

   ```powershell
   npm run evidence:gap -- init .artifacts/gap-release/packet.json staging
   npm run evidence:gap -- check .artifacts/gap-release/packet.json staging
   ```

   Every check starts pending, so the first `check` fails by design. See the [evidence runbook](gap-closing-evidence.md) for what each check needs.

### Social feed and Stories

Do these on one build, with `user_blocking`, `content_reports`, `blog_following`, `blog_audience_lists`, `home_feed` and `trip_stories` on. A check skipped because a flag is off doesn't count. Results so far are from a developer's computer on December 22, 2026, on uncommitted code, so repeat the automated ones in CI on the release commit.

| Check | Result |
|---|---|
| Type-checks, full server suite (pg-mem) and app suite | Pass |
| Server blog, feed, Story, notification and itinerary suites on the Firestore emulator; security rules | Pass |
| Browser: `home-feed`, `stories`, `blog-photo-engagement`. Includes reporting and blocking from a joint card, an empty page that still offers **Show earlier days**, access removed while scrolling, a Story expiring while paused, and returning to the same day after signing in | Pass, with stand-in photos |
| Real photo storage on a test deployment: post a Story; the photo has no location data; its link stops within an hour and at expiry; a raw HEIC sent to the API is refused | **Not done** |
| iPhone and Android: HEIC, JPEG and PNG photos; lose the connection during an upload and try again; hold to pause; go forward and back; return after a Story expires; block someone | **Not done** |
| Clean-up on the test deployment: run the hourly job twice, and once with `trip_stories` off. Storage is given back, and an admin can still hide a kept photo after 24 hours | **Not done** (covered by server tests only) |
| Switching off: within 60 seconds of turning off `home_feed` and `trip_stories`, requests are refused, and after a reload the buttons are gone | **Not done** (covered by server tests only) |
| Limited rollout: reads per request against [the measured numbers](feature-activation.md#home-feed-and-stories-firestore-reads) | **Not done** |

During the limited rollout, watch these log lines: `[home-feed] held day overflow` (a day may be out of order), `[home-feed] empty page with continuation`, `[home-feed] repaired activity drift` (a missed update; should be rare), `[home-feed] could not read day`, and `[notification-outbox] delivery suppressed`.

### Trip blog photos

Automated tests use stand-in photos and a fake file system, so these need a person, an installed build, and a deployment with real cloud storage. Use one iPhone and one Android phone, a trip with two travelers and a Trip Follower, and a published blog. Write the date, build and phone in the result.

| Check | iPhone | Android |
|---|---|---|
| **Upload.** Add one HEIC, one JPEG and one PNG from the library. Each appears on the day it was taken, the right way up | **Not done** | **Not done** |
| **Camera.** Take a picture with the blog camera button, and one with **Change picture**. Both upload, and both start as Travelers only | **Not done** | **Not done** |
| **Mosaics.** On one day make two mosaics with captions. Add a photo to the first. Move a loose photo into the second. React to a mosaic and to one of its photos: the counts stay separate, also on the public blog | **Not done** | **Not done** |
| **Swipe.** Open a photo from a mosaic of five or more. Swipe left and right through all of them; a slow diagonal drag and a vertical scroll don't change the photo; the first and last photo stay put; the caption always matches | **Not done** | **Not done** |
| **Save, close, resume.** Pick five photos, make a mosaic, choose **Save photo draft**, force-close the app, reopen it and choose **Resume photo upload**. All five arrive once, in one mosaic with its caption | **Not done** | **Not done** |
| **Lost connection.** Start a ten-photo upload and turn on airplane mode part-way. An error is shown. Turn it off and press **Add to blog** again: no photo is missing or doubled, and there is still one mosaic | **Not done** | **Not done** |
| **After an app update.** Save a photo draft, install a newer build over the old one, and resume | **Not done** | **Not done** |
| **Discard.** Save a draft and choose **Discard saved upload**. The app's storage goes back down, and nothing is posted | **Not done** | **Not done** |
| **Banner.** Set the trip picture as Travelers only. The traveler sees it; the Trip Follower and the public blog don't. Set another as Everyone: all three see it | **Not done** | **Not done** |

On the storage side, once per deployment:

| Check | Result |
|---|---|
| The bucket's CORS rules allow uploads from the web address (upload a photo in a browser) | **Not done** |
| A photo's link stops working after it expires, and the open page fetches a new one | **Not done** |
| After deleting a mosaic, its photos are gone from every page and the owner's storage use goes down. Their files stay in the bucket: nothing removes deleted blog photos from cloud storage yet (Stories do remove theirs) | **Not done** |

### Outside assistants (MCP) in test

With `agent_mcp_server` on in the test environment, run the [client matrix](../agents.md#compatibility-results) **through the public Hosting URL**, not the Cloud Run URL: (1) MCP Inspector, (2) Claude (Desktop and claude.ai), (3) ChatGPT, (4) Gemini. For each: connect, approve one trip, call `list_trips` and `get_trip_context`, confirm an unselected trip is refused, disconnect from Account → Preferences and confirm the next call fails. Then confirm `curl -i https://<site>/mcp` answers `401` with a `WWW-Authenticate` header and `https://<site>/.well-known/oauth-protected-resource/mcp` returns JSON, and that none of `/mcp`, `/a2a`, `/.well-known/*` returns HTML. Record the results in the compatibility table.

With `agent_a2a_server` on as well, repeat steps (1) to (1b) over A2A with the A2A inspector or the `@a2a-js/sdk` client, using a token requested for `resource=<site>/a2a` and `A2A-Version: 1.0`: the Agent Card loads through Hosting (JSON), `trip-context` and `itinerary-intake` complete, a second connection of the same person cannot `GetTask` the first one's task, and a traveler removed from the trip can no longer read it.

With `itinerary_drafts` on and a connection granted `itinerary:draft feedback:read trips:create`, run the refinement loop in each client: (0) `list_groups`, `create_trip` (confirm the trip appears for the whole group and that repeating the call returns the same trip); (1) ask it to plan the trip, confirm a private draft and a review link, and that another traveler cannot see the draft; (1b) ask it to share the draft, confirm it only gives a link and nothing is shared, then share it in the app and confirm one notification and one feed entry naming the connection; (2) react and comment as another traveler; (3) ask it to update the plan from the feedback and confirm it makes a private copy and revises that, not the shared draft; (4) apply some items in the app and confirm they arrive as Proposed or Needs Booking with no expense created. Record each client's result.

## 5. Promote and verify production

Proceed only when required checks pass, or a named owner explicitly records an accepted exception and its reason. Do not treat missing evidence as a pass.

Follow [promotion](../production-deployment-guide.md#promote-test-to-production) with the exact tested manifest/evidence pair. The [PowerShell checklist](../production-deployment-guide.md#quick-powershell-checklist-test-then-production) shows parameter usage. Confirm the canary and deploy callback secrets/account are configured before starting.

After promotion, record `/api/healthz` SHA/revision and Hosting release, and compare them with the intended manifest. Run the safe login/read paths and an authorized canary/disposable write followed by cleanup. Use the designated internal canary for scripted production smoke writes; verify suppression of external mail/payment side effects. Do not rerun destructive fixture reseeding or provider test purchases on production.

Observe logs, failed requests, persisted writes, worker failures and relevant usage/cost for a recorded period. If traffic is low, explicitly exercise the affected path. Confirm older supported native clients still work before calling the release complete.

## 6. Stop or roll back

Stop promotion for login failures, missing/cross-trip rosters, failed saves, access/privacy leaks, unexpected financial/provider side effects, manifest mismatch or unvalidated schema compatibility. Record the actual failure and preserve traces/logs without tokens or private documents.

If already live, use [rollback](../production-deployment-guide.md#rollback) with a known compatible frontend/backend pair. Restoring runtime flags or routing can contain a feature-specific incident; verify across cache expiry. A traffic rollback does not reverse database writes, schema/backfill changes, provider transactions or native releases. Assign an owner for any data repair and rerun affected functional checks after recovery.

## Release evidence

Copy into the release/incident record; attach script-generated evidence unchanged rather than editing it to add manual results.

```text
Release commit / manifest:
Backend digest / revision / SHA:
Frontend artifact / Hosting release:
Native build(s), if applicable:
Environment / database ID / test accounts:
Operator / reviewer / UTC timestamps:
Configuration fingerprint / flags / cohorts / tier settings tested:
Automated commands and result/artifact links:
Manual checks: PASS | FAIL | N/A (reason), observed result, evidence:
Provider/device checks and cleanup:
Known exceptions / accepting owner:
Promotion decision and time:
Observation window and findings:
Rollback pair / schema compatibility / recovery owner:
Final status and outstanding follow-up:
```
