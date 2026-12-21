# AI launch punch list

[Operations guides](README.md) · [Feature activation](feature-activation.md) · [Outside assistants](../agents.md) · [Daily reviews](../daily-trip-reviews.md)

What still has to be done by hand before travelers can connect Claude, ChatGPT or Gemini and get daily reviews. Written 2026-12-19. Work top to bottom: later steps depend on earlier ones. Commands are PowerShell, run from the repository root.

## 1. Before deploying

- [ ] **Review and commit the changes** on the `Update-AI` branch. **Do not merge yet: a push to `main` deploys straight to production**, even when tests fail ([details](../production-deployment-guide.md#automatic-deploy-on-push-to-main)). The new features stay hidden behind flags, but the rest of the code goes live.
- [ ] **Sign off the security review.** Claude reviewed all six areas on 2026-12-19 and fixed six findings, one of them serious ([record](../agents.md#security-review)). Because Claude also wrote part of the code, have a person confirm the fix for finding 1 and accept the listed risks before step 4. An outside reviewer is worth it for the sign-in code.
- [ ] **Approve the privacy notice.** Version 3.5 is drafted in `docs/legal/privacy-policy.md`. It covers daily reviews and draft imports, excludes booking notes from external draft reads, clarifies personal information in traveler-written text, and sets 30-day retention for revoked consent records. Read sections 2, 5, 8, 10 and 11, get legal advice if you normally do, and set the effective date (now December 20, 2026) to the day you publish. Then run `npm run build:legal`. **The next production deploy publishes it.**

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

  Choose this address once. Changing it later makes everyone reconnect. **If you plan to be listed in the app directories, set up `api.wander-bunnies.com` first** ([section 7](#7-official-listings)). Also put both values wherever your deploys read their environment from, so the next deploy keeps them.
- [ ] **Set the worker secret.** If email import already works in production, `INGESTION_WORKER_SHARED_SECRET` exists and you can reuse it. Otherwise create a long random value and add it to the secret list your deploy scripts use. A secret added only in the Cloud Run console is lost on the next scripted deploy.
- [ ] **Set up the AI provider.** Check the itinerary provider and model in Admin → AI Operations, and set a spending limit there and with the provider. Daily reviews use this account, not the traveler's own ChatGPT, Claude or Gemini subscription.

## 3. Deploy

- [ ] **Deploy to test, then promote**, following the [PowerShell checklist](../production-deployment-guide.md#quick-powershell-checklist-test-then-production). The test site needs its own values for step 2. Merge to `main` after that.
- [ ] **Deploy the Firestore indexes and wait until all of them say Enabled** in the Firebase console. Daily reviews fail without `trip_review_schedules`.

  ```powershell
  .\scripts\deploy-firestore-indexes.ps1
  ```

- [ ] **Verify connection management and cleanup.** Apply Postgres migration `20261220_agent_grant_retention.sql` where applicable. Also apply `20261221_sessions_valid_after.sql` and `20261222_password_resets.sql` where applicable. Keep `INGESTION_RETENTION_ENABLED` on. In staging, disconnect a connection with `agent_mcp_server` off, re-enable it and verify the old token remains rejected. The Privacy Notice and generated pages must show version 3.5 and Account → Preferences.
- [ ] **Confirm the Hosting rewrites are live.** This must print JSON or a 404 error, never the app's web page:

  ```powershell
  curl.exe -s https://wander-bunnies.com/.well-known/oauth-protected-resource/mcp
  ```

## 4. Turn it on (Admin → Feature flags)

Changes take up to a minute.

- [ ] `itinerary_drafts`: on. From then on the built-in generator saves a draft to review instead of writing to the trip.
- [ ] `ai_itinerary_generation`: check that it is on.
- [ ] `agent_mcp_server`: on, after the security sign-off. Run the command above again; it must now print JSON that names the address from step 2.
- [ ] Leave `agent_direct_apply`, `agent_share_requests`, `agent_a2a_server` and `agent_a2a_planners` **off**.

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
- [ ] **Create the daily cleanup job.** The notice promises deletion after 30 days. The server's own 24-hour timer only fires if one instance stays up that long, which Cloud Run does not guarantee.

  ```powershell
  $WorkerSecret = 'the INGESTION_WORKER_SHARED_SECRET value'

  gcloud scheduler jobs create http data-retention `
    --schedule="30 8 * * *" `
    --uri="$RunUrl/api/internal/ingestion/retention/run" `
    --http-method=POST `
    --headers="Content-Type=application/json,X-Ingestion-Worker-Secret=$WorkerSecret" `
    --message-body='{}' `
    --attempt-deadline=600s `
    --time-zone=UTC `
    --location=us-east4

  Remove-Variable WorkerSecret
  ```

  Run it once with `gcloud scheduler jobs run data-retention --location us-east4`. The log should show a 200, and the `RETENTION_TICK_RUN` audit entry should have an empty `failedSteps` and a `revokedAgentGrantsPruned` count. A 503 means a step failed; the entry names it. The first run also deletes everything that is already past its retention.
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
- [ ] Disconnect in Account → Preferences → Connected apps. The assistant's next request fails.

While you are there:

- [ ] **Compare the setup steps** shown in the app with each vendor's current menus. The text is in `server/src/agents/assistants.ts`.
- [ ] **Check the free plans.** Vendors change which plans allow custom connectors and Gmail. Test a free account of each, and correct the notes in the same file before telling travelers it works.

## 7. Official listings

Do this after section 6 passes. What the code already does for it is in [Directory listings](../agents.md#directory-listings).

### A permanent sign-in address

Do this before submitting anywhere: changing it later disconnects everyone. Cloud Run cannot map a domain in `us-east5`, so `api.wander-bunnies.com` needs a Google load balancer. **It has a monthly cost even without traffic**; check the price first.

- [ ] **Create the load balancer:**

  ```powershell
  gcloud compute addresses create wb-api-ip --network-tier=PREMIUM --ip-version=IPV4 --global
  gcloud compute network-endpoint-groups create wb-api-neg --region=us-east5 --network-endpoint-type=serverless --cloud-run-service=travel-itinerary-app
  gcloud compute backend-services create wb-api-backend --load-balancing-scheme=EXTERNAL_MANAGED --global
  gcloud compute backend-services add-backend wb-api-backend --global --network-endpoint-group=wb-api-neg --network-endpoint-group-region=us-east5
  gcloud compute url-maps create wb-api-map --default-service wb-api-backend
  gcloud compute ssl-certificates create wb-api-cert --domains api.wander-bunnies.com
  gcloud compute target-https-proxies create wb-api-proxy --ssl-certificates=wb-api-cert --url-map=wb-api-map
  gcloud compute forwarding-rules create wb-api-https --load-balancing-scheme=EXTERNAL_MANAGED --network-tier=PREMIUM --address=wb-api-ip --target-https-proxy=wb-api-proxy --global --ports=443
  gcloud compute addresses describe wb-api-ip --format="get(address)" --global
  ```

- [ ] **Add a DNS A record** for `api.wander-bunnies.com` with the address the last command prints. The certificate is issued only after that. Wait until `curl.exe -s https://api.wander-bunnies.com/api/healthz` answers.
- [ ] **Do not restrict Cloud Run to the load balancer.** Firebase Hosting and the review job still call it directly.
- [ ] **Switch the address:**

  ```powershell
  gcloud run services update travel-itinerary-app --region us-east5 `
    --update-env-vars "AGENT_ISSUER_URL=https://api.wander-bunnies.com/oauth,AGENT_PROXY_HOPS=2"
  ```

  Put both values wherever your deploys read their environment from. Then connect one assistant again and check that it works.

### What every directory needs

- [ ] **Decide who publishes.** The terms name Tristan Duerk as an individual. Use the same identity everywhere.
- [ ] **Create the reviewer account.** Register a new account with an address you control, confirm the email and set the date of birth. Then fill it with a sample trip. Run this again if the trip has ended:

  ```powershell
  $env:REVIEWER_EMAIL = 'the address'
  $env:REVIEWER_PASSWORD = 'a password used nowhere else'
  npm run reviewer:seed -- https://wander-bunnies.com
  Remove-Item Env:REVIEWER_EMAIL, Env:REVIEWER_PASSWORD
  ```

- [ ] **Have these ready:** the connector address `https://wander-bunnies.com/mcp`, the guide `https://wander-bunnies.com/ai-assistants.html`, the privacy, terms and support pages, and the app icon (Google wants 512 by 512 pixels, at most 1 MB).

### Claude

- [ ] On a paid plan, open `claude.ai/directory/manage` and submit an **MCP connector**. It is listed as Community by default; Anthropic decides which listings become Verified. Never put the reviewer password in the portal; they ask by email if they need it.

### ChatGPT

- [ ] **Ask OpenAI about age.** Their plugins must suit people aged 13 to 17, and our terms require 16. Get an answer before submitting.
- [ ] **Verify your identity** in the OpenAI organization settings.
- [ ] **Prove the domain:** set `OPENAI_APPS_CHALLENGE_TOKEN` to the token the portal shows, and deploy Hosting so the new address is live.
- [ ] **Submit** with the reviewer account, five positive and three negative test cases, and a short screen recording. Run every case with the reviewer account first.
- [ ] After approval, choose **Publish**. New tools later stay hidden until OpenAI approves them.

### Gemini

- [ ] **Apply for the preview** at `https://connected.google.com/console/help/?apply`.
- [ ] **Check the category list for Travel before choosing.** The category can never be changed. "Local services & reservations" was the closest one published in December 2026.
- [ ] **Prove the domain:** set `GOOGLE_CONNECTED_APPS_VERIFICATION_JSON` to the JSON the console gives.
- [ ] **Choose "Pre-registered" for OAuth** and add the client as described in [Directory listings](../agents.md#directory-listings). The value holds a secret, so store it as a secret, not a plain variable.
- [ ] Test in Gemini Apps Developer Mode, then **Send for review** and **Publish**.

### After each approval

- [ ] Add the listing's address to `ASSISTANT_LISTING_URLS_JSON`, for example `{"claude":"https://claude.ai/directory/..."}`. The app then offers the listing instead of the custom-connector steps.

## If something goes wrong

- Assistants: turn off `agent_mcp_server`. Existing connections are kept but cannot do anything.
- Daily reviews: `gcloud scheduler jobs pause trip-reviews --location us-east4`.
- Drafts: turn off `itinerary_drafts`. The generator goes back to writing directly to trips.
