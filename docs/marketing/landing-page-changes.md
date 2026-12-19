# Landing page marketing changes

Branch: `landing-page-marketing`. Source: the "Fix before marketing" table in the *WanderBunnies marketing plan and pitch* doc (Dec 16, 2026).

## Decisions from Tristan (Dec 18, 2026)

- **Pricing:** show the live prices. Free plan vs Premium at $5/month or $35/year.
- **Mobile app:** show the App Store badge only (iPhone app id 6758962431). No Google Play badge yet.
- **Social proof:** use three real user quotes, from Sunny L., Charlotte C. and Edward N., shared with permission.
- **Email signup:** store signups in the app's own database, viewable and exportable from Admin.
- **Blog link:** skip for now. There is no central blog yet, only one public blog per trip.
- **Privacy policy:** add a section on homepage email signups, for review before it goes live.
- **Tab title:** update it to match the new headline.

## Change log

### 1. Benefit headline (High)

- Replaced the grey label "Collaborative Itinerary & Expense Management" with the Pitch section's hero copy:
  - Headline: **Group trips without the chaos.**
  - Subline: *Plan the itinerary, chat, and split costs in one shared trip.*
- Kept the big "WanderBunnies" title above it, because Google's sign-in verification wants the app name shown prominently.
- Updated the static HTML copy of the page that crawlers and Google's reviewers read (`app/scripts/export-web.js`, `app/scripts/prerender-landing.js`).
- Left out "Free to start" for now; the pricing section covers it.
- Files: `app/components/LandingPage.tsx`, `app/theme/theme.ts`, `app/scripts/export-web.js`, `app/scripts/prerender-landing.js`.

### 2. Email signup for tips and launch news (Medium): server side

- New table `marketing_signups` (Postgres migration `20261218_add_marketing_signups.sql`, plus a Firestore collection of the same name keyed by a hash of the email). One row per email, stored lowercased, with:
  - where it came from (`source`, default `homepage`)
  - the exact consent wording the person agreed to
  - an unsubscribe token for the link in every email
  - signup time, and unsubscribe time once they leave
- `POST /api/marketing/signups` (public): validates the email; always answers `{ ok: true }` so nobody can probe who is on the list. Spam protection:
  - a hidden "website" field that only bots fill in
  - a limit of 5 signups per IP address per 10 minutes
- Signing up again after unsubscribing re-subscribes the address.
- `GET /api/marketing/unsubscribe?token=…` (public): the one-click unsubscribe link to put in every marketing email.
- `GET /api/admin/marketing/signups` and `GET /api/admin/marketing/signups.csv` (admins only): list and export. The export has subscribed people only, never includes unsubscribe tokens, and guards cells against spreadsheet-formula injection.
- Tests: `server/__tests__/marketing-signups.test.ts` (8 tests).
- Note for later: sending the emails is not built. Whatever tool sends them must include each person's unsubscribe link.
- Files: `server/migrations/20261218_add_marketing_signups*.sql`, `server/src/db.postgres.ts`, `server/src/db.firebase.ts`, `server/src/db.ts`, `server/src/routes/marketingRoutes.ts`, `server/src/routes/adminMarketingRoutes.ts`, `server/src/app.ts`.
- Local testing note: server tests on `main` now need `npm run test:single -- <file>` (it adds a Node flag); plain `npx jest` fails on the new `@a2a-js/sdk` package.
- Later addition: `DELETE /api/admin/marketing/signups` (admins only, reason required) removes an address completely, for deletion requests. The audit log records a SHA-256 hash of the address, never the address itself. 9 server tests in total.

### 3. Real product visuals (High)

- Replaced the text-only "Visual Itinerary Preview" (three sample days) with four real App Store screenshots, four across on a wide screen and two across on a phone:
  - Plan your trip together
  - Every meal, ride and ticket
  - Know who owes whom
  - Turn your trip into a story
- Made web-sized copies (600px wide JPEGs, about 80 to 110 KB each) in `app/assets/landing/`. The source images are `scripts/store-screenshots/output/store-*.png`.
- Left out the "Vote on plans together" screenshot. Proposal voting is retired (see CLAUDE.md), so the homepage shouldn't advertise it.
  - **Follow-up:** App Store screenshot 4 still shows voting.
- Each screenshot already carries its own headline, so the page adds no caption. Each image has a full description for screen readers.
- Chat is not shown. None of the store screenshots covers chat.
  - **Follow-up:** add a chat screenshot to the store set and to the homepage.

### 4. One primary "Plan a trip" button (High)

- The first thing under the headline is now one large **Plan a trip** button, with "Free to start. No credit card needed." under it.
- Pressing it reveals the sign-in choices, headed "Create your free account":
  - Sign in with Google
  - Sign in with Apple (when it's enabled)
  - Sign up with email
  - Log In
- Returning users get a compact "Already have an account? **Log In**" row, so they don't have to open the choices first. It's a real button, which the end-to-end tests rely on (`app/e2e` clicks the "Log In" button).
- `app/tests/appStartup.test.tsx` now presses "Plan a trip" before "Create Account".

### 5. Pricing section (High)

- Shows Free vs Premium side by side, with Premium highlighted.
  - **Free, $0:** up to 3 active trips; up to 6 travelers per trip; shared itinerary, chat and packing lists; cost splitting and settle-up; 5 AI itineraries a month.
  - **Premium, $5 a month or $35 a year:** everything in Free; up to 250 active trips and 200 travelers per trip; unlimited AI itineraries; receipt scanning; importing bookings from email and Gmail.
- Small print under it: "Prices in US dollars. Sales tax may apply." (Stripe prices are set up tax-exclusive.)
- The limits mirror the seeded tier defaults in `docs/tiers.md`. **If you change prices or limits in Admin, update `PLANS` in `LandingPage.tsx` and the static HTML in `export-web.js` too.**
- The plan doc says "Pro"; the app's paid tier is called Premium, so the page says Premium.

### 6. Google data disclosure moved down (Medium)

- The "Google User Data Disclosure" card is unchanged in wording (Google verification needs it), but now sits just above the footer instead of mid-page.
- The purpose paragraph ("WanderBunnies is a collaborative trip-planning app…") and the five-feature list are kept for Google's homepage review. They now sit together under a new heading, "One app instead of three", below the screenshots.

### 7. App Store badge (Medium)

- Added Apple's official "Download on the App Store" badge, from Apple's marketing tools, under the main button. It links to `https://apps.apple.com/app/id6758962431`.
- It is shown on the website only; inside the iPhone app it would be pointless.
- No Google Play badge, because there is no Android release yet.

### 8. Social proof (Medium)

- New "What travelers say" section with the three quotes, word for word.

### 9. Email signup form (Medium)

- New "Get group trip tips" card. Signing up shows "Thanks! You're on the list."; errors from the server, such as hitting the rate limit, are shown in place.
- The consent line under the form reads "Trip-planning tips and launch news, now and then. Unsubscribe any time." and links the Privacy Policy. The server stores the same wording with each signup.
- Admin → **Email Signups**:
  - shows subscribed and unsubscribed counts and lists every signup
  - downloads a CSV of current subscribers
  - deletes an address, with a required reason, for privacy requests
- Tests: `app/tests/landingPage.test.tsx` (6) and `app/tests/adminEmailSignupsSection.test.tsx` (3).

### 10. Blog link (Low): skipped

- Skipped by decision. Revisit when there is a central blog for search content.

### 11. Privacy policy (needs your review)

- `docs/legal/privacy-policy.md` is now **version 3.3, effective December 18, 2026**. `app/public/privacy.html` and `server/src/legal/privacyPolicyHtml.ts` were regenerated with `node scripts/build-legal-pages.mjs`.
- Added three rows:
  - **Section 2:** what an email signup collects. The IP address is used only in hashed form for rate limiting.
  - **Section 3:** the purpose ("tips and launch news to people who asked"), with consent as the legal basis.
  - **Section 10:** retention. Kept until you unsubscribe; after that only the address and the unsubscribe date, so we don't email you again; deleted on request.
- Updated the "What changed in this version" summary.
- **Please read these rows before this ships.** It's a legal text, and you may want a different effective date.

### 12. Browser title and link previews

- The browser tab and the link-preview title now read "WanderBunnies | Group trips without the chaos" (`app/App.tsx`, `app/scripts/export-web.js`).
- The link-preview description is now the Pitch one-liner: "WanderBunnies is the group trip app that keeps the plan, the chat and the money in one place."

### 13. Static HTML for crawlers and Google's reviewers

- `app/scripts/export-web.js` puts a plain-HTML copy of the homepage in the page until the app loads. It now matches the new page:
  - headline and subline
  - Plan a trip button
  - App Store link
  - purpose paragraph and features
  - quotes and pricing
  - Google disclosure
  - footer
- `app/scripts/prerender-landing.js` is not used by any build step; only its headline was updated.

### Supporting changes

- Kept `main`'s switch of the homepage to the shared scroll component (`SharedScrollView`); my first rewrite had dropped it.
- Gave the hidden anti-bot field a text color, so the dark-mode contrast test passes.
- The ✓ marks in the pricing lists go through `IconText`, as the icon test requires.

- `app/jest.config.js` now maps image files (`.png`, `.jpg`, `.svg`…) to a stub (`app/tests/__mocks__/fileMock.js`), so tests can render screens that use images.
