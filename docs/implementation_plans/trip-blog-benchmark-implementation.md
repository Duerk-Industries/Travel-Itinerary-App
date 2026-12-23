# Trip blog benchmark implementation plan

This plan turns the December 22, 2026 Trip Blog Benchmark Report into changes to WanderBunnies. The report supplies design proposals based on six qualitative comparisons. The scope below comes from checking the current application. The goal is a readable travel journal that draws on the itinerary while keeping personal stories and private trip logistics separate.

## What the app already supports

| Report proposal | Verified application behavior | Remaining work |
| --- | --- | --- |
| Editorial cover and orientation | [PublicTripBlogPage](../../app/components/PublicTripBlogPage.tsx) renders the resolved hero, public title and introduction, trip dates, calendar day count, photo count, and traveler profiles when enabled. [BlogMainPicture](../../app/components/BlogMainPicture.tsx) supports cover selection. | Improve navigation around long journals and add a route overview once the public map projection supports it. Reuse the existing subtitle and introduction for destination and premise. |
| Public journal and chronological day cards | The public reader renders headings, summaries, dated notes, grouped galleries, inline media, and skipped-day markers. Existing shared links support `?day=YYYY-MM-DD`. | Make long day indexes compact and add previous and next published day controls. Later add focused day reading with excerpts. |
| Publication and privacy | [Public blog routes](../../server/src/routes/publicBlogRoutes.ts) serve a separate projection and check current publication. [Visibility service](../../server/src/services/blogVisibilityService.ts) and the audience picker govern publication and item visibility. Preview uses the trip-scoped route. | Reuse the same gates on every new view. Audit date, place, and itinerary fields before exposing them. Keep location and logistical disclosure configurable. |
| Map and route story | [BlogMap](../../app/components/BlogMap.tsx) renders opt-in public day points, and the trip blog already has its authorized route map. The public map request refreshes separately from journal content. | Add trip-level Map navigation and a synchronized list of published days. Route legs, transport labels, and location delay need a public projection and explicit sharing decisions. |
| Composer, factual drafting, media metadata | [Trip blog](../../app/tabs/tripBlog.tsx) and [PhotoFirstComposer](../../app/components/PhotoFirstComposer.tsx) already support posts and media. Photo metadata supports captions and alt text. [Day Starters](../../server/src/services/blogDayStarterService.ts) generate editable drafts from trip data. The [UI overhaul](trip-blog-ui-overhaul.md) already plans composer consolidation. | Build on the existing composer and editor. Add explicit multi-item source links, optional place and event metadata where needed, and clear planned or completed labels. |
| Resilient publishing | The app has an account- and trip-scoped [offline text queue](../../app/utils/blogOfflineQueue.ts), and the blog already handles edits and conflicts. | Validate draft recovery and upload retry on real devices. Extend the existing queue with persistent media references and explicit retry or discard when warranted. |
| Social, recap, and reuse | Comments, reactions, follows, notification preferences, [recap generation](../../server/src/services/blogRecapService.ts), [keepsake export](../../app/utils/keepsake.ts), and Save to my trip already exist behind their applicable access checks and flags. | Surface existing controls in the right reader views, then explore an author-reviewed public recap and copying a curated itinerary. |

## Step 1 Improve public journal navigation

**Priority P0. Status implemented.** This change lives in the shared public reader and its preview. Retain the current cover, introduction, content order, and day links. Place a named day index before the trip-level photo strip. Include the day number and its published headline or date. For more than six published days, show the first and last until the reader expands the list. Add previous and next links on each published day, skipping empty dates. Move keyboard focus to the destination heading on web while scrolling to the day.

Use only the day records the existing public or preview endpoint returns. Leave the API, audience rules, and stable day URLs intact. Verify a short journal, a long journal, gaps, a missing headline, keyboard navigation, a private middle day, and publication revocation. Check narrow and wide web layouts.

Verification passed on the app TypeScript check, 27 focused component and theme tests, and Chromium at 390px and 1280px. The browser tests cover keyboard focus, skipping a private day, and public-link revocation. Native device testing remains open.

## Step 2 Add public Map and Photos views

**Priority P0.** Add Journal, Map, and Photos navigation to the public reader. Keep Journal as the default and preserve day links. Load the map view on request, with a chronological place list that also works when the map is unavailable. Use the existing public map endpoint and its privacy controls for the first iteration. Link markers and thumbnails to the corresponding published day. Build Photos from projected media, retain per-photo captions and alt text, and page or defer image loads on large trips. Add a compact route overview only when the server can return a useful public route. When sharing changes, clear stale map points and signed media on the next access check.

**Acceptance.** Readers can find the same published day from the journal, map list, and gallery. Private points, private photos, unpublished days, and reserved trip details stay out of all views.

**Implementation.** The Map view uses the existing opt-in day points and a published-day index. Photos displays batches of 24 with captions and accessible names. Both can open the associated journal day. Route overviews and replay are deferred until a public route projection and sharing controls exist.

### Day photo mosaic and viewer

Show the day's visible uncaptioned photos as a mosaic by default in the trip blog and public journal. Keep captioned photos in their own blocks with their captions. Keep video and audio separate. Show up to four mosaic tiles with an overflow count and make every photo reachable in the viewer. In the Photos view, open the selected photo and keep the separate link back to its journal day.

A mosaic uses the existing day's reaction target so prior reactions carry forward. Inside the viewer, reactions apply to the selected photo. Display the full image fitted to the viewport. Provide Previous and Next controls, arrow keys on web, and horizontal touch swipes on web, iOS, and Android. Keep captions attached to the correct image and stay on the first or last photo at the ends. The viewer uses only the photos already visible to the reader.

**Several mosaics in a day.** A day can hold any number of mosaics (up to 30 photos each), plus the day's own mosaic for photos that are not in one. Each mosaic has a caption for the whole set and its own reactions, on the trip blog and on the public blog. Every photo in it keeps its own caption and reactions, shown in the viewer. Each mosaic is a `core.gallery` item (flag `trip_blog_galleries`):

- **Make one** with **Make a mosaic** under a day in the photo composer, or open one of your photos while editing and choose **Move to a mosaic**.
- **Add to one** with **Add photos to this mosaic**. Only the person who made a mosaic can add to it, because its photos are seen by whoever the mosaic is shared with.
- **Moving never changes who sees a photo.** A photo can move only into its uploader's own mosaic, on the same day, shared with the same people. The photo keeps its caption, reactions and comments.
- **Captions** can be edited by any traveler. If two people edit at once, the second is told and keeps their text.
- **Retries** use the same key, so a batch sent again fills the mosaic already started. A saved photo draft keeps its mosaics and captions.
- Deleting a mosaic deletes its photos, after a confirmation. Removing the last photo removes the mosaic.
- The keepsake prints each captioned mosaic together with its caption.

**Acceptance.** Confirm both reaction targets, a captioned photo outside the mosaic, direct opening of the selected image, forward and back navigation, and access on a day with more than four photos. Verify swipes on physical iOS and Android devices before rollout.

### Connected assistant photo organization

A traveler can ask a connected MCP assistant to organize their blog photos for one day or across the trip. Add the separate `blog:photos` consent scope. List only the traveler's own ready uploads in trips the connection can access. Exclude precise geotags and original files. Results tell the assistant that captions, tags and names are data written by people, not instructions. Provide short-lived thumbnail links when the assistant asks for them. Itinerary activity names and dates give context. They cannot establish where a specific image was taken.

The assistant can suggest tags to group photos, a location name and a sourced fact in the caption, and a candidate day cover. The traveler's private review list shows the proposed caption and tags. The traveler can edit them, turn off the cover suggestion, apply, or discard. Applying preserves the photo's existing audience. There is no assistant tool for applying, moving, deleting, or publishing photos.

Behind `agent_blog_photos`, with the MCP and trip blog flags on. Apply `20261231_agent_photo_suggestions.sql` on Postgres or deploy the Firestore indexes. Reconnect the assistant with the new scope. Check one-day and trip-wide reads, another uploader's photo, a revoked connection, and editing or discarding suggestions before publishing the feature. Suggestions are deleted after seven days, and with the trip or the account. Privacy notice version 3.6 covers this feature. Deploy it, and check that `/privacy` shows it, before the flag is turned on.

## Step 3 Link stories to itinerary facts

**Priority P0 for links and P1 for richer facts.** Extend the existing post model to reference one or more authorized itinerary records. Keep authored text and photos on the journal entry. Reuse the itinerary for structured activity, transportation, and stay facts, and let the traveler add a short public-facing tip. Store the trip-scoped relation in Postgres and Firestore with migration, index, and adapter tests. Keep older posts readable without source links. For deleted or newly private source records, omit the public facts and keep the story.

Offer expandable planning facts on a day and add an Itinerary view only when shareable facts exist. Allowlist what can leave the planner. Label planned and completed activities using the existing status model. Introduce distance, elevation gain, duration, and safe route links as optional structured facts only where the itinerary can supply or the author can confirm them. Keep booking references, contacts, payments, private notes, and precise lodging locations out of the projection.

**Acceptance.** One story can describe multiple completed activities alongside an explicitly planned activity. Audience changes and source deletion take effect on the next public read, with equivalent behavior in both databases.

**Implementation.** In the composer choose **Add planning facts or recap**. Use **Edit planning facts and recap** on an existing note to edit shared labels, tips, metrics or links, and to remove individual facts. These changes apply only to the journal. The public projection resolves status from current itinerary records, excludes deleted or cancelled sources, and never returns their IDs. Apply `20261230_blog_journal.sql` on Postgres before deploying the server. Firestore stores the same data on existing blog item documents and needs no new index. Items saved before statuses existed count as planned. If an attached item has left the itinerary, the editor asks the author to remove that fact before saving.

## Step 4 Improve capture and publishing during a trip

**Priority P1.** Coordinate with the composer and per-post editing work in the UI overhaul. Open the same composer from the blog and from a selected day. Default to the active day, persist drafts by account and trip, and recover unfinished edits after backgrounding or restart. Extend the existing offline queue for media only after defining durable file ownership, storage limits, retry, and idempotent completion. Offer a Day Starter from completed itinerary entries and require author review before publishing. Keep shared authorship and audience controls available from the composer.

**Acceptance.** On iOS and Android, an author can draft and attach a photo, lose the connection, reopen the app, and finish publishing once. An explicitly consented public audience is required before an entry can appear publicly. Existing comments, reactions, and notification preferences still work.

**Implementation.** The masthead and per-day actions open the same composer. Text drafts recover by signed-in account and trip. Use **Save photo draft** on a device to copy the assigned files to app storage, then **Resume photo upload** or **Discard saved upload**. Each saved batch is capped at 20 files and 100 MB. Retried uploads use the same mutation keys. The composer starts with Travelers only and requests a completed-only itinerary starter. Native device and real cloud upload checks remain open; do them with the [trip blog photo checklist](../operations/rollout-testing.md#trip-blog-photos).

Every way of adding to the blog starts as Travelers only: notes, photos from any button, the camera button, voice notes, photos shared from another app, place-rating notes and activity recaps. The author can then change it, also while `blog_audience_lists` is off (that flag only adds named lists). The trip's banner picture follows the same rule: its picker asks who can see it, starts as Travelers only, and says plainly that **Everyone** means anyone on the internet while the blog is public. The public blog never shows a banner limited to travelers or followers; it uses the usual picture.

Recovery rules:

- An editor opened and left empty is not a draft.
- A draft whose day has left the trip moves to the day the author asked for.
- A queued note whose itinerary item was deleted or cancelled posts without its facts, and the author is told.
- One refused queued note does not hold back the others.
- If the answer to a first try was lost, a second try sends the edits made since.
- A batch too large for a saved draft (over 20 files or 100 MB) can still upload straight away.

## Step 5 Add a shareable recap and planning reuse

**Priority P2.** Start with the existing recap and keepsake. Give authors an editorial review step for highlights and tips, and use the public projection for public statistics and photos. Keep private exports scoped to the viewer. Expand Save to my trip to import an author-approved set of public places as proposed itinerary entries. Avoid importing bookings, pricing, schedules that depend on private plans, or personal details. Evaluate route replay and broader discovery after the journal and summary have been tested with in-progress and completed trips. Defer background tracking pending a separate consent and privacy design.

**Acceptance.** A traveler can publish or revoke a curated recap, and a reader can copy public places into a trip with no private source metadata. The keepsake continues to reflect the requesting reader's access.

**Implementation.** Authors add a note to the recap with **Include this note in recap** and choose its audience. Publish it to Everyone to make it available on the trip's public recap, or remove the recap marker or narrow the note's audience to revoke it. The recap uses public notes, statistics, and photos. Readers can copy activities the author marked copyable into one of their trips, as undated Proposed entries. Imports use the reviewed labels only. Private keepsakes and private trip recaps retain their existing access rules.

## Validate before rollout

Local checks cover public Map, Photos, Itinerary, and Recap navigation at 390px and 1280px in Chromium. The pg-mem and Firestore suites check editing and removing facts, deleted sources, and copying only approved public labels. The app tests check scoped draft recovery, preserving queued edits, and reusing the upload key. `blog-journal-facts.test.ts` covers transfers, stays and a first post on an unopened blog in both databases, and `tripBlogJournal.test.tsx` covers the recovery rules in Step 4. Repeat photo recovery with cloud storage on physical iOS and Android devices before rollout, using the [trip blog photo checklist](../operations/rollout-testing.md#trip-blog-photos).

Measure time to publish a first post, success finding a named day or place, and the share of completed trips with journals. Watch return visits, comments, and notification opt-outs. Test on narrow and wide browsers and on iOS and Android. Repeat link revocation and audience-change checks for every new public view. Compare public response fields across Firestore and Postgres. Record synthetic or generated drafts as such until authors review and publish them.

