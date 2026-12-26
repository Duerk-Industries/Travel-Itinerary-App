# Trip blog simplification discovery

Phase 0 baseline for Phases 1–4. Reviewed the current implementation and the earlier R1 discovery. The deployed Firestore legacy consent collection was checked read-only and contained no records. The SQL adapters retain the old consent schema for compatibility and the retired API already ignores approvals.

## Controls and entry points

| Surface | Controls, component and handler |
| --- | --- |
| Blog masthead | Edit blog and Done editing call `toggleEditMode`. Title, subtitle and introduction call `scheduleMastheadSave`. Add photo opens the source picker, then `openPhotoComposer` or `quickCapturePhoto`. More carries upload resume/discard, photo suggestions, quick notes, public link and `BlogKeepsakeButton`. Temperature unit calls `onChangeTemperatureUnit`. The desktop upload destination and Add photos call `setUploadTripId` and `openPhotoComposer`. `BlogMainPicture` changes or removes the cover and refreshes the blog. |
| Blog-wide drafting and recovery | `BlogAiDraftNotice` and `BlogAiDraftDialogs` use `useAiDrafts` for consent, start, retry, cancel and bulk posting. `BlogPhotoUpdateNotice` offers follower alerts. The offline status uses the queue's replay and recheck flow. Upload quota opens the storage purchase dialog. |
| Day heading and context | Day headings toggle the existing day presentation. In Edit mode headline/summary use `scheduleDayMetaSave` and `BlogConflictBanner`. Day facts and map previews are rendered by the day facts and map components. Linked itinerary activities open their details/maps and `BlogDayPlaceRatings` handles existing place ratings. |
| Day add and draft controls | Add note calls `openNoteComposer`; Photo/Video calls `openPhotoComposer` or `handleUpload`. Voice note uses `VoiceNoteRecorder` and `handleRecordedVoiceNote`. Day Starter calls `draftFromItinerary`; AI Draft uses `ai.draftDay` and `BlogAiDraftCard`. Note composer saves with `createTextItem` and supports Keep draft, discard, fact selection, audience and photos. |
| Text, audio and media editing | `BlogRichTextEditor`, autosave, journal facts and conflicts edit text. Entry arrows call `moveItem`; removals use `requestRemoval` and its confirmation. Audience editors call `changeItemAudience`. Audio can play, change audience, delete or retry. `DayMediaGallery` and `DayMediaLightbox` open/navigate media, set cover, remove and edit captions/tags, suggest/dictate captions, report and change audience. `BlogPhotoSelection` and `BlogMosaicMover` move/group photos. `BlogMosaicDetails` edits a mosaic caption; mosaics can add or remove photos and change audience. |
| Reading | Reactions use `BlogReactionBar`; day, item and asset comments use `BlogCommentThread` for post/reply/edit/delete/report, block and moderation. `BlogContributorStrip` shows credits. Load more and scroll pagination call `loadMore`. `TripRecapCards` and `loadRecap` handle the recap, with a link back into authoring. |
| Blog tools | `setShowBlogTools` exposes `BlogPublicPreview`, `BlogPublicationChecklist`, `ActivitySharingControls`, `setPhotoLocation`, `loadMapPreview` / `setSharedMap`, `BlogDiscoveryPanel` search, places and ratings, and a read-only spend summary. Move privacy actions into the status line, keepsake into Share, Search and Places into a named shortcut, and activity sharing and photo/map controls into a named sharing settings shortcut. Remove only the blog spend summary and checklist, and retain the existing Expense/Settle Up routes. |

Primary composition lives in `app/tabs/tripBlog.tsx`; the named components own their nested button and dialog handlers.

## Storage and summary consumers

- Postgres stores day headline, summary, optimistic version and cover in `blog_days`. `blog_items` tracks kind, author/editor, audience/list IDs, sort key, version and deletion. Text uses `blog_text_contents` and optional `blog_item_payloads`. `blog_item_assets` holds the ordered media links to `blog_media_assets`. Caption, tags, capture time and storage state belong to the asset. Voice notes are audio assets with the same item audience and ownership model. Memory uses the Postgres schema/adapter through pg-mem.
- Firebase uses `blog_days` for headline/summary/version/cover, `blog_items` for item text/payload, authors, audience, tags and sort key, and `blog_media_assets` for file metadata, `blogItemId` and media position. `firebaseRepository` and `firebaseMediaRepository` map these to the same editor shapes as Postgres.
- Unsaved text/photo drafts use `blogJournalDraft` and the device's offline storage. The offline authoring queue handles queued text actions with idempotency keys; day headline/summary updates use a separate versioned PATCH. AI runs and day drafts are stored separately in both providers. Only accepted content becomes a blog item.
- Day summary is read by the internal blog renderer and editor, both public document builders and the public page, the facts day projection, and the Keepsake HTML and text renderers. It affects public day presence/spacing. Recap reads its own facts/engagement/author projections. Day Starter consumes planned/completed activities and facts, and notifications use trip/day identifiers or titles. Search indexes blog entries, not the day-summary field. Social share metadata uses the blog masthead/cover, not day summaries. Offline cached blog documents retain the summary, and tests cover authoring/conflicts, public rendering and Keepsake. No independent day-summary reader was found in notification composition, Day Starter or CSV exports.
- Itinerary prompt/parser produce plan fragments for itinerary views. Blog linked activities and day facts are derived, not inserted into the story on read. Some older generated prose can already be present as saved blog text. `narrative.ts` strips known scaffolding in its derived output; accepted or edited prose cannot be reliably identified as untouched from wording alone. Preserve existing text in this phase.

## Visibility baseline and requirement assessment

Visibility is evaluated in `blogVisibilityService` at authenticated, public, feed, discovery and engagement entry points. The worker persists aliases/projections and sends visibility notices. The existing visit callback sends a deduped notice for late joiners; it does not publish. Older consent requests are retired; prior R1 decisions and personal privacy choices are preserved. Public document routes already use no-store. Test evidence is in the current `blog-auto-publish`, `blog-visibility-notices`, public-blog, accessibility, checklist and e2e suites.

| Requirement | Baseline | Evidence or gap |
| --- | --- | --- |
| B1 | Partly met | Fresh central rule, account-only ages, missing DOB, personal/profile opt-outs, approvals retired, optional alt text and ended-trip reads exist. Worker runs hourly, and timezone resolution can prefer the generic trip timezone over the first destination. |
| B2 | Partly met | Server supplies reasons and privacy choices, preview is audience-filtered. The client still shows a checklist in Blog tools and lacks the compact status/action surface. |
| B3 | Partly met | Worker, inbox, push and visitor notice exist. Existing dedupe for tomorrow includes the start date, and worker only sends the public notice after a recent transition, which can lose a retry or immediate early release. |
| B4 | Partly met | Keepsake is reachable from More. Blog tools, checklist, spend and the other tools still appear together. Proposed destinations are listed above. |
| B5 | Not met | Blog-wide Edit mode remains. |
| B6 | Not met | Separate headline/summary/notes remain in both stores. |
| B7 | Partly met | Capture-date grouping, batch uploads and the phone entry point exist; add controls are separate. |
| B8 | Partly met | Day Starter is opt-in and AI drafts are separate. The editor does not consistently limit the offer to an empty personal story; legacy fragments have not been classified. |
| B9 | Partly met | Server audience rules, lists and filtering exist; editing controls remain exposed inline. |
| B10 | Not met | Visible reorder arrows and photo cover actions remain; the requested ordering and menu behavior are absent. |
| B11 | Partly met | Lightbox grids/overflow and author/read controls exist, as do facts; the specified card order and editor restrictions are incomplete. |
| B12 | Partly met | Standalone public page and phone layout tests exist; chat and scrolling have existing safeguards. The full sizing and interaction matrix has not been verified for the simplification. |
| B13 | Partly met | Existing blog place ratings and itinerary ratings are available as separate surfaces; the unified + Add flow and new-review-only publishing rules are absent. |

## Phase 1 operation

The application checks trip-local date changes on the minute boundary and refreshes its trip list and time zones hourly. On request-billed hosts that suspend idle timers, schedule a one-minute POST to `/api/internal/blog/blog-visibility-clock` using the existing `X-Ingestion-Worker-Secret` header. Keep the existing hourly job for reconciliation and Story expiry. Public reads evaluate eligibility independently of both jobs.
