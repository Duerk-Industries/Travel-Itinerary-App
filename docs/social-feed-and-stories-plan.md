# Social feed and Stories: implementation plan

Status: proposed, December 21, 2026. Nothing here is built yet unless it says so.

This plan makes WanderBunnies feel like WeChat Moments for travel: the people you follow, a feed of their trip days, control over who sees what, and short-lived photo Stories. It keeps running costs low by reusing photos the app already stores and services it already has.

It covers seven steps, in build order:

| Step | What | Size | Depends on |
|---|---|---|---|
| 1 | Blocking and reporting | M | — |
| 2 | Photo reactions and comments: switch on and check | S | 1 |
| 3 | Follow people, with a simple profile page | M | 1 |
| 4 | Named audiences (Family, Close friends) | M | 1, 3 |
| 5 | Home feed | L | 1, 3, 4 |
| 6 | Save to my trip | S | — (can run alongside 3–5) |
| 7 | Photo-only Stories | M | 1, 4, 5 |

Sizes are rough: S is a few days, M is one to two weeks, L is two to three weeks, for one developer, tests included.

---

## Rules for every step

These follow `CLAUDE.md` and apply to each step below.

- **Firestore first.** Production runs on Firestore only. Every database change goes into `db.postgres.ts` and `db.firebase.ts`, is called through `db.ts`, and is tested with `npm --prefix server run test:firestore -- <suites>` as well as pg-mem. Every new Firestore query that needs a composite index gets it in `firestore.indexes.json`, which `__tests__/firestoreIndexes.test.ts` checks.
- **A flag for each feature.** Each feature gets a flag in `server/config/feature-flags.yaml` that starts switched off, except blocking and reporting (step 1), which start on. Run `npm run docs:flags`, and add a row to `docs/operations/feature-activation.md`. If the app reads a flag through `GET /blog/capabilities`, add it to the `featureKeys` list in `server/src/routes/blogRoutes.ts`. Otherwise the feature stays hidden even with the flag on.
- **One visibility check.** Steps 1, 4, 5 and 7 all change who can see what. Put that decision in a single server helper (see step 4) and call it from every place content is read: blog day reads, media lists, recaps, exports, search, AI highlights, engagement summaries and notifications. Most leaks happen when one of these read paths is missed.
- **Privacy policy.** Any change to what is shared or kept goes into `docs/legal/privacy-policy.md`, then `npm run build:legal`.
- **Tests.** Each step adds server tests on both databases and app Jest tests. Steps 5 and 7 add Playwright tests. Each step also adds rows to a shared visibility matrix test (see the end of this plan).

---

## Step 1: Blocking and reporting

**Why first.** App Store guideline 1.2 requires apps where people post content to offer:

- a way to report offensive content;
- a way to block abusive users;
- timely action on reports.

Today reports exist only for comments (`blog_comment_reports`), no screen lists them, and there is no way to block a person. Steps 3, 5 and 7 bring in more people and more content, so this step must come before them.

### What people see

- Every person shown in the app has a menu with **Block** and **Report**. This covers comments, reactions lists, profiles, feed cards and Stories.
- Blocking is silent. The blocked person is not told.
- A new **Blocked people** list in Account, with **Unblock**.

### Effects of blocking, applied to both people

- **Following:** neither can follow the other. Existing follows between them are removed. If the blocker organizes a trip, the blocked person also loses follower access to it.
- **Content:** each stops seeing the other's blog items, photos, comments, reactions and Stories, in the feed and on trip blogs.
- **Mentions and notifications:** neither appears in the other's list of people to @mention, and neither gets notifications caused by the other.
- **People on the same trip:** blocking does not remove someone from a trip or hide the shared plans (flights, stays, costs), because the rest of the group still needs those. It hides only the social layer listed above. The block screen says this and suggests leaving the trip if someone needs to be fully apart.
- **Unblocking:** content shows again. Removed follows are not restored.

### Reporting

- One report endpoint for any target: `comment`, `item`, `asset`, `story`, `profile` or `user`. It uses the same reason list as comment reports, with optional detail up to 1,000 characters. Each reporter can file only one report per target.
- Reporting something also offers to block its author.
- **Admin queue:** a Reports section in `app/tabs/AdminTab.tsx`. It lists open reports with the content, its author and the number of reports. The actions are:
  - **Hide:** reuse the comment hide and strike behaviour, and the `moderation_state` field on photos.
  - **Remove**
  - **Dismiss**
  - **Suspend user:** stops them posting.
- Every admin action writes to `audit_log`.
- Content that three different people report is hidden automatically until an admin reviews it. Make that number a setting.

### Data

- `user_blocks`: `{ blockerUserId, blockedUserId, createdAt }`. On Firestore the document id is `${blocker}_${blocked}`, so checking a block is a direct read.
- Add `blockedUserIdsFor(userId)`, returning both directions. It is cached per request, because nearly every read path calls it.
- `content_reports`: replaces new writes to `blog_comment_reports`. Keep the old collection readable in the admin queue.
- Firestore indexes: `content_reports (state, createdAt)` and `user_blocks (blockedUserId)`.

### Flags and docs

- Flags: `user_blocking` and `content_reports`, both **on**.
- Docs: `docs/app-store-review-packet.md` (how the guideline is met), privacy policy, `docs/admin.md`.

### Cost to serve

- Very low: one cached lookup per request.
- The ongoing cost is a person reviewing reports.

---

## Step 2: Photo reactions and comments

**This is already built.** `DayMediaLightbox.tsx` has per-photo reactions and a comment rail, and the server supports the `asset` target kind on both databases. This step is mostly enablement.

1. **Check the wiring.** In `tripBlog.tsx` and `PublicTripBlogPage.tsx`, confirm the photo viewer is given `getComments` and `onPostComment`, not just reactions.
2. **Apply blocking from step 1.** A blocked person's reactions and comments on photos are hidden in both directions.
3. **Notifications.** A photo's owner gets an in-app notification for a new comment, and push only if their settings allow it.
4. **Switch on, in order** (following `docs/trip-blog-enablement-flip.md`): `trip_blog_social_layer`, `trip_blog_reactions`, `trip_blog_comments`, `trip_blog_mentions`.
5. **Tests.** Add an e2e test that opens a photo, reacts, comments, and checks that a blocked user sees neither.

Cost to serve: close to zero, since it uses existing collections and counters.

---

## Step 3: Follow people, with a simple profile page

Today people follow a single trip with a follow code. This step lets someone follow a person, so they see that person's future shared trips without a new code each time.

### What people see

- **Profile page** for each person: name, photo, a grid of the trips they chose to show, made from each trip's main picture (`blogMainPictureService`), and a **Follow** button.
  - A trip shows on the grid only if the viewer is allowed to see it.
  - Strangers see only public trips.
- **Follow requests need approval.** This is the recommended default and is open decision 1. The person gets a request, then chooses **Approve** or **Decline**.
- **Followers and Following lists** in Account, with **Remove follower** and **Unfollow**.

### Which trips followers get

This is open decision 2. The recommendation:

- Each trip has a **Share with my followers** switch, chosen per traveller.
- It is on by default for trips the person organizes and off for trips they joined.
- When it is on, approved followers get the existing follower access to that trip, the same as using its follow code.
- Other travellers on the trip see these followers in the existing trip followers list. They can keep their own posts from them with audiences (step 4) or `travelers` visibility.
- If the switch is turned off, or the follower is removed, that follower access ends, unless they also hold access from a follow code.

Travellers under 16: keep the current rules. Their content is never public, and follow requests to them are turned off.

### Data

- `user_follows`: `{ followerUserId, followedUserId, state: pending|approved, createdAt, approvedAt }`.
- Per-trip `shareWithFollowers` on the traveller's membership record.
- Follower access from a person follow is stored with `source: 'person_follow'`, so it can be removed without touching access granted by a follow code.
- Firestore indexes:
  - `user_follows (followedUserId, state, createdAt)`
  - `user_follows (followerUserId, state)`

### Routes

- Under `/api/account`: follow, approve, decline, unfollow, remove follower, list followers and following.
- `GET /api/people/:username` returns the profile.
- All of these check blocks and are rate limited (follow requests: 30 per hour).

### Flags and cost

- Flag: `people_following`, off.
- Cost to serve: low. The profile grid uses existing thumbnails.

---

## Step 4: Named audiences

Blog items have three audiences today: `travelers`, `followers` and `public`. This step adds **lists**, such as Family or Close friends, so an author can show an item to only some of their followers.

### What people see

- **Lists in Account:** create, rename and delete lists, and add or remove followers.
- **On each blog item and Story,** the audience picker gains the author's lists. An item can go to one or more lists.
- **Lists are private.** Nobody learns which lists they are in, or that a list exists.

### Rules

- An item with `audience: 'followers'` and no lists works as it does now.
- With lists, a follower sees the item only if they are in at least one of the **item author's** lists. Each traveller's lists apply only to that traveller's own items.
- Travellers on the trip always see every item.
- Public items ignore lists.
- If a list is deleted, items that used it fall back to `travelers` and the author is told. They are not widened to all followers.

### The shared visibility helper

Add `server/src/blog/viewerAccess.ts`, with:

- `canViewItem(viewer, item, context)`
- `visibleItemFilter(viewer, context)`

They combine membership, audience, lists, blocks (step 1) and the existing public rules (age, opt-outs, start date in `visibility*.ts`).

**Every read path moves onto this helper in this step,** including the media list, recap, exports, search, AI highlights, engagement summaries and notification recipients. Each of those gets a test showing a follower outside the list cannot see the item through it.

### Data

- `audience_lists`: `{ ownerUserId, name, createdAt }`
- `audience_list_members`: `{ listId, memberUserId }`
- `blog_items.audienceListIds` (an array, empty by default)
- On Firestore, check list membership with one `array-contains` read per viewer. Cache the result per request.

### Flags and cost

- Flag: `blog_audience_lists`, off.
- Cost to serve: low, one extra read per viewer per request.

---

## Step 5: Home feed

### What people see

- A new **Home feed** with the latest blog days from trips the person follows, through a follow code or a person follow, and from trips they are on, newest first.
- Each card shows:
  - the day's headline and cover photo (thumbnail size);
  - the first lines of text;
  - the travellers' names;
  - reaction and comment counts.
- Tapping a card opens that day in the trip blog.
- The person can react from the card. Comments open the day.
- Sorting is by time only. There is no ranking.
- Stories (step 7) appear as a row at the top.

### How it is built

Feed entries are worked out when the feed is read, not copied to each follower when content is posted.

1. Collect the viewer's trips: memberships, plus follower access from both sources.
2. Keep only **active** trips: trips under way, or ended in the last 30 days. Cap the list at 60 trips, taking the most recently updated first.
3. Query `blog_days` where `tripId in [up to 30]` and `feedActivityAt < cursor`, ordered by `feedActivityAt desc`, 20 per page. That is two queries for 60 trips, merged.
4. Remove days with nothing the viewer may see, using the step 4 helper (audiences, lists and blocks).
5. Cache each viewer's first page for 60 seconds.

### Why this way

Cost grows with the number of trips one viewer follows, which is capped, not with a trip's follower count. Copying each post to every follower would mean many writes for popular trips and would be hard to undo when a block or audience changes.

### Data

- Add `blog_days.feedActivityAt`. Set it when visible content is added to a day: a new item, or photos committed. Do not change it for edits such as setting a cover photo, which also change `updatedAt`. Fill it in for existing days with a one-time script, using each day's latest item time.
- Firestore index: `blog_days (tripId, feedActivityAt desc)`.

### Notifications

- Optional digest: "3 new days from trips you follow." It uses the existing `digestTiming` preference and is off by default.

### Flags and cost

- Flag: `home_feed`, off.
- Cost to serve: moderate and bounded.
  - At most 2 queries of 20 documents per page, plus one batched read of the matching items.
  - Images are the existing thumbnails.
  - Watch Firestore read counts in the first weeks after launch. If they rise, lower the active-trip window or the cap.

---

## Step 6: Save to my trip

### What people see

- On a blog item linked to a place or activity, a **Save to my trip** button.
- The person picks one of their trips, or a new **Saved places** list for later.
- The place is added as a **Proposed** activity in the chosen trip.

### What is copied

- **Copied:** the name, place id, address, map link and category.
- **Never copied:** cost, payer, booking references, confirmation codes, the travellers, notes or photos.
- The saver sees "Saved from a trip you follow." The original author is not told.
- Deleting the original later does not affect the copy.

### Data

- Uses existing activity creation and places data (`blog_item_source_links`, `placeService`).
- `saved_places`: `{ userId, placeId, name, sourceTripId, savedAt }`. Only the owner can read it.

### Rules, flags and cost

- Rules: the person must be able to see the item (step 4 helper), and can save at most 60 an hour.
- Flag: `save_to_trip`, off.
- Cost to serve: close to zero.

---

## Step 7: Photo-only Stories

### What people see

- **A Stories row** at the top of the Home feed. It has one circle for each person with a live Story the viewer may see, plus **Your story**.
- **Posting a Story:**
  - Pick one or more photos and add an optional caption (up to 200 characters).
  - Choose an audience: travellers, followers, a list, or public if the trip allows public sharing.
  - Optionally tag the trip and day.
- **Viewing a Story:** each photo shows for 5 seconds. Tap to go forward or back, and hold to pause. The viewer can react with an emoji.
- A Story disappears after **24 hours**. Before then, the author can choose **Add to the day**, which moves the photo into the trip blog so it is kept.
- **No view list and no replies** in this version. These are open decisions 3 and 4.
- Circles the viewer has already seen are tracked on their device only.

### How it is built

- **Uploads** go through the existing blog upload and photo processing pipeline (`blogMediaProcessingService`, which makes `primary.jpg` and `thumb.jpg`).
- **Storage limits:** a Story counts against the author's storage limit while it is live, and stops counting when it expires.
- **Location is removed.** Story photos are served without location or camera data. Check that the `sharp` output strips EXIF metadata, and add a test for it.
- **Expiry:** an hourly job removes expired Stories and their photos, unless the photo was added to the day.
  - Run it like the existing internal blog workers (`internalBlogWorkerRoutes.ts`).
  - It must be safe to run twice or on two servers at once: deletes are repeat-safe, and a small batch is claimed in a transaction before work starts.
  - Expired Stories are also filtered out when read, in case the job is late.
- **Visibility** is checked with the step 4 helper. Blocks apply.
- **Reports** use the `story` target from step 1, so an admin can hide a Story at once.

### Data

- `stories`: `{ authorUserId, tripId?, localDate?, assetIds[], caption, audience, audienceListIds[], createdAt, expiresAt, keptAt? }`.
- Firestore indexes:
  - `stories (authorUserId, expiresAt)`
  - `stories (tripId, expiresAt)`
  - `stories (expiresAt)` for the expiry job
- **The Stories row:** read live Stories from the authors the viewer follows and from the viewer's active trips, using the same capped approach as step 5.

### Flags

- Flag: `trip_stories`, off.
- Consider making Stories free on every tier, since they bring people back to the app. Storage limits still apply.

### Cost to serve

- Low:
  - Photos only.
  - Storage is freed after 24 hours.
  - No video conversion.
  - No record of each view.
- The main cost is image bandwidth for viewers, using normal photo sizes.

### Later, not in this version

- Video Stories, which would need video conversion and much more bandwidth.
- Replies, which are private messages.
- View lists.
- Stickers and music.

---

## Visibility matrix test

Add one shared test, run on pg-mem and Firestore, that covers every combination of:

- **Viewer:** traveller; follower by follow code; follower by person follow; follower in a list; follower not in the list; stranger; blocked by the author; the author blocked by the viewer.
- **Content:** item for travellers; item for followers; item for a list; public item; Story with each of those audiences.
- **Read path:** trip blog; media list; Home feed; Stories row; profile grid; recap; export; search; engagement summary; notifications.

Each cell states whether the content is visible. This test is the main protection against leaks as these features grow.

---

## Documents to update as the steps ship

- `docs/architecture.md`: following people, audiences, feed, Stories and blocking.
- `docs/configuration.md` and `server/config/feature-flags.yaml`, then `npm run docs:flags`.
- `docs/operations/feature-activation.md`: one row for each flag that ships off.
- `docs/legal/privacy-policy.md`, then `npm run build:legal`. Cover follows, lists, Stories kept for 24 hours, saved places, blocking and reports.
- `docs/app-store-review-packet.md`: blocking, reporting and the review queue.
- `TEST_PLAN.md`: the visibility matrix and the new e2e tests.

---

## Open decisions

Each has a recommended default. The plan above assumes these defaults.

1. **Following a person needs approval.** Recommended: yes, like a private Instagram account, because trips involve families and children. The alternative is open following with an optional "private account" switch.
2. **Which trips a person's followers get.** Recommended: trips the person chooses with **Share with my followers**, on by default only for trips they organize.
3. **Story view lists.** Recommended: none in this version. It is cheaper and more private.
4. **Story replies.** Recommended: none in this version. Replies are private messages, which are deferred.
5. **Blocking someone on the same trip.** Recommended: hide only the social layer, not the shared plans, and suggest leaving the trip if needed.
6. **Tiers.** Recommended: blocking, reporting, following, the feed and Save to my trip are free on every tier. Audience lists and Stories could be free too, or limited on the free tier, for example to 3 lists.
