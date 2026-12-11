# Trip blog UI overhaul

The trip blog has grown feature by feature (photos, voice notes, Day Starters, prompts, reactions,
comments, maps, recap, tools), and the page now reads as a set of controls rather than a story.
This plan reworks how posts are created, edited and deleted, and removes clutter. Phase 1 is done on
the `blog-ui-cleanup` branch; the later phases are proposals.

## What is wrong today

Everything below is in `app/tabs/tripBlog.tsx` unless noted.

1. **One switch turns the whole blog into a form.** "Edit blog" (`editMode`, `canEdit`) changes every
   day at once:
   - every day gets headline and summary inputs and three buttons (+ Add note, voice, + Photo/Video)
   - every post becomes a live rich-text editor
   - empty days, including days that haven't happened yet, all appear

   On a 15-day trip that is 15 headline forms and 45 buttons before anyone has written anything. There
   is no way to edit a single post without switching the whole blog into this mode.
2. **Too many ways to add something.** There are seven ways in, and they don't all work the same:
   - the masthead's "Add photo" (only outside edit mode)
   - "Quick capture" (phones)
   - "+ Add photos to this trip" (wider screens, only in edit mode)
   - per-day "+ Add note", the voice recorder and "+ Photo/Video" (only in edit mode)
   - the bottom tab bar's Add → Blog post
3. **Deleting is abrupt.** A "Remove" button under each post or photo deleted it on one tap, with no
   confirmation and no undo. Every Remove button was disabled while any one deletion ran, and the
   whole blog reloaded afterwards.
4. **Day Starters and prompts were everywhere.** In edit mode every empty day fetched a Day Starter
   card, then showed "Or start from scratch" text and three writing-prompt chips. The same three
   prompts were repeated inside the note editor.
5. **The masthead is crowded.** It holds:
   - the title, subtitle, a save-state line and up to five buttons
   - a stats row with a °F/°C switch
   - a route map
   - a line explaining the current mode
   - an offline-queue notice
   - the introduction
   - a row of trip photos

   Readers have to scroll past all of it to reach day one.
6. **Editing and reading look alike.** Posts in reading mode still render through the editor
   component (`BlogRichTextEditor editable={false}`), and authoring hints ("⠿ Drag to reorder",
   "Linked to trip note") sit inside the content.

## Principles

- **Read first.** The blog opens as a story. Editing is something you do to one post, not a mode the
  whole page enters.
- **One way to add.** One "New post" action, which asks for the day and then text, photos or voice.
- **Destructive actions confirm first,** and only affect the thing touched.
- **Suggestions on request.** Day Starters, prompts and AI help sit in the composer, behind a button,
  never pre-filled on every day.
- **Empty is quiet.** An empty day is one line or is hidden; future days don't show until they arrive.

## Phase 1: declutter and make deleting safe (done, on `blog-ui-cleanup`)

- **Day Starters are on request.** They no longer load for every empty day. The note editor has a
  "Draft from itinerary" link, which fetches that day's starter and fills the editor with it, ready
  to edit before posting. When the itinerary has nothing for the day, it says so.
- **Empty days are one line.** An empty day in edit mode now shows "No posts yet for this day."
  instead of a card, a sentence and three chips.
- **Writing prompts are gone.** The prompt chips are removed from empty days and from the note
  editor.
- **Only the next future day shows.** Days that haven't happened yet are hidden, except the next
  one. A future day that already has posts still shows.
- **Drafts fill the editor.** The note editor reads its content only when it opens, so a draft set
  afterwards never appeared. It now reopens with the draft in it.
- **Deleting asks first.** Deleting a post, photo, video or voice note shows "Delete this post?" (or
  photo, video, voice note). A failed delete keeps the dialog open with the reason, so you can retry.
  The post button now reads "Delete".

The server's Day Starter "accept" and "dismiss" endpoints are no longer used by the app; they can be
removed with the `trip_blog_day_starter` flag's next clean-up.

## Phase 2: one composer for new posts

Replace the per-day buttons and the scattered add buttons with one composer.

- **Entry points:**
  - a "New post" button in the masthead
  - a floating "+" on phones (the bottom tab bar's Add → Blog post opens the same thing)
  - "Add to this day" on a day's header (opens it with that day chosen)
- **Composer sheet:**
  - day picker, defaulting to today during the trip, else the last day
  - text editor
  - photo and video picker (the existing `PhotoFirstComposer` flow)
  - voice recording
  - audience (Travelers only / Public)
  - optional tags
  - "Draft from itinerary" as a small link in the composer (no writing prompts)
- **Posting:** the sheet closes and the blog scrolls to the new post. The post is added to the list
  without a full reload (append the server's response).
- **Remove:** the masthead "Add photo", "+ Add photos to this trip", and the per-day voice and
  photo buttons. Quick capture stays as a camera shortcut into the same composer.

## Phase 3: edit one post at a time

Retire the global "Edit blog" mode for posts.

- **A "…" menu on each post** (for every traveler on the trip): Edit, Change day, Move up / down,
  Visibility, Delete. Delete keeps the confirmation.
- **Edit** turns only that post into an editor, with Save / Cancel. Autosave can stay, but the post
  is visibly in "editing" until Done.
- **Day headline and summary** get their own "Edit day" item in the day header's menu, instead of
  permanent inputs.
- **Masthead title, subtitle and introduction** get an "Edit blog details" sheet.
- **Photos:** a long-press, or the lightbox's menu, offers Set as day cover, Edit caption and Delete.
  Remove the tile-level Remove buttons.
- **Reading view:** posts render with `BlogRichTextView`, not the editor in read-only mode.
  Authoring hints ("Drag to reorder", "Linked to trip note") only show while that post is being edited.

## Phase 4: a lighter masthead and days

- **Masthead:**
  - Title, subtitle and one line of stats.
  - One "New post" button and a "…" menu for: View public page, Keepsake, Blog tools, Preview as
    public.
  - Move the °F/°C switch to Preferences (it already exists there) and drop it from the blog.
  - Drop the mode-explanation line.
  - Collapse the route map behind "Show route".
- **Days:**
  - Show only days that have posts, plus today during the trip.
  - Past empty days collapse into one "3 days with no posts · Add" row.
  - Future days stay hidden except the next one (done in Phase 1).
  - Planned activities move into the composer's "Draft from itinerary" and stop showing under each
    day.
- **Day header:** date, headline, weather and a single cover photo. Comments and reactions stay at
  the end of the day.

## Phase 5: polish

- Skeleton loading per day instead of a page spinner.
- Optimistic updates for create, edit and delete, using the server response, with a quiet error banner
  on failure.
- A day jump bar ("Day 1 · 2 · 3 …") on long trips, like the itinerary's day bar.
- Check the composer and menus with VoiceOver and TalkBack, and at phone width.

## Decisions

1. **Day Starters:** kept, on request only, through "Draft from itinerary". They are never added
   automatically.
2. **Writing prompts:** removed.
3. **Delete:** a confirmation, as built. No undo.
4. **Edit permissions:** any traveler on the trip can edit and delete any post. The server already
   enforces this: blog item and photo edits and deletes check trip membership (`ensureUserInTrip`),
   not authorship, in both the Postgres and Firebase repositories.
5. **Future days:** only the next one shows, for now.

## How to check it

- **New post:** time to post a photo from opening the blog is three taps or fewer.
- **Clutter:** a 15-day trip with no posts shows no more than one card and one "New post" button.
- **Deleting:** no destructive action happens on a single tap.
- **Tests:** keep `tripBlog*.test.tsx` passing; add tests for the composer, the per-post menu
  as each phase lands.
