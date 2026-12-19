# AI launch punch list

[Operations guides](README.md) · [Feature activation](feature-activation.md) · [Outside assistants](../agents.md) · [Daily reviews](../daily-trip-reviews.md)

What still has to be done by hand before travelers can connect Claude, ChatGPT or Gemini and get daily reviews. Written 2026-12-19. Work top to bottom: later steps depend on earlier ones. Commands are PowerShell, run from the repository root.

## 1. Before deploying

- [ ] **Review and commit the changes** on the `Update-AI` branch. **Do not merge yet: a push to `main` deploys straight to production**, even when tests fail ([details](../production-deployment-guide.md#automatic-deploy-on-push-to-main)). The new features stay hidden behind flags, but the rest of the code goes live.
- [ ] **Sign off the security review.** Claude reviewed all six areas on 2026-12-19 and fixed six findings, one of them serious ([record](../agents.md#security-review)). Because Claude also wrote part of the code, have a person confirm the fix for finding 1 and accept the listed risks before step 4. An outside reviewer is worth it for the sign-in code.
- [ ] **Approve the privacy notice.** Version 3.3 is drafted in `docs/legal/privacy-policy.md`. It adds daily reviews and what an assistant may save in a draft. Read sections 2, 5, 8, 10 and 11, get legal advice if you normally do, and set the effective date (now December 19, 2026) to the day you publish. Then run `npm run build:legal`. **The next production deploy publishes it.**

## 2. Configure production

- [ ] **Find the Cloud Run address.** You need it twice below.

  ```powershell
  $RunUrl = gcloud run services describe travel-itinerary-app --region us-east5 --format 'value(status.url)'
  $RunUrl
  ```

- [ ] **Set the assistant addresses.** The sign-in server must use the Cloud Run address (or an API domain that points straight at Cloud Run), because Firebase Hosting drops the cookies it needs.

  ```powershell
  gcloud run services update travel-itinerary-app --region us-east5 `
    --update-env-vars "AGENT_ISSUER_URL=$RunUrl/oauth,MCP_RESOURCE_URL=https://wander-bunnies.com/mcp"
  ```

  Choose this address once. Changing it later makes everyone reconnect. Also put both values wherever your deploys read their environment from, so the next deploy keeps them.
- [ ] **Set the worker secret.** If email import already works in production, `INGESTION_WORKER_SHARED_SECRET` exists and you can reuse it. Otherwise create a long random value and add it to the secret list your deploy scripts use. A secret added only in the Cloud Run console is lost on the next scripted deploy.
- [ ] **Set up the AI provider.** Check the itinerary provider and model in Admin → AI Operations, and set a spending limit there and with the provider. Daily reviews use this account, not the traveler's own ChatGPT, Claude or Gemini subscription.

## 3. Deploy

- [ ] **Deploy to test, then promote**, following the [PowerShell checklist](../production-deployment-guide.md#quick-powershell-checklist-test-then-production). The test site needs its own values for step 2. Merge to `main` after that.
- [ ] **Deploy the Firestore indexes and wait until all of them say Enabled** in the Firebase console. Daily reviews fail without `trip_review_schedules`.

  ```powershell
  .\scripts\deploy-firestore-indexes.ps1
  ```

- [ ] **Confirm the Hosting rewrites are live.** This must print JSON or a 404 error, never the app's web page:

  ```powershell
  curl.exe -s https://wander-bunnies.com/.well-known/oauth-protected-resource/mcp
  ```

## 4. Turn it on (Admin → Feature flags)

Changes take up to a minute.

- [ ] `itinerary_drafts`: on. From then on the built-in generator saves a draft to review instead of writing to the trip.
- [ ] `ai_itinerary_generation`: check that it is on.
- [ ] `agent_mcp_server`: on, after the security sign-off. Run the command above again; it must now print JSON that names the address from step 2.
- [ ] Leave `agent_direct_apply`, `agent_a2a_server` and `agent_a2a_planners` **off**.

## 5. Schedule the daily reviews

Deploying does not create this job. Without it, travelers can switch reviews on but nothing runs.

- [ ] **Create the job.** It calls Cloud Run directly, because a review can take longer than Firebase Hosting allows. Cloud Scheduler does not offer `us-east5`, so it runs in `us-east4`.

  ```powershell
  $WorkerSecret = 'the INGESTION_WORKER_SHARED_SECRET value'

  gcloud scheduler jobs create http trip-reviews `
    --schedule="*/5 * * * *" `
    --uri="$RunUrl/api/internal/ingestion/trip-reviews/run" `
    --http-method=POST `
    --headers="Content-Type=application/json,X-Ingestion-Worker-Secret=$WorkerSecret" `
    --message-body='{}' `
    --attempt-deadline=600s `
    --time-zone=UTC `
    --location=us-east4

  Remove-Variable WorkerSecret
  ```

- [ ] **Allow requests of 10 minutes** on Cloud Run: `gcloud run services update travel-itinerary-app --region us-east5 --timeout=600`
- [ ] **Run it once:** `gcloud scheduler jobs run trip-reviews --location us-east4`. The Cloud Run log should show a 200. A 403 means the secret does not match. A 503 means the secret is not set, or a review failed (the trip's review panel shows why).
- [ ] **Try a real review.** On a test trip, switch on the daily review for a few minutes from now. One private draft should appear and the trip itself should not change. Dismiss one idea and check that it is not suggested the next day.

## 6. Test with the real assistants

Only automated tests have been run so far. No real assistant has connected yet. Use a test trip and a test Gmail account with a hotel and a flight confirmation, and record results in the [compatibility table](../agents.md#compatibility-results).

Connect with **MCP Inspector** first (`npx @modelcontextprotocol/inspector`), because it shows errors most clearly. Then repeat the list below for **Claude**, **ChatGPT** and **Gemini**:

- [ ] Connect, choose one trip on the consent page, and check that it cannot see your other trips.
- [ ] "Add my hotel and flight from Gmail to this trip." Both appear as proposals and become **Booked** only after you accept them.
- [ ] Ask for the same import again. It must not create duplicates.
- [ ] "Create a new trip from these emails." The trip appears in the group you chose, with the right destination.
- [ ] "Suggest something for today" on a trip that is under way. The date and time zone are right.
- [ ] "Move the trip two days later." It appears under **Suggested trip changes** and nothing moves until you accept.
- [ ] Disconnect in Account → Privacy → Connected apps. The assistant's next request fails.

While you are there:

- [ ] **Compare the setup steps** shown in the app with each vendor's current menus. The text is in `server/src/agents/assistants.ts`.
- [ ] **Check the free plans.** Vendors change which plans allow custom connectors and Gmail. Test a free account of each, and correct the notes in the same file before telling travelers it works.

## If something goes wrong

- Assistants: turn off `agent_mcp_server`. Existing connections are kept but cannot do anything.
- Daily reviews: `gcloud scheduler jobs pause trip-reviews --location us-east4`.
- Drafts: turn off `itinerary_drafts`. The generator goes back to writing directly to trips.
