# Social feed and Stories: implementation plan

Reviewed December 22, 2026. Steps 1–7 have implementations. [Step 8](#step-8-close-the-review-gaps) proposes the remaining work before rollout. The “As built” sections describe current behavior where it differs from the original proposal. Deployment and feature activation are tracked in [Feature activation](operations/feature-activation.md).

## Review findings and release checks

- **Revoked access.** Test with a warm cache after a traveler opts out, a post is removed, an audience changes, a follow ends or either person blocks the other. Recheck visibility before returning profile tiles or feed cards. The block service can take up to 30 seconds to reflect changes from another server instance.
- **Pagination.** Use the activity time and day ID together, including when merging trips with public blogs. Return an opaque cursor bound to the viewer. Check equal timestamps, mixed sources, and sparse pages. A page can be empty with a continuation cursor. Keep “Show earlier days” available in that case.
- **Stories.** Reject malformed audiences and invalid dates. Check the uploaded size against the reservation before rendering. Only local development allows simulated uploads. Test expiry during an open or paused viewer, expiry before moderation, and signed photo links shared with a kept blog copy. Storage is reclaimed by cleanup, so the quota can lag expiry.
- **Safety controls.** Signed-in visitors can report or block a profile by handle. Profile reports use the existing user queue and deduplication rules. Feed cards can represent several authors. The current card opens the day and does not have an author picker for direct reports or blocks.
- **Read costs.** Measure actual Firestore reads with full pages and many hidden days. The original estimates below omit per-day item and media queries, fresh visibility checks and profile projection reads. Cache hits still incur these reads.
- **Verification.** The visibility matrix below is a coverage target. Tests are distributed across the suites in [TEST_PLAN.md](../TEST_PLAN.md). A passing suite does not establish every combination, particularly cross-page ordering with hidden activity, exports, or notification delivery. Run the browser scenarios with the relevant flags enabled before rollout.

This plan makes WanderBunnies feel like WeChat Moments for travel: the people you follow, a feed of their trip days, control over who sees what, and short-lived photo Stories. It keeps running costs low by reusing photos the app already stores and services it already has.

It covers eight steps in build order.

| Step | What | Size | Depends on |
|---|---|---|---|
| 1 | Blocking and reporting | M | — |
| 2 | Photo reactions and comments: switch on and check | S | 1 |
| 3 | Follow public blogs, with a simple profile page | M | 1 |
| 4 | Named audiences (Family, Close friends) | M | 1 |
| 5 | Home feed | L | 1, 3, 4 |
| 6 | Save to my trip | S | — (can run alongside 3–5) |
| 7 | Photo-only Stories | M | 1, 4, 5 |
| 8 | Close the review gaps | L | 1–7 |

Sizes are rough: S is a few days, M is one to two weeks, L is two to three weeks, for one developer, tests included.

## Two kinds of follow

There are two separate ways to follow. They give different access and must never be mixed.

| | **Trip Follower** (exists today) | **Blog follower** (new, step 3) |
|---|---|---|
| How it starts | A traveller shares the trip's follow code | Anyone signed in taps **Follow** on a person's profile or public trip blog. No approval, like a public Instagram account |
| What it gives | The trip itself: the trip details the app already shows Trip Followers, and blog items set to `followers` or `public` | Only the **public blog** of that person's published trips: public items that the current public rules allow (sharing on, trip started, age, opt-outs, moderation) |
| What it never gives | Items set to `travelers` | The itinerary, bookings, costs, the travellers list, and any item set to `travelers` or `followers` |
| Trips with no public posts | — | Nothing is shown, not even the trip's name |
| Named audiences (step 4) | Can narrow what a Trip Follower sees | Do not apply. Lists never widen a blog follower's access |
| Who removes it | Travellers, through the trip's followers list (exists today) | The person followed, with **Remove follower**, or by blocking |

A person can be both for the same trip. They then get the Trip Follower access, which already includes everything public.

The code keeps them apart:

- Trip Followers stay in `trip_followers`.
- Blog followers go in a new `blog_follows` collection.
- Being a blog follower never creates trip access.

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

- **Following:** neither can blog-follow the other, and existing blog follows between them are removed. If the blocker organizes a trip, the blocked person also loses Trip Follower access to it.
- **Signed-out visitors:** a public blog page can still be opened signed out, so blocking can't stop someone reading what is public. The block screen says so.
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
- Reports never hide anything by themselves. The existing threat model (FR-B11.2, threat S8) makes hiding a human decision, because automatic hiding lets a few people silence someone. Instead the queue lists the most-reported content first.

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

### As built (December 2026)

**Server**

- Tables: migration `server/migrations/20261223_user_safety.sql` adds `user_blocks`, `content_reports` and `users.posting_suspended_at`. Firestore uses `user_blocks/{blocker}_{blocked}`, `content_reports` and `users/{id}.postingSuspendedAt`, plus the index `content_reports (state, createdAt desc)`.
- Services: `userBlockService.ts` (blocks, a 30-second cache of blocked ids, the posting check) and `contentReportService.ts` (reports, the admin queue, admin actions).
- People routes under `/api/safety`: `GET /capabilities`, `GET` and `POST /blocks`, `DELETE /blocks/:userId`, `POST /reports`. The old comment report route still works and now files into `content_reports`.
- Admin routes: `GET /api/admin/reports?state=open|resolved`, `POST /api/admin/reports/resolve` (a reason is required) and `PUT /api/admin/users/:id/posting-suspension`.
- Old comment reports are copied into `content_reports` at startup. Copying twice is harmless.
- Limits, in `api-limits.yaml` under `caching.userSafety`: 20 reports a day, 60 blocks an hour, and 200 entries per queue page.

**What blocking does now**

- Removes follows in both directions on trips the other person's group owns.
- Hides the other person's blog items, photos, comments and replies on the trip blog, in both directions. The blocked ids are part of the blog's ETag, so a cached page refreshes.
- Refuses reactions, comments and replies on the other person's content, with "not found".
- Removes them from @mentions and from notifications they cause. Mentions now go only to the trip's travellers and followers, up to 10 per comment.

**Admin actions:** comments can be hidden, restored or dismissed; photos and videos can be hidden, restored or dismissed; text posts can be removed or dismissed (they have no hidden state); reports about a person can be dismissed. The author's posting can be suspended or restored from any entry. Every action is in `audit_log`.

**App:** Block in the comment menu, Report on other people's posts, photos and videos, Blocked people in Account → Privacy, and a Reports section in the admin tab.

**Added in step 4 with the shared visibility check:** search, day facts, maps, live updates and the recap also apply blocks. The keepsake export is made in the app from the reader's own filtered blog page, and nothing reads AI highlights back yet. Public blog pages stay the same for everyone, because a signed-out visitor could see them anyway. Stories and profiles offer Block and Report. Feed cards link to the day.

---

## Step 2: Photo reactions and comments

**This is already built.** `DayMediaLightbox.tsx` has per-photo reactions and a comment rail, and the server supports the `asset` target kind on both databases. This step is mostly enablement.

1. **Check the wiring.** In `tripBlog.tsx` and `PublicTripBlogPage.tsx`, confirm the photo viewer is given `getComments` and `onPostComment`, not just reactions.
2. **Apply blocking from step 1.** A blocked person's reactions and comments on photos are hidden in both directions.
3. **Notifications.** A photo's owner gets an in-app notification for a new comment, and push only if their settings allow it.
4. **Switch on, in order** (following `docs/trip-blog-enablement-flip.md`): `trip_blog_social_layer`, `trip_blog_reactions`, `trip_blog_comments`, `trip_blog_mentions`.
5. **Tests.** Add an e2e test that opens a photo, reacts, comments, and checks that a blocked user sees neither.

Cost to serve: close to zero, since it uses existing collections and counters.

### As built (December 2026)

- **Wiring:** each day's photo viewer in `tripBlog.tsx` already had reactions and the full comment thread. The public blog page has reactions on each photo, and its comments stay read-only (decision 3). The trip-wide gallery at the top of the blog (photos with no day) has neither, because comments are loaded per day. That is left for later.
- **Blocking:** step 1 already covers photos. Comments and the list of who reacted leave out blocked people both ways, and reacting or commenting on a blocked person's photo returns "not found". Reaction totals still count everyone, because they show no names.
- **Notifications:** a new `blog_comment` category tells the owner of a photo, video or post about a new top-level comment. It is on in the inbox and off for mobile alerts until the person turns them on in notification settings. Replies still go to the parent comment's author, and an owner who was @mentioned gets only the mention. Comment notifications now use the name from the person's profile, so they no longer say "A traveler" for web accounts. The inbox itself needs `notifications_in_app`, which still ships off.
- **Flags:** `trip_blog_social_layer`, `trip_blog_reactions`, `trip_blog_comments` and `trip_blog_mentions` already default to on in `feature-flags.yaml`. Check their values in each environment's database, because the database wins, and turn them on there in that order if needed.
- **Tests:** `server/__tests__/blog-photo-engagement.test.ts` on pg-mem and Firestore, and `app/e2e/blog-photo-engagement.test.ts`. The browser test has one traveler react to and comment on another traveler's photo. The owner then blocks them from the comment menu, after which the owner no longer sees the comment and the traveler no longer sees the photo.

---

## Step 3: Follow public blogs, with a simple profile page

This adds the **blog follower** described in "Two kinds of follow". It works like following an Instagram account: a blog follower sees a person's public trip blogs, and nothing from inside the trip. Trip Followers with a follow code are unchanged.

### What people see

- **Profile page** for each person: name, photo, a grid of their **published** trip blogs, and a **Follow** button.
  - Each grid tile uses the trip's main picture (`blogMainPictureService`) and opens the public trip blog.
  - A trip appears only if its blog is public under the current rules and has at least one public item. Trips with no public posts don't appear at all.
  - Everyone sees the same grid, signed in or not, because it only shows what is already public.
- **Follow** on a profile, and on each public trip blog page (decision 1), starts a blog follow at once, with no approval.
- **Followers and Following lists** in Account, with **Remove follower** and **Unfollow**. Blog followers and Trip Followers are listed separately and labelled, so nobody confuses the two.
- Signed-out visitors see **Sign in to follow**.

### What blog followers get

- In the Home feed (step 5), new public days from the published trip blogs of the people they follow.
- Public Stories from those people (step 7).
- Everything else follows the current public page rules:
  - **Reactions:** signed-in users can react.
  - **Comments:** comment threads are read-only (decision 3).

### Joint blogs

A trip blog belongs to everyone on the trip. Decided (decision 2): its public posts reach the blog followers of **every traveller on the trip**, like an Instagram collaboration post. This shows nothing new, because the post is already public, and the trip only becomes public when the current rules allow it (no traveller has opted out, and the age rules are met).

### Young travellers

People under 16 can't have a profile page or be blog-followed, and their content is never public. This matches today's rules.

### Data

- `blog_follows`: `{ followerUserId, followedUserId, createdAt }`.
  - On Firestore the document id is `${follower}_${followed}`.
  - It is a separate collection from `trip_followers` and never creates trip access.
- `trip_blogs` gains `publicTravelerIds[]` and `lastPublicPostAt`. They are updated when the blog's public status changes (existing `blogVisibility` and publication code) and when a public item is added or removed. The feed and profile use these to find public blogs without reading each trip.
- Firestore indexes:
  - `blog_follows (followedUserId, createdAt)`
  - `blog_follows (followerUserId, createdAt)`
  - `trip_blogs (publicTravelerIds array-contains, lastPublicPostAt desc)`

### Routes

- Under `/api/account`: follow, unfollow, remove follower, list followers and following.
- `GET /api/people/:username` returns the profile. It is public and cached.
- Follow and unfollow check blocks and are rate limited (follows: 60 per hour).

### Flags and cost

- Flag: `blog_following`, off.
- Cost to serve: low. Profiles and grids use existing thumbnails and one indexed query.

### As built (December 2026)

- **Data:** migration `20261224_blog_follows.sql` adds `blog_follows`. On Firestore the document id is `${follower}_${followed}`, with indexes `blog_follows (followerUserId, createdAt desc)` and `(followedUserId, createdAt desc)`. Deleting an account deletes its follows both ways, and so does a block.
- **Profile:** `GET /api/people/:handle`, where the handle is the person's username, shown at `/people/{username}` in the web app (`people` is now a reserved username). It shows the first name and last initial, and a tile for each trip the person travels on whose blog is public now and has at least one public post. Each tile uses the same public projection as the public page (`loadPublicBlogDocument`), so a profile can never show more than the page itself. It looks at the person's 48 most recent trips, shows up to 24, and caches only candidate trip IDs for 60 seconds. People under 16 or of unknown age get 404, and so does a signed-in person with a block either way, while signed-out visitors still see it. No email, account id or trip id is in the response, and the server never looks a handle up as an email.
- **Following:** `POST /api/account/blog-follows { handle }`, `DELETE /api/account/blog-follows/:handle`, `GET /api/account/blog-follows` and `/blog-followers`, and `DELETE /api/account/blog-followers/:handle`. Following is immediate, refused (404) across a block, limited to 300 people and to 60 follows and unfollows an hour (`api-limits.yaml` `caching.blogFollowing`), and never creates trip access.
- **Public trip page:** `GET /public/blog/:username/:tripSlug/travelers` lists the trip's travellers with Follow buttons (decisions 1 and 2), and is empty while the flag is off. Signed-out visitors see **Sign in to follow**, which brings them back to the page after signing in.
- **App:** `PublicProfilePage.tsx`, `FollowButton.tsx`, the travellers row on `PublicTripBlogPage.tsx`, and **Blog followers and following** in Account → Privacy (`BlogFollowsSection.tsx`), which is hidden while the flag is off.
- **Changed from the plan:**
  - The profile shows initials, not a photo. The only photo on file is a Google account picture, which we don't publish.
  - `trip_blogs.publicTravelerIds` and `lastPublicPostAt` move to step 5: the profile reads a bounded number of the person's own trips instead, and rechecks each candidate before showing it. The feed, which reads many people's trips, needs the stored fields.
- **Flag:** `blog_following` is fail-closed and ships off. See [feature activation](operations/feature-activation.md).

---

## Step 4: Named audiences

Blog items have three audiences today: `travelers`, `followers` and `public`. This step adds **lists**, such as Family or Close friends, so an author can show a `followers` item to only some of the trip's **Trip Followers**.

Lists only narrow Trip Follower access. They never apply to blog followers (step 3), who only ever see public items.

### What people see

- **Lists in Account:** create, rename and delete lists, and add or remove people. People are chosen from the Trip Followers of the person's trips.
- **On each blog item and Story,** the audience picker gains the author's lists. An item can go to one or more lists.
- **Lists are private.** Nobody learns which lists they are in, or that a list exists.

### Rules

- An item with `audience: 'followers'` and no lists works as it does now.
- With lists, a Trip Follower sees the item only if they are in at least one of the **item author's** lists. Each traveller's lists apply only to that traveller's own items.
- Travellers on the trip always see every item.
- Public items ignore lists.
- Being on a list never gives access by itself. A person on a list who is only a blog follower, or not a follower at all, still sees only public items.
- If a list is deleted, items that used it fall back to `travelers` and the author is told. They are not widened to all followers.

### The shared visibility helper

Add `server/src/blog/viewerAccess.ts`, with:

- `canViewItem(viewer, item, context)`
- `visibleItemFilter(viewer, context)`

They combine trip membership, Trip Follower access, blog-follower status (public items only), audience, lists, blocks (step 1) and the existing public rules (age, opt-outs, start date in `visibility*.ts`).

**Every read path moves onto this helper in this step,** including the media list, recap, exports, search, AI highlights, engagement summaries and notification recipients. Each of those gets tests showing that a Trip Follower outside the list, and a blog follower, cannot see the item through it.

### Data

- `audience_lists`: `{ ownerUserId, name, createdAt }`
- `audience_list_members`: `{ listId, memberUserId }`
- `blog_items.audienceListIds` (an array, empty by default)
- On Firestore, check list membership with one `array-contains` read per viewer. Cache the result per request.

### Flags and cost

- Flag: `blog_audience_lists`, off.
- Cost to serve: low, one extra read per viewer per request.

### As built (December 2026)

- **Data:** migration `20261225_audience_lists.sql` adds `audience_lists`, `audience_list_members` and `blog_items.audience_list_ids`. On Firestore the members are an array on the list document. No new composite index is needed.
- **Limits:** 10 lists per person, 200 people per list, 300 changes an hour (`api-limits.yaml` `caching.audienceLists`).
- **Lists:** `/api/account/audience-lists` (create, rename, delete, add and remove people). People are the Trip Followers of the person's 60 most recent trips, never shown with an email. Deleting a list returns how many posts became travelers-only, and the app says so. A block takes each person off the other's lists, and deleting an account removes its lists and its place on others'.
- **Choosing an audience:** creating a post, gallery or upload accepts `audience` and `audienceListIds`. `PUT /api/trips/:tripId/blog/items/:itemId/audience` changes any item, and only its author can. An older app that sends back `followers` for a list-limited post does not widen it.
- **`viewerAccess.ts`** decides who sees an item for the blog page, media list, search, day facts, maps, comments, replies, reactions, live updates, @mentions, notifications and reports. The recap uses one shared copy for all followers, so list-limited items are never counted in it. The public page keeps its own exact `public` filter on Postgres and uses the helper on Firestore.
- **App:** `AudienceListsSection.tsx` in Account → Privacy; `BlogAudiencePicker.tsx` when writing a post or adding photos; `BlogItemAudienceEditor.tsx` on the author's own posts in edit mode and on their own photos in the photo viewer. There was no audience choice in the app before this, so everything was posted to everyone. New posts still start as **Everyone**. Quick-capture photos and voice notes are posted to everyone and can be changed afterwards.
- **Changed from the plan:**
  - A list-limited item is stored as `audience: 'lists'`, not `'followers'` with list ids. A read path that doesn't know about lists then hides the item instead of showing it to every follower. The API never returns `'lists'`: the author gets `followers` with the list ids, and everyone else gets plain `followers`.
  - Comments and reactions on a list-limited item keep that audience, so they stay hidden from other followers if the item is later shown to all of them.
- **Leaks fixed on the way:** Trip Followers were sent `travelers` text posts by the blog page API, kept seeing older comments after a post was narrowed, and could be notified by an @mention on a post they can't see.
- **Flag:** `blog_audience_lists` is fail-closed and ships off. Switching it off again hides list-limited items from every follower. See [feature activation](operations/feature-activation.md).

---

## Step 5: Home feed

### What people see

- A new **Home feed**, newest first, with the latest blog days from three sources:
  - trips the person is on;
  - trips they are a **Trip Follower** of;
  - published public blogs of people they **blog-follow**.
- Each card shows:
  - the day's headline and cover photo (thumbnail size);
  - the first lines of text;
  - the travellers' names, only as the public page shows them for blog-follow cards;
  - reaction and comment counts.
- **Tapping a card:**
  - For trips the person is on or Trip-Follows, it opens that day in the trip blog, with their usual access.
  - For blog-follow cards, it opens the **public** trip blog page. It never opens the trip.
- **Blog-follow cards** are built only from public items, using the same rules as the public page. A day with no public items never appears, so the feed doesn't even reveal that a private post was made that day.
- The person can react from the card. Comments open the day.
- Sorting is by time only. There is no ranking.
- Stories (step 7) appear as a row at the top.

### How it is built

Feed entries are worked out when the feed is read, not copied to each follower when content is posted.

1. **Trip access:** collect the viewer's memberships and Trip Follower trips.
2. **Blog follows:** query `trip_blogs` where `publicTravelerIds` contains any of the followed people (30 per query), ordered by `lastPublicPostAt desc`. Count at most the 300 most recently followed people, so at most 10 queries. Remove trips the viewer already has trip access to.
3. **Active trips only:** keep trips under way, or with a public post in the last 30 days. Cap at 60 trips in total, most recently updated first.
4. **Days:**
   - For trips with access, query `blog_days` where `tripId in [up to 30]` and `feedActivityAt < cursor`, ordered by `feedActivityAt desc`, 20 per page.
   - For blog-follow trips, run the same query on `publicActivityAt`.
   - Merge the results.
5. **Filter:** remove days with nothing the viewer may see, using the step 4 helper. For blog-follow trips the helper allows public items only.
6. **Cache** each viewer's first page of candidate days for 60 seconds. Rebuild cards from current entries and access on each request.

### Why this way

Cost grows with the number of trips one viewer follows, which is capped, not with a trip's follower count. Copying each post to every follower would mean many writes for popular trips and would be hard to undo when a block or audience changes.

### Data

- Add two fields to `blog_days`:
  - `feedActivityAt`: set when any content is added to a day, such as a new item or committed photos.
  - `publicActivityAt`: set only when **public** content is added, and cleared if the day has no public items left.
  - Neither changes for edits such as setting a cover photo, which also change `updatedAt`.
- A separate public field means blog-follow queries never touch, or hint at, private activity.
- Fill both in for existing days with a one-time script, using each day's latest item time.
- Firestore indexes:
  - `blog_days (tripId, feedActivityAt desc)`
  - `blog_days (tripId, publicActivityAt desc)`

### Notifications

- Optional digest: "3 new days from trips you follow." It uses the existing `digestTiming` preference and is off by default.

### Flags and cost

- Flag: `home_feed`, off.
- Cost to serve: moderate and bounded.
  - At most 2 queries of 20 documents per page for days, plus one batched read of the matching items.
  - Up to 10 `trip_blogs` queries for blog follows on each request.
  - If people come to follow thousands of accounts, switch blog follows to copying each new public day to followers when it is posted.
  - Images are the existing thumbnails.
  - Watch Firestore read counts in the first weeks after launch. If they rise, lower the active-trip window or the cap.

### As built (December 2026)

- **API:** `GET /api/feed?cursor=&refresh=1`, 20 days a page, 30 reads a minute per person. All limits are in `api-limits.yaml` `caching.homeFeed`.
- **Data:** `blog_days.feedActivityAt` and `publicActivityAt`, and `trip_blogs.lastActivityAt`, `lastPublicPostAt` and `publicTravelerIds` (Firestore only; Postgres joins memberships). `dayActivity.ts` updates them when something is posted, deleted, hidden by a moderator or shown to different people. Migration `20261226_home_feed.sql`; three Firestore indexes.
- **Backfill:** `server/scripts/backfill-feed-activity.ts`, a dry run unless given `--apply`, and safe to run again.
- **Blog-follow cards:** before each page, the server checks again that the blog is public and that a followed person is still on the trip. The card has no trip id or day id, only the public path.
- **Times:** a card's time is the newest post this viewer can see. Pages sort by that time within each page. Hidden activity can still affect which page a day lands on.
- **App:** a **Feed** button on Home. Tapping a trip card opens that day in the trip blog; a blog card opens the public page at that day in a new tab.
- **Reactions:** on trips they belong to the account. On public blogs they belong to the browser, as on the public page, so a reaction made in one shows in the other.
- **Digest:** notification category `feed_digest`, off by default. It counts only trips and blogs the person follows, not their own trips.
- **Changed from the plan:**
  - Notes copied from the itinerary don't count as posts, so changing the itinerary doesn't put a day in the feed.
  - A page reads at most three batches of days when many of them are hidden from the viewer, so it can hold fewer than 20 cards.
- **Flag:** `home_feed` is fail-closed and ships off. See [feature activation](operations/feature-activation.md).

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

### As built (December 2026)

- **API:** `/api/account/saved-places`: list, save for later, add to a trip, remove. Limits are in `api-limits.yaml` `caching.savedPlaces`: 500 places and 60 saves an hour.
- **Which posts have the button:** notes the app writes from an itinerary **place**. These are the only blog posts linked to a place or activity. Posts a traveller writes, and photos, have no such link, so they have no button. If the author edits the place's name out of the note, the button goes away.
- **Where:** in the trip blog for travellers and Trip Followers, and on the public page for anyone signed in.
- **What is copied:** the name and place id. The category and address come from the place catalog. If the place isn't in the catalog, they come from the trip's activity with the same name, but only for someone who can already open the trip. Otherwise the category is **Other** and the address is empty. Map links are built from the address or name.
- **In the trip:** a **Proposed** activity with no day. If the trip already has an activity with that name, nothing is added and the person is told.
- **Saved places:** on the Account page, with **Add to a trip**, **Map** and **Remove**. Migration `20261227_saved_places.sql`; one Firestore index. Deleted with the account.
- **Changed from the plan:** `sourceTripId` is not stored. Nothing needed it, and it would have recorded which trip a person was reading.
- **Flag:** `save_to_trip` is fail-closed and ships off. See [feature activation](operations/feature-activation.md).

---

## Step 7: Photo-only Stories

### What people see

- **A Stories row** at the top of the Home feed. It has one circle for each person with a live Story the viewer may see, plus **Your story**.
- **Posting a Story:**
  - Pick one or more photos and add an optional caption (up to 200 characters).
  - Choose an audience:
    - the trip's travellers;
    - its Trip Followers;
    - a list (step 4);
    - **public**.
  - Every Story belongs to a trip and day, so it follows that trip's rules.
- **Viewing a Story:** each photo shows for 5 seconds. Tap to go forward or back, and hold to pause. The viewer can react with an emoji.
- A Story disappears after **24 hours**. Before then, the author can choose **Add to the day**, which moves the photo into the trip blog so it is kept.
- **Blog followers** see a person's Story only if it is public and that trip's blog is currently public under the existing rules. Otherwise they see nothing, the same as for blog posts.
- **No view list and no replies** in this version. These are open decisions 5 and 6.
- Circles the viewer has already seen are tracked on their device only.

### How it is built

- **Uploads** go through the existing blog upload and photo processing pipeline (`blogMediaProcessingService`, which makes `primary.jpg` and `thumb.jpg`).
- **Storage limits:** a Story counts against the author's storage limit while it is live, and stops counting when it expires.
- **Location is removed.** Story photos are served without location or camera data. Check that the `sharp` output strips EXIF metadata, and add a test for it.
- **Expiry:** an hourly job removes expired Stories and their photos, unless the photo was added to the day.
  - Run it like the existing internal blog workers (`internalBlogWorkerRoutes.ts`).
  - It must be safe to run twice or on two servers at once: deletes are repeat-safe, and a small batch is claimed in a transaction before work starts.
  - Expired Stories are also filtered out when read, in case the job is late.
- **Visibility** is checked with the step 4 helper, which allows only public Stories for blog followers. Blocks apply.
- **Reports** use the `story` target from step 1, so an admin can hide a Story at once.

### Data

- `stories`: `{ authorUserId, tripId, localDate, assetIds[], caption, audience, audienceListIds[], createdAt, expiresAt, keptAt? }`.
- Firestore indexes:
  - `stories (authorUserId, expiresAt)`
  - `stories (tripId, expiresAt)`
  - `stories (expiresAt)` for the expiry job
- **The Stories row** uses the same capped approach as step 5:
  - all live Stories the viewer may see from trips they are on or Trip-Follow;
  - public Stories from the people they blog-follow, on trips whose blog is public.

### Flags

- Flag: `trip_stories`, off.
- Stories are free on every tier (decision 4), within the limits in that decision.

### Cost to serve

- Low:
  - Photos only.
  - Storage is freed after 24 hours.
  - No video conversion.
  - No record of each view.
- The main cost is image bandwidth for viewers, using normal photo sizes.

### Viewer list (optional, open decision 5)

If added, the author of a Story sees **Seen by N** and the names of the signed-in people who viewed it. Nobody else sees the list.

How it would work:

- **Recording a view:** the app sends one `POST /api/stories/:id/view` the first time a viewer opens a Story, not once per photo.
  - The server creates `story_views/${storyId}_${viewerId}` = `{ storyId, viewerUserId, viewedAt }`, using create-if-absent, so repeat views don't write again or count twice.
  - The same transaction raises a `viewCount` on the Story.
- **Who is counted:**
  - Signed-out visitors aren't counted, because they can't be identified.
  - The author's own views aren't counted.
  - Blocked people can't view the Story, so they never appear.
- **Reading the list:** `GET /api/stories/:id/viewers`, for the author only, 50 names per page, newest first. Firestore index: `story_views (storyId, viewedAt desc)`.
- **Retention:** views are deleted with the Story after 24 hours, by the expiry job and a Firestore TTL policy on `expiresAt`. They are never kept after the Story, even if the author keeps its photo with **Add to the day**.
- **Privacy:**
  - Viewers must know they're seen. The Story viewer shows "The author can see who viewed this," and the privacy policy says so.
  - Under the current plan, Stories are free of tracking. This adds a record of who looked at what for 24 hours.
- **Cost to serve:** one small write per viewer per Story, plus one read per name when the author opens the list. That is roughly one Firestore write per follower who looks, which is small next to the photo bandwidth.
- **Effort:** S, a few days. That covers two routes on both databases, the index and TTL policy, a **Seen by** sheet in the author's own Story viewer, privacy policy wording, and visibility matrix rows (a non-author can't read the list, and a blocked person never appears).

### Later, not in this version

- Video Stories, which would need video conversion and much more bandwidth.
- Replies, which are private messages.
- Stickers and music.

### As built (December 2026)

- **API:** `/api/stories`: the row, create, publish, delete, add to the day, react, block the author. Reports use `/api/safety/reports` with the `story` target.
- **Posting:** the app saves a draft, uploads the photos, then publishes. Nobody sees a Story before the last step. The starting audience is **All Trip Followers**, so a Story is public only when its author chooses that.
- **Who sees one:** `viewerAccess.ts` decides, as for a blog post. A blog follower also needs the trip's blog to be public now and the author to still be on the trip. Someone who follows neither the trip nor the author sees no Stories, not even public ones. No response includes another person's account id.
- **Limits** are in `api-limits.yaml` `caching.stories`: 20 photos a day per person (counted by UTC day), 10 photos per Story and 20 MB per photo.
- **Photos:** prepared the same way as blog photos, which removes location and camera data. The uploaded original is deleted when the Story is published.
- **Expiry:** a Story stops showing 24 hours after it is published. The hourly blog worker then deletes its photos and record, even with the flag off. An unfinished draft expires after 60 minutes.
- **Reactions:** only the author sees who reacted, by first name and last initial. Stories send no notifications.
- **Add to the day** puts the photos in the trip blog for the same audience, with the caption on the first photo.
- **Hiding after a report** also hides copies the author added to the blog. A Story can expire before an admin reviews it. The report stays, but there is then nothing left to hide.
- **Changed from the plan:**
  - Stories have their own records and don't use the blog's photo records (`assetIds`). No blog, search, recap or export code can then show a Story by mistake.
  - There are two Firestore indexes, not three. The expiry job sorts on one field, which Firestore indexes by itself.
- **Data:** `stories` and `story_reactions`; migration `20261228_trip_stories.sql`. Deleted with the account.
- **Flag:** `trip_stories` is fail-closed and ships off. The row is on the Home feed, so `home_feed` must be on too. See [feature activation](operations/feature-activation.md).

---

## Step 8: Close the review gaps

**Status — planned.** Start with the shared test cases and a baseline of Firestore reads. Use them to verify the safety and ordering changes, then run the browser and device checks against the same release candidate.

### 8.1 Establish a shared visibility matrix

Turn the [visibility matrix below](#visibility-matrix-test) into a shared set of fixtures and expected results. Reuse the scenarios in `stories.test.ts`, `blog-audience-lists.test.ts`, `home-feed.test.ts` and `userSafety.test.ts`. Write expectations independently of `viewerAccess.ts` so a bug in that helper cannot change both sides of a test.

- Seed public and private trips with two authors. Give each post, photo, comment and Story a distinct marker. Include someone who follows both the trip and a traveller, a blocked co-traveller, and a blog follower on a named list.
- For each viewer and read path, specify what is visible, what must be absent and what requires sign-in. Mark inapplicable combinations with a reason. Check response bodies, links, media, identifiers, counts and timestamps. Preserve the documented anonymous reaction totals and signed-out public-page behavior.
- Test the actual app export using the filtered blog response. Check notification recipients, inbox text, push payloads and digest counts using a fake delivery service. Revoke access between queueing and delivery. Verify that private content stays out of every delivery channel.
- Repeat with warm caches after a block in either direction, list removal, unfollow, trip removal, opt-out, moderation or Story expiry. Exercise a second server instance for the block cache. Verify immediate removal on the instance handling the block and convergence within the documented 30 seconds elsewhere.

**Done when** every applicable cell has an assertion, the same server cases pass on pg-mem and the Firestore emulator, and app tests verify the exported content. Link the cases and any justified exclusions from [TEST_PLAN.md](../TEST_PLAN.md).

### 8.2 Let readers act on a specific feed contributor

Add a **More** menu to feed cards in `app/tabs/homeFeed.tsx`. A joint blog can show several travellers even when only one wrote the visible post. Resolve contributors from visible posts and photos. Never infer authorship from the trip's traveller list.

1. Offer **Report post**, **Report photo** and **Block person** where applicable. Show a picker when several targets qualify. Use the visible excerpt or thumbnail to distinguish contributions and people with identical display names. Omit self-actions.
2. Have the server issue opaque references scoped to the viewer and target. Keep account IDs and private trip, day and list IDs out of public cards. At submission, recheck current access, authorship, blocks, moderation and feature flags. Reject stale or mismatched references without disclosing the target.
3. Reuse the safety services, report reasons, deduplication, limits and admin queue. Confirm a block separately and explain shared plans and signed-out public access. After blocking, clear stale cards and Stories, discard pending responses and reload. A report alone leaves the content visible.

**Done when** a reader can report the correct photo and block one of two contributors from the card. The other contributor's visible work remains, a day with no visible work disappears, and opening a blog-follow card still leads only to the public page. Test both follow types, duplicate names, a revoked target, another viewer's reference and a failed refresh.

### 8.3 Order the whole feed by visible activity

Today the server selects a page by day activity and then sorts that page by the newest visible post. With one card per page, a hidden Tuesday post on a day last visible on Sunday can put Sunday ahead of Monday. The expected order is Monday, then Sunday.

- In `homeFeedService.ts` and both feed adapters, merge trip and public candidates using the existing time and day ID tie-breaker. Treat the indexed activity time as an upper bound only after verifying that edits, moderation and backfill maintain that invariant.
- Buffer visible candidates across query batches. Emit the next card only when no unread candidate can sort ahead of it, including ties. If the read budget runs out, return the safe prefix and a continuation, even when that prefix is empty. Keep **Show earlier days** available until the search is exhausted.
- Preserve the scan boundary and pending candidates in bounded, viewer-specific continuation state usable across server instances. Keep private metadata opaque. Recheck visibility before emitting a buffered card. Define expiry and a refresh path for invalid or outdated continuations. Refresh starts a new ordering when posts or memberships change.
- Compare concatenated pages against an independently sorted list of visible days for a fixed dataset. Cover page sizes 1, 2 and 20, equal timestamps, mixed sources, multiple query batches of hidden days, and a block or opt-out between pages.

**Done when** visible days occur exactly once in descending visible-time order for unchanged data, hidden posts cannot promote a card, revoked content never returns on resume, and each request stays within the configured read budget.

### 8.4 Measure Firestore cost and bound the work

Record a baseline before changing the queries and repeat after 8.2 and 8.3. Measure cold and warm first pages, refresh, continuation, the Stories row and profile grids. Include a typical account, the configured limits of 60 active trips and 300 follows, and a feed dominated by hidden days.

- Count queries, documents read, continuation reads and writes, response time and visible results. Include membership lookups, per-day items and assets, public visibility, profile projections and reactions. Compare measured reads with the units reserved by the usage limiter.
- Use the baseline to set explicit per-request budgets in `server/config/api-limits.yaml`. Batch repeated reads where useful. Keep access checks current. Update `server/config/cost-model.yaml` with the measured assumptions and document the tradeoffs of lowering limits.
- Add regression checks for bounded work and any required Firestore indexes. Distinguish emulator operation counts from production billing. Verify read volume and latency during limited rollout before expanding access.

**Done when** the before-and-after results, chosen budgets and monitoring thresholds are recorded in [Feature activation](operations/feature-activation.md), and the sparse-page tests demonstrate progress without exceeding those budgets.

### 8.5 Verify the release on web and mobile

| Check | Evidence required |
|---|---|
| Server and app | Run the matrix, safety, feed, Stories, follows, saved places, photo engagement and index suites on the applicable providers. Run app Jest and both TypeScript checks. Record suite names and results. |
| Browser | Run `app/e2e/home-feed.test.ts`, `stories.test.ts` and `blog-photo-engagement.test.ts` with their flags enabled. Add joint-card actions, sparse pagination, revocation during scrolling and expiry while paused. Verify sign-in return paths and public versus trip links in separate browser sessions. A flag-related skip leaves the check open. |
| Physical iPhone and Android device | Test the photo picker, iPhone HEIC conversion, JPEG and PNG uploads, interrupted uploads, retry, hold to pause, forward/back, background and resume across expiry, and blocking. Check that expiring an earlier Story keeps the current photo on screen. Record device, OS and build. |
| Cleanup and rollback | Verify an expired Story disappears before cleanup, its signed link expires, and a kept copy retains its audience. Run cleanup twice, including with Stories disabled. Check storage accounting and failed-delete retries. Turn off the affected feature and verify its entry points disappear while cleanup continues. |

**Step 8 is complete** when the checks above pass and [TEST_PLAN.md](../TEST_PLAN.md) links to the results. Record the build, flags, provider, skipped cases and outstanding defects. If visibility or ordering regresses, pause feed rollout. If Story expiry or cleanup fails, pause Story rollout and keep the worker running. Keep blocking and reporting available.

---

## Visibility matrix test

Add one shared test, run on pg-mem and Firestore, that covers every combination of:

- **Viewer:**
  - traveller;
  - Trip Follower;
  - Trip Follower in a list;
  - Trip Follower not in the list;
  - blog follower;
  - blog follower who is also on a list (must still see public items only);
  - signed-in stranger;
  - signed-out visitor;
  - blocked by the author;
  - the author blocked by the viewer.
- **Content:** each is tested on a trip whose blog is public and on one whose blog isn't public:
  - item for travellers;
  - item for followers;
  - item for a list;
  - public item;
  - a Story with each of those audiences;
  - trip details (itinerary, bookings, costs), which blog followers must never see.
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

## Decisions

Confirmed on December 21, 2026:

1. **Blog follows are for a person**, like an Instagram account, with a **Follow** button on the person's profile and on their public trip pages. There is no follow for a single trip's public blog.
2. **Joint blogs:** a trip's public posts reach the blog followers of every traveller on the trip, like an Instagram collaboration post.
3. **Comments on public pages stay read-only for now.** Signed-in users can react. Revisit once the step 1 review queue is running.
4. **Everything in this plan is on the free tier for now,** with limits to keep running costs down. The limits are settings in `server/config/api-limits.yaml`, so they can change without code changes. The starting values are below and can be adjusted. Add each feature's running cost to `server/config/cost-model.yaml` alongside `tripBlogSocial`.

| Limit | Starting value | Why |
|---|---|---|
| Story photos posted | 20 per person per UTC day, reserved at draft creation | Photo processing and bandwidth |
| Story photo size | Same as blog photos (20 MB), counted against storage while live | Storage |
| Audience lists | 10 per person, 200 people each | Visibility check size |
| People a person can blog-follow | 300 | Keeps every followed person inside the feed's query cap |
| Follows and unfollows | 60 per hour | Spam |
| Saved places | 500 per person, saves at 60 per hour | Abuse |
| Reports filed | 20 per person per day | Abuse of the review queue |
| Home feed | 60 active trips, 20 days a page, first-page candidates cached 60 seconds | Firestore reads |
| Storage | The existing storage tiers (`server/config/blog-storage-tiers.json`) | Unchanged |

## Open decisions

Each has a recommended default. The plan above assumes these defaults.

5. **Story viewer list.** Recommended: none in this version, because it is more private. It is cheap to add later. See "Viewer list" in step 7.
6. **Story replies.** Recommended: none in this version. Replies are private messages, which are deferred.
7. **Blocking someone on the same trip.** Recommended: hide only the social layer, not the shared plans, and suggest leaving the trip if needed.

