# Privacy, security and usability review — December 20, 2026 (third pass)

A code review of the local checkout after the [account access fixes](account-access-review-2026-12-20.md). It covers areas the earlier reviews did not: per-item access checks, trip invites and following, the public blog, ledger payments, contact search, error responses and HTTP headers. It is not a production sign-off.

## Findings and fixes

| Priority | Finding | Fix |
| --- | --- | --- |
| Medium | A session kept the email it was issued with for up to 30 days. Trip invites are matched by that email, so an account that gave up an address could still accept invites later sent to that address's new owner. | Every request now uses the account's current email (`server/src/auth.ts`, `loadCurrentSession`). |
| Medium | Nine server-error responses sent the raw internal error text, such as database messages, to the person (trip invites, bulk activity save, trip blog authoring, engagement and day facts). | They now log the error and answer with a plain message. |
| Low (usability) | Blog comment mistakes (too long, edit window closed, reply to a deleted comment) and blog "not found" errors came back as server failures. | Comment mistakes now return 400 or 404 with their own wording, and blog "not found" errors return 404. |
| Low | Express named itself in `X-Powered-By`, and API responses had no HSTS header. | `X-Powered-By` is off. HSTS (`max-age=31536000`, no subdomains) is sent everywhere except a local machine. |
| Rule | The blog-engagement error handler used `console.error` and `process.env`. | It uses `logError`. |

## Checked and found sound

- **Moving items between trips:** activity and car-rental updates pick fields one by one, so neither can be moved to another trip. Expense updates require the stored trip to match and require membership.
- **Ledger payments and expenses:** payers and receivers must be trip members.
- **Invites:** trip-share and group invites need acceptance. Sign-in requires a confirmed email.
- **Contact search:** it searches only your own fellow travelers.
- **Public blog:** it returns JSON with only items marked public, rate limited. The app renders no raw HTML.
- **Public endpoints:** marketing signup (rate limited, never reveals whether an address is on the list), unsubscribe (static text only) and template images (public-domain files, `nosniff`).

## Follow-up: who paid, on every booking

Only flights checked that payers were trip members. Activities, car rentals and lodgings stored any ids they were sent, and removing a member left car rentals untouched. They now behave like flights (`server/src/utils/tripPeople.ts`):

- Creating or editing an activity, car rental or lodging refuses a payer or traveler outside the trip: 400 with `Payers must be trip members` or `Travelers must be trip members`, as for flights and expenses. A member's user id is stored as their member id. Ids already saved on a booking stay allowed, so older bookings can still be edited.
- Removing a member takes them off car rentals too, as it already did for flights, lodgings and activities: the payment falls back to the person who removed them. They also leave the traveler lists of activities and car rentals, which are kept when that list becomes empty (it then means the whole trip). Lodgings and flights are still deleted when no traveler is left.
- Editing a car rental failed on the in-memory test database (pg-mem), which rejected the table alias in its `UPDATE`. The statement no longer uses one. Real Postgres and Firestore were not affected.

`server/__tests__/bookingPeople.test.ts` covers all three booking types on pg-mem and Firestore.

## Follow-up: removing travelers, and spreadsheet exports

| Priority | Finding | Fix |
| --- | --- | --- |
| High | On Firestore (production), removing a traveler did not check that the member belonged to the trip it was removed from. Any traveler who knew a member id could take that person off a different trip, the trip's owner included. Postgres already refused both. | Firestore now answers "Member not found" for a member of another trip and "Owner cannot be removed" for the owner, as Postgres does (`removeGroupMember` in `server/src/db.firebase.ts`). Travelers can still remove other travelers on their own trip. |
| Medium | The cost report, the cost table and the ledger exports wrote names and expense descriptions as typed. Text typed by another traveler that starts with `=`, `+`, `-` or `@` would run as a formula when the file is opened in a spreadsheet. The trip data and admin exports already guarded against this. | All three exports use one cell helper (`escapeCsvCell` in `app/utils/csv.ts`) that puts an apostrophe before such text. Numbers, negative ones included, stay numbers. |

Checked and found sound in this pass: internal, webhook and metrics endpoints compare their secrets in constant time; outbound requests go only to fixed providers, never to an address a person typed; sign-in, registration, password reset, password change and session sign-out are rate limited; notification links open only app pages, never a stored address; chat messages are capped at 2,000 characters.

`removeTravelerFromTrip` in the Firestore adapter has the same missing check but is not called anywhere (Postgres's version only throws), so it was left alone.

`server/__tests__/memberRemovalScope.test.ts` fails on Firestore without the fix and passes with it; `app/tests/costReportCsv.test.tsx` covers the cell helper.

## Follow-up, December 21: leaving a trip, invites, sharing and wording

| Priority | Finding | Fix |
| --- | --- | --- |
| High (data loss) | When a traveler left a trip or declined an invite, every activity with no payer, stay with no guests and flight with no passengers was deleted for everyone, even if that person was never on it. Templates, imports and the assistant save items that way. Removing a traveler deleted the same flights and stays, and made the remover the payer of every unpaid booking. Both databases. | One rule for both databases (`server/src/utils/memberRemoval.ts`): items the person was not on are left alone. An activity or car rental whose only payer leaves or declines is kept with no payer, since the rest of the group may still be going. A flight or stay is still deleted when its last passenger or guest goes, and so is an expense left with nobody who paid or nobody it was for. |
| High | On Firestore, an accepted group invite could be accepted again, so a removed traveler could put themselves back on the trip. | An invite works once ("Invite already processed"), as on Postgres. |
| Medium | On Firestore, someone removed from a group that had no trips yet kept their access to it. | Access is always rebuilt after a removal. |
| Medium | `POST /api/transfers/:id/share` stored a share without checking access on Firestore, and passed the sender's user id as the address, creating a junk account. On Postgres it created a confirmed account for any address typed. It had no rate limit and accepted a list of addresses. No screen calls it. | Only the transfer's owner can share it, to one valid address, 20 times an hour. It never creates an account. |
| Medium (usability) | On Firestore, an accepted family link disappeared for the person who accepted it, a declined one stayed on the other person's list, and adding someone twice made two. On both, ending a link left the other person's copy. | Links are stored once per person, shown to both, and ended for both. Links accepted earlier are shown again without a migration. |
| Low (accessibility) | Twelve tap-outside-to-close areas had no name for screen readers. | Each is a named button, such as "Close activity form". |
| Style | "Login", "Log In" and "Log out" next to "Sign in" and "Sign out"; 56 labels with three dots where others use an ellipsis; "Rental Cars", "Accommodation" and "Refundable By" in the trip wizard; emails that called the app "Shared Trip Planner". | "Sign in" and "Sign out", "…", "Car Rentals", "Lodging", "Refund By" and "WanderBunnies" throughout. |

`server/__tests__/leavingTrip.test.ts` covers the server fixes. Its trip and family tests fail on Firestore without them.

Items already deleted by the leave-trip fault cannot be recovered by this change.

## Left as is

- Public blog media include the uploader's internal user ID, which is used to build storage paths. It identifies no one outside the app.
- The browser session in `localStorage` and the permissive hosting CSP remain as described in the [first review](app-privacy-security-review-2026-12-20.md).

## Tests

`server/__tests__/reviewHardening.test.ts` covers the session email, the headers and the blog-engagement error answers. It passes on pg-mem and on the Firestore emulator, together with the revocation, blog-engagement and account-ownership suites.
