# Admin reference

[README](../README.md) · [Documentation hub](README.md) · [Manual administration runbook](operations/manual-administration.md) · [Rollout testing](operations/rollout-testing.md)

For ordered operator actions, expected results and recovery steps, start with the manual administration runbook. This page describes the available surfaces and contracts. Reviewed against code on 2026-11-08.

## Access model

- Admin APIs live under `/api/admin/*`.
- Admin UI lives under `/admin/*` on web and is only shown to admin users.
- UI visibility is not authorization. Every admin API still requires server-side RBAC.

Bootstrap admin status is checked on successful authentication and granted if absent for:

- `bryan.duerk@gmail.com`
- `tristan.duerk@gmail.com`

Email matching is case-insensitive and normalized before comparison. Bootstrap accounts are also restored to Pro by `ensureAdminBootstrap`; a manual role/tier change to one of these accounts may be reversed at its next authentication.

## Admin pages

| Page | Route | API responsibilities |
|---|---|---|
| Users | `/admin/users` | Search by email, name, or user ID; grant/revoke admin; change tiers with reason |
| Tiers | `/admin/tiers` | View and edit tier limits and feature entitlements |
| Features | `/admin/features` | Toggle feature flags with reason; edit user cohorts for flags that support them (`GET\|PUT /api/admin/features/:key/cohort`; see [cohort procedure](operations/manual-administration.md#limit-a-feature-to-a-cohort)) |
| User Data | `/admin/user-data` | Aggregate user counts, trip counts, AI usage, token usage, and API-call summaries |
| Audit Log | `/admin/audit-log` | Review who changed what and when |
| Billing | `/admin/billing` | Manage Premium pricing, trial, grace period, tax, promotion codes, and checkout |
| Ingestion Ops | Admin panel section | Review ingestion volume, stage outcomes, duplicate rate, retries, and estimated LLM cost |
| AI Operations | `/admin/ai-ops` | Provider/model routing and AI operational views |
| Packing Defaults | Admin panel section | Universal packing presets |
| API Limits | Admin panel section | Configured rate limits and current usage |
| Cost Estimator | Admin panel section | Projected cost, recorded spend, hosting and break-even |
| Metrics | Admin panel section | In-process counters and cache behavior |
| Analytics | Admin panel section | Privacy-suppressed aggregate product reports |
| Privacy Requests | Admin panel section | Rights-request deadlines and erasure jobs |
| Reports | Admin panel section | Reported comments, posts, photos, videos and people; hide, restore, remove, dismiss, and suspend posting |
| Itinerary Templates | Admin panel section | Import and manage itinerary templates |

The section inventory is defined in `app/tabs/AdminTab.tsx`; only routes declared in `app/navigationConfig.ts` have dedicated deep links. Open other sections through the Admin panel. The client handles web routes and native section navigation. Changes to roles require a fresh JWT to reliably verify the new session role. The role endpoint prevents self-demotion.

## Admin bypass rules

Admins bypass:

- active-trip limits
- traveler limits
- AI usage limits
- past-trip end-date restrictions

Admins do not bypass:

- feature flags
- JWT authentication
- `/api/admin/*` RBAC

## Audit logging

The following mutations must write audit log entries:

- admin bootstrap grants
- user tier changes
- admin role changes
- tier limit edits
- tier entitlement edits
- feature flag edits

Each audit row stores actor, target, before state, after state, reason, and timestamp.

## User data reporting

The admin user-data API supports:

- `window=7d`
- `window=30d`
- `window=all-time`

Metrics currently exposed per user:

- current tier
- total trips visible to the user
- trip creations
- successful itinerary generations
- tokens used
- API-call summary keyed from `api-limits.yaml`

## Ingestion observability

When `feature_ingest_admin_observability` is enabled, the admin UI exposes ingestion widgets for:

- ingestion volume by source and tier
- parse success and failure rate by stage
- duplicate rate
- low-confidence rate
- average processing latency by stage
- retry count and dead-letter count
- LLM token usage and estimated cost by model/provider
- quota consumption by user and tier
- Gmail auth failure count
- webhook signature failure count
- cost per user

Use pagination for large result sets.

## Cost ledger and invoice reconciliation

Provider spend is settled per attempt in `provider_cost_ledger` (see the [analytics plan, Phase 3](implementation-plans/analytics-upgrade.md#phase-3-cost-metering-performance-monitoring-and-metricsts-fixes)).

- `GET /api/admin/costs/ledger?month=YYYY-MM` returns an aggregate monthly report:
  - totals by provider and by feature;
  - attribution and pricing coverage;
  - median/p95 direct cost per user;
  - reconciliation against any recorded invoices.

  Add `sharedCostUsd` (and optionally `activeAccounts`) to include the `allocation_v1` shared-cost split. No user IDs are returned.
- `PUT /api/admin/costs/invoices/:provider/:month` with `{ invoicedAmount, creditsAmount?, currency?, fxRateToUsd?, notes?, reason }` records a provider invoice and writes a `PROVIDER_INVOICE_RECORDED` audit entry. Amounts are in the invoice currency; `fxRateToUsd` must be 1 for USD.
- Unknown-priced attempts are counted separately and never treated as $0. Fix them by adding the provider or model price to `server/config/api-limits.yaml`.
- `GET /api/admin/metrics` now also returns `counterSeries` (per-label counters) and `timings` (latency histograms with p50/p95). `/metrics` exports the same data as Prometheus counters and histograms.

## Privacy rights requests and erasure jobs

See the [analytics plan, Phase 4](implementation-plans/analytics-upgrade.md#phase-4-rights-retention-and-policy--web-page-deliverables). The step-by-step procedure is in the [runbook](analytics-runbook.md#privacy-rights-requests).

Admin → **Privacy Requests** is the UI for everything below. Its **Requests** tab lists active requests overdue-first with a banner, records new ones and applies status changes or the extension, all with a required reason. Its **Erasure jobs** tab shows each job's step progress and failed steps.

- **Self-service first.** Users can export their data, delete analytics data, and delete their account in the app. Log a request here only when it arrives another way (usually email to support@wander-bunnies.com) or needs manual work, such as rectification, objection, restriction, or an appeal.
- `POST /api/admin/privacy/rights-requests` with `{ requestType, jurisdiction, channel?, receivedAt?, accountUserId?, notes?, reason }`:
  - `requestType` is one of `access`, `rectification`, `erasure`, `restriction`, `objection`, `portability`, `opt_out`, `appeal`.
  - `jurisdiction` is one of `GDPR`, `UK_GDPR`, `CCPA`, `US_STATE`, `OTHER`.
  - The due date is computed for you: one calendar month for GDPR/UK GDPR, 45 days for CCPA/US states, 30 days otherwise.
  - A known account is stored only as a pseudonymous hash.
  - The request is written to the audit log.
- `GET /api/admin/privacy/rights-requests[?status=open]` lists requests ordered by due date, each with an `overdue` flag, plus `overdueCount`.
- `PATCH /api/admin/privacy/rights-requests/:id` with `{ status?, extend?, notes?, reason }` changes a request's status or applies the statutory extension. The extension can be applied once and moves the deadline to three months (GDPR) or 90 days (CCPA); tell the requester when you extend. `completed` and `rejected` close the request. Every change is audited.
- `GET /api/admin/privacy/erasure-jobs[?status=failed]` shows deletion jobs and their per-step results, without user IDs. Failed steps are retried by the daily retention tick (up to 5 attempts). A job that stays `failed` after that needs manual follow-up.

## Content reports and posting suspension

Admin → **Reports** is the review queue for reports people send from the app (`content_reports`; see [the social plan, step 1](social-feed-and-stories-plan.md#step-1-blocking-and-reporting)). App Store guideline 1.2 asks for timely action on reports, so check it regularly.

- **Order:** each reported comment, post, photo, video, Story or person is one entry, most-reported first. The entry shows the content, its author, the reasons and any details people added.
- **Reports never hide anything by themselves.** Hiding is always an admin decision (threat S8 in the blog threat model).
- **Actions**, each needing a written reason and each recorded in the audit log: comments, photos, videos and Stories can be **hidden** (and later **restored**); text posts can be **removed**; any entry can be **dismissed**. Hiding, removing or dismissing closes all open reports on that content; restoring does not.
- **Stories** are deleted 24 hours after they are posted, so review their reports the same day. Hiding a Story also hides copies its author added to the blog. After it has expired you can still hide those copies from its report. If there are none, the report stays but there is nothing left to hide.
- **Suspend posting** stops the author adding posts, Stories, comments, replies and uploads until you restore it. They can still read and report. You cannot suspend yourself.
- **API:** `GET /api/admin/reports?state=open|resolved`, `POST /api/admin/reports/resolve` with `{ targetKind, targetId, action, reason }`, and `PUT /api/admin/users/:id/posting-suspension` with `{ suspended, reason }`.
- **Flags:** `content_reports` turns reporting off; `user_blocking` turns blocking off. Both are on by default.

## Product analytics reports

Admin → **Analytics** shows five aggregate views over **consenting users only** (see the [analytics plan, Phase 5](implementation-plans/analytics-upgrade.md#phase-5-reporting-admin-dashboards-and-analysis)): Feature adoption, Cost, Reliability, Platform mix and Trip phase.

- **Windows:** 7, 30 or 90 days, in UTC. There are no other filters, which limits singling out individuals by comparing filtered results.
- **Suppression:** counts under 10 distinct accounts show as "—", and rates built on them are blank.
- **Excluded traffic:** admin and internal canary traffic is never counted.
- **Truncation:** a "Truncated" warning means a report hit its 50,000-event read limit. That's the signal to move to daily rollups.
- **API:** `GET /api/admin/analytics/report?days=`, `GET /api/admin/analytics/reliability?days=`, and `GET /api/admin/analytics/export.csv?days=&view=adoption|platform|trip_phase`. Every CSV download is recorded in the audit log as `ANALYTICS_REPORT_EXPORTED`.
- **Daily CSVs** of the same suppressed 30-day aggregates are written to `gs://$ANALYTICS_EXPORT_BUCKET/analytics-exports/YYYY-MM-DD/` when that environment variable is set.

