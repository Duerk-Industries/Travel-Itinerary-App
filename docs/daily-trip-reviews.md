# Daily trip reviews

On a trip's draft panel, each traveler can enable their own daily review, choose a 24-hour time and an IANA timezone (for example `Europe/Paris`), and open the latest review. The initial timezone is the device's timezone; travelers should choose their destination timezone. The setting follows the signed-in traveler across devices.

WanderBunnies uses its configured itinerary AI provider and existing generation allowance and provider spending limits. Personal ChatGPT, Claude or Gemini subscriptions are not used by this worker. Reviews suggest up to six Proposed activities for today and the next two days, or the first three days of an upcoming dated trip. They become private drafts and never apply themselves. The AI receives the existing trip context, preferences and fixed booking anchors, without mailbox evidence or traveler names. A review cannot query Gmail, verify live weather/opening hours/availability, buy anything, or change bookings. Ideas the traveler dismissed on that trip are passed to the AI as ideas to avoid and are also filtered out of its answer by title. The traveler checks suggestions before accepting them. Month-only trips do not generate daily reviews.

The worker rechecks membership, feature flags and entitlements on every run. Reviews stop after the trip ends or membership ends. Each local day uses a deterministic draft/idempotency key; overlapping worker requests use fenced leases. If a run fails, its status appears in the settings and the next daily run tries again. Each new review replaces the previous one unless the traveler shared or edited it, so reviews do not use up the limit of five open drafts per author per trip. If the traveler's other drafts fill that limit, the run stops before calling the AI and the settings say why. Successful reviews send an `ai_finished` notification according to the traveler's notification preferences.

## Deployment

The [AI launch punch list](operations/ai-launch-punch-list.md) has the exact commands for these steps.

1. Deploy the backend/frontend changes. Postgres must apply `server/migrations/20261218_booking_times.sql` and `server/migrations/20261218_trip_reviews.sql` through the normal migration process. Firestore needs the `trip_review_schedules` composite index in `firestore.indexes.json` deployed and enabled.
2. Enable `itinerary_drafts` and `ai_itinerary_generation`, configure the itinerary AI provider, and provision `INGESTION_WORKER_SHARED_SECRET` through the existing secret mechanism.
3. Configure Cloud Scheduler (or an equivalent scheduler) to POST every five minutes to the API origin's `/api/internal/ingestion/trip-reviews/run`, using JSON `{}` and header `X-Ingestion-Worker-Secret` with that shared secret. This is a separate job from `/notifications/run`. Do not put secrets in source control. Use an HTTP attempt deadline up to 600 seconds and a Cloud Run request timeout that permits the batch. Each request handles at most ten due reviews; increase tick frequency if volume requires it.
4. An authenticated manual worker POST returns `{ reviewed, failed }`. A failure returns HTTP 503; completed schedules have already advanced, so retrying does not repeat successful reviews. Inspect a traveler's next/last run, latest draft and error from the trip's daily review panel.

No scheduler job is created merely by deploying the code. The HTTP worker supports Cloud Run scaling to zero; it does not rely on an in-process timer. Daily time handling uses real instants through DST gaps and repeated hours. Keep the worker secret consistent with the existing ingestion worker secret rotation process.

## External AI email evidence and proposal cards

`save_places_to_draft`, `save_bookings_to_draft`, and full `wb-itinerary/v1` payloads accept an optional `source`:

```json
{
  "kind": "email",
  "provider": "gmail",
  "messageId": "opaque-provider-message-id",
  "itemKey": "hotel-reservation-1",
  "subject": "Your hotel confirmation",
  "receivedAt": "2027-04-01T12:00:00Z",
  "evidence": "confirmation",
  "reason": "Confirmed lodging for the first two nights"
}
```

Use the mailbox provider, not the AI's name, in `provider`. Keep message and item keys stable across connections. An `accountId` (mailbox id) is no longer used: it is dropped if sent. Give separate reservations or flight legs in the same email different `itemKey` values. The draft engine hashes these identifiers with the trip and traveler to prevent a second accepted import creating another live record. This does not deduplicate unrelated emails or different travelers' messages; possible duplicate warnings still require human review. When known, `wbTarget` remains the explicit way to update an existing record.

An assistant that newly marks an item Booked must give a `source` with `evidence: "confirmation"` (`CONFIRMATION_REQUIRED` otherwise): `kind: "email"` with its `messageId` (`EMAIL_ID_REQUIRED` otherwise), `web`, or `user` when the traveler says it is booked. Items already Booked in the trip or in the draft's previous revision need nothing new. For email items, quotes, cancellation messages and suggestions cannot be marked Booked this way. Source claims are supplied by the assistant and are not verified by WanderBunnies, so proposal cards say "(as reported by the assistant)" next to them. Optional HTTPS `url` links are opened by the traveler and never fetched by the server. Mailbox source metadata is excluded from external trip context. Lodging supports `checkInTime`/`checkOutTime`, and rentals support `pickupTime`/`dropoffTime`, as local `HH:mm` times.

Proposals without a day (the default for `save_places_to_draft`) appear as **Ideas without a day** on the trip overview and the Activities page. New trip dates or destinations appear as **Suggested trip changes** on the overview. Inline proposal cards show status, day/time, source, explanation and duplicate warnings. Dismissal is saved per traveler without rewriting a shared draft; **Show dismissed proposals → Restore** makes the proposal visible again. Changed operation IDs are reviewed anew. Draft lists follow all cursor pages, and cards inspect all active drafts rather than only the first five.
