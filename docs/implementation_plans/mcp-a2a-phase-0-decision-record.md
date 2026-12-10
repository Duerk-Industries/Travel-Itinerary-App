# MCP and A2A Integration — Phase 0 Decision Record

**Spec:** [mcp-a2a-agent-integration-plan.md](mcp-a2a-agent-integration-plan.md) §14. **Task list:** [mcp-a2a-implementation-plan-for-llm-coding.md](mcp-a2a-implementation-plan-for-llm-coding.md) Phase 0.
**Recorded:** 2026-12-10. **Status:** spike complete. **Owner decisions (2026-12-10):** authorization server = **`oidc-provider`** (Option A, with a Jest 30 upgrade before Phase 2); runtime = **`node:22-bookworm-slim`**, `engines.node >=22`; retention = **the §0.6 defaults as proposed**. Still open: the client matrix (**NEEDS ACCOUNTS**) and the optional staging write-ceiling check.

Spike code ran in an isolated scratch project with this repo's `server/tsconfig.json` and `server/tsconfig.jest.json`. No spike code is merged.

---

## 0.1 SDK record

| Package | Version | Module format | Result |
|---|---|---|---|
| `@modelcontextprotocol/server` | **2.5.0** (published 2026-12-08) | dual: `.cjs` + `.mjs` | Compiles under `module: CommonJS` and runs from `dist/` |
| `@modelcontextprotocol/node` | **2.1.2** | dual | `toNodeHandler` adapts the SDK's fetch-style handler to Express 4 `req`/`res` |
| `@modelcontextprotocol/express` | **2.0.2** | dual | `requireBearerAuth`, `mcpAuthMetadataRouter`; peer `express ^4.18 \|\| ^5` |
| `@modelcontextprotocol/client` | **2.5.0** | dual | Test-only (integration suites) |
| `@a2a-js/sdk` | **1.3.0** | dual: `.cjs` + `.js` | Compiles and runs; Express adapter peer `express ^4.21.2 \|\| ^5.1` |
| `zod` | 4.3.6 (existing) | — | MCP v2 depends on `zod ^4.2`. `.strict()` objects publish `additionalProperties: false`, and unknown fields return `isError: true` |
| transitive `jose` | 6.x | **ESM only** | See the runtime constraint below |
| `oidc-provider` (candidate, 0.3) | 9.16.1 | **ESM only**, Koa-based | Mounts in Express through `provider.callback()` |

Do **not** use the v1 package `@modelcontextprotocol/sdk` (1.32.2). Its latest protocol revision is 2025-11-25, while v2 implements 2026-07-28.

**What ran (Node 24.13 and Node 20.19.0, compiled CommonJS):**

- MCP without a token → `401` with `WWW-Authenticate: Bearer … resource_metadata="…/.well-known/oauth-protected-resource/mcp"`. `GET /mcp` → `405`.
- MCP legacy client (2025-11-25 `initialize`) and a modern client pinned to **2026-07-28** (`server/discover`) both list and call tools against **one** `createMcpHandler({ legacy: 'stateless' })` endpoint. `authInfo` from `requireBearerAuth` reaches the tool handler in both modes.
- A 256 KiB payload goes through a route-level `express.json({ limit: '320kb' })`.
- A2A 1.0: Agent Card served, `SendMessage` returns a completed Task with a DataPart artifact, and raw JSON-RPC `GetTask` works. A request without the `A2A-Version: 1.0` header is treated as 0.3 and rejected with `-32009 VERSION_NOT_SUPPORTED`.
- `oidc-provider`: discovery advertises `registration_endpoint`, `code_challenge_methods_supported: ["S256"]` and `client_id_metadata_document_supported: true`. A DCR request for a public PKCE client returns `201`.

**Integration rules found in the spike (each becomes a Phase 2 coding rule):**

1. **Parsed body must be passed through.** After `express.json()`, call `toNodeHandler(handler)(req, res, req.body)` explicitly. Mounted directly as Express middleware, the third argument is `next`, which the adapter ignores, so it re-reads an already-consumed stream and returns JSON-RPC `-32700 Parse error`.
2. Use `createMcpHandler(factory, { legacy: 'stateless' })`. Each request builds a fresh `McpServer`, with no process-local session, which suits Cloud Run (spec §7). GET and DELETE get `405` automatically in legacy mode.
3. A2A clients must send `A2A-Version: 1.0`. Leave the SDK's `legacyCompat` (0.3) **off**.

### Runtime constraint (blocking for Phase 2 and Phase 5)

`jose` 6 is ESM-only. Both SDKs `require()` it from their CommonJS builds, which works only where Node supports `require(esm)` without a flag:

| Runtime | Result |
|---|---|
| Node 24.13 | ✅ |
| Node 20.19.0 | ✅ |
| Node 20.18.0 | ❌ `ERR_REQUIRE_ESM` (from `@a2a-js/sdk` loading `jose`) |
| Jest 29.7 (repo today) | ❌ `Must use import to load ES Module`. Jest's module loader refuses ESM before any transform runs. |
| Jest 29.7 + `moduleNameMapper: { '^jose$': 'jose-cjs' }` (alias of `jose@5`) | ✅ MCP and A2A suites pass. ❌ `oidc-provider` still fails (it is ESM itself). |
| Jest 30 | ✅ All spike suites pass with no mapping, including `oidc-provider` |

`server/Dockerfile` uses the floating tag `node:20-bookworm-slim`. **Required:** pin a runtime with `require(esm)` support. **OWNER DECISION:** either `node:20.19-bookworm-slim` (minimal change, but Node 20 reached end of life in April 2026) or `node:22-bookworm-slim` (recommended). Either way, set `engines.node` to match.

---

## 0.2 Protocol pins

| Protocol | Pin | Also accepted | Notes |
|---|---|---|---|
| MCP | **2026-07-28** (modern, stateless, `server/discover`) | 2025-11-25, 2025-06-18 and 2025-03-26 through the SDK's legacy stateless fallback | One `/mcp` endpoint serves both, and current clients still mostly negotiate 2025-11-25. Do not use features only available in the modern revision (subscriptions/listen, input-required) on the main path. They need the SDK's in-process event bus, which is not multi-instance safe. |
| MCP auth | 2026-07-28 authorization: protected-resource metadata, PKCE S256, resource indicators, **CIMD preferred, DCR kept** for Gemini | — | The v2 client docs mark DCR as deprecated in favor of CIMD as of 2026-07-28, which confirms keeping both (spec §12 decision 1). |
| A2A | **1.0.0**, JSON-RPC binding, methods `SendMessage` / `GetTask` / `CancelTask` (plus `SendStreamingMessage` only if streaming is ever declared) | none | Wire JSON uses proto-JSON: `"state": "TASK_STATE_COMPLETED"`, `"role": "ROLE_USER"`, and parts as `{ "data": … }` or `{ "text": … }`. The SDK's TypeScript objects use numeric enums and `content.$case`, so convert only through the SDK. |

---

## 0.3 Authorization server and client matrix

### Finding

MCP SDK v2 **removed the authorization-server router**. v1's `mcpAuthRouter`/`OAuthServerProvider` are gone, and v2 ships only resource-server pieces (`requireBearerAuth`, `mcpAuthMetadataRouter`, `verifyBearerToken`). So the spec's proposal 1(a), "use the MCP SDK auth router with a DB-backed provider", is no longer available, short of building on the deprecated v1 package, which the spec rules out.

### Options

| Option | What we build | Pros | Cons |
|---|---|---|---|
| **A. `oidc-provider` 9.x** (panva; OpenID-certified; actively maintained) | A persistence adapter (`upsert`/`find`/`consume`/`destroy` with TTL, one model per collection) for Firestore and Postgres; consent "interaction" endpoints that hand off to our `/oauth/consent` screen; `findAccount` against our users; resource-server config for `/mcp` and `/a2a` | Built-in DCR, **CIMD (draft-03)**, PKCE-only, RFC 8707 resource indicators, refresh rotation with reuse detection, revocation and discovery. All security-critical code is maintained upstream. No vendor cost. | ESM-only and Koa internally, so it **needs Jest 30** for in-process tests. CIMD is an experimental feature, so breaking changes can arrive in minor versions: pin it and acknowledge the version. The adapter and interaction glue are still security-sensitive code that needs review. |
| **B. Hosted identity provider** with MCP support (e.g. WorkOS AuthKit, Auth0, Stytch, Descope) | Federate WanderBunnies login into the provider ("bring your own login" flows), and verify its tokens in `authenticateAgent` | The least OAuth code to own. The vendor keeps up with DCR and CIMD and client quirks. | Monthly cost, and a vendor in the login path. Grants, trip selection and revocation still live in our DB, so two sources of truth have to stay in step. Revocation latency depends on token introspection versus JWT expiry. |
| C. Write it ourselves on the v1 router or from scratch | Everything | — | Ruled out by spec §13. |

**Recommendation: Option A (`oidc-provider`)**. It keeps grants, trips and revocation in one database, meets the spec's "maintained library" bar, and costs nothing. Its only structural cost, Jest 30, is a worthwhile upgrade anyway. **OWNER DECISION.**

If A is chosen, add a **Phase 2 prerequisite task**: upgrade the repo's Jest 29 to Jest 30 (`jest`, `@types/jest`, `ts-jest` peer range, and `jest-environment-jsdom` for `app/`). Do it as its own PR, run the full app and server suites before and after, and record the counts. It is independent of Phase 1 and can be done any time before Phase 2.

### Client matrix — NEEDS ACCOUNTS

This cannot be filled in from the repository. It must be filled in by someone signed in to each product, against a staging deployment with Phase 2 behind its flag. Until then the matrix is unverified, and **Phase 2's exit criteria remain the gate**.

| Client | Account/plan used | Registration (CIMD / DCR / pre-registered) | Protocol revision negotiated | Tools | Resources | Prompts | Elicitation | Notes |
|---|---|---|---|---|---|---|---|---|
| Claude Desktop | | | | | | | | |
| claude.ai (web) | | | | | | | | |
| ChatGPT (developer mode) | | | | | | | | |
| Gemini (custom connectors) | | | | | | | | |

Procedure: point each client at `https://<staging>/mcp`, complete OAuth, run `list_trips` and `get_trip_context`, and capture the `MCP-Protocol-Version` header and registration method from server logs (metadata only). Record the date, plan, region and any workspace or admin enablement required.

---

## 0.4 Schema and persistence mapping

Evidence: `server/src/types.ts` (`Activity`, `ItineraryDetail`, `Itinerary`, `Trip`), `services/itineraryAsyncService.ts` (`persistResult`), `services/planningBundleInventory.ts`, `app/utils/tripDates.ts` (`nextMonthStart`), and `routes/tripRoutes.ts` (`shiftEstimatedItems`).

### Trip modes

| Mode | How to detect | `days[].date` | `days[].dayNumber` |
|---|---|---|---|
| **Dated** | `startDate` and `endDate` set, `startMonth` null | Required; checked with `assertDay` | Optional; must equal `date − startDate + 1` |
| **Month-only** | `startMonth > 0` (the stored `startDate` is a **placeholder** from `nextMonthStart`: the 1st of the month) | Omitted or null | Required, `1..durationDays` (≤ 60) |

**Persistence for month-only trips:** store `Activity.date = placeholderStart + (dayNumber − 1)`. This is the existing convention. `shiftEstimatedItems` already moves these rows when real dates are set, so no new column is needed. `ItineraryDetail.day = dayNumber` in both modes. When projecting a month-only trip back to `wb-itinerary/v1`, emit `dayNumber` and `date: null`, and never show the placeholder date to a model.

### Item kinds

| `wb-itinerary/v1` | Live storage | Field mapping |
|---|---|---|
| `activity` (scheduled) | `Activity` (Firestore `tours`, SQL `activities`) | `title→name`, `activityType→activityType` (validated against the consolidated list), `time→startTime` (`''` when absent), `durationMinutes→duration` (format `"2h"`, `"1h 30m"`, `"45m"` using a new shared `server/src/utils/duration.ts`; the two private `parseDurationMinutes` copies move there), `location.name/address→startLocation` (name, then `", "` and address when both exist), `location.lat/lng→lat/lng` with `coordinateSource: 'agent'`, `notes→notes`, `estimatedCost/estimatedCostCurrency→` **new** `estimatedCost/estimatedCostCurrency`, `cost: 0` on create, status `needsBooking ? 'Needs Booking' : 'Proposed'`, `paidBy: []`, `travelerIds`: all active members (same rule as the generator), and `dayPosition` from the item's index within the day |
| `activity` in `unscheduled[]` | `Activity` with `date: ''` | As above. The empty date is the existing "optional, unscheduled" convention (`types.ts` comment on `Activity.date`). |
| `place` | `ItineraryDetail(kind: 'place')` | `title→activity`, `time→time`, `day`, `position` from index, `location`/`placeId`: carry `placeId` only when it came from our own catalog or cache, never a model-supplied Google ID. `estimatedCost→` new `ItineraryDetail.estimatedCost` (the existing `cost` field is left untouched) |
| `note` | `ItineraryDetail(kind: 'note')` | `title→activity`, `notes→noteBody` |
| `checklist` | `ItineraryDetail(kind: 'checklist')` + `ItineraryChecklistItem[]` | `title→activity`, `entries[i]→{ label, position: i }`. `checkedBy`/`checkedAt` are human-only and preserved on update. Each entry counts toward the write budget. |
| day `theme` | **New** `Itinerary.dayThemes: Record<string, string>` (key = dayNumber) | No storage exists today. Add the field to `Itinerary` in both adapters (Postgres: a `day_themes JSONB` column with a migration). |
| `tripGuideMarkdown` | `Itinerary.planMarkdown` | Replaces it only through an explicit `set_guide` operation (omission means no change). |
| `assumptions`, `openQuestions` | Draft revision only | Never written to live records. |
| `estimatedCost` | New fields only | **Never** `cost`, and never `upsertExpenseForSource`. Note that the generator does call it today; the draft path must not copy that. |

### Canonical `Itinerary`

Use the **latest by `(createdAt desc, id desc)`**, the same query as `planningBundleInventory.ts` and the generator's `ensureItineraryId`. If none exists, `applyDraft` creates one inside the apply transaction (`destination` from the trip's location summary, `days` from trip length). Never create a second one.

### Legacy duplicates (a common case, not an edge case)

Today every generated suggestion is written **twice**: once as an `Activity` row, and again as an `ItineraryDetail(kind: 'activity')` text line. The projection must therefore deduplicate:

1. `Activity` rows are authoritative for `kind: 'activity'` items.
2. An `ItineraryDetail(kind: 'activity')` row is **hidden** from the projection when an `Activity` on the same trip day has the same normalized name (case-folded, whitespace-collapsed, punctuation stripped). Otherwise it is projected as `kind: 'note'` with `wbTarget: { type: 'itinerary_detail', id }` and `legacyActivityLine: true`, editable as a note, never converted into an `Activity`.
3. Applying a draft never creates `ItineraryDetail(kind: 'activity')` rows.

### Lineage and ref mapping

`itinerary_draft_ref_mappings` is keyed by `(tripId, draftId, ref)` and points to a `wbTarget`. `itinerary_draft_lineage` is keyed by `(tripId, lineageKey)`, is **unique**, and points to one live target. On Firestore, use deterministic document IDs (`sha256(tripId|lineageKey)`) so a concurrent second `tx.create` fails.

Fixtures: `server/__tests__/fixtures/agents/wb-itinerary-dated.json`, `wb-itinerary-month-only.json`, `live-projection-legacy-duplicates.json`.

---

## 0.5 Atomic apply budget

**Measured (Firestore emulator 127.0.0.1:8095, `firebase-admin` from this repo):** serialized sizes per written document. An activity is about **1.0 KB**. A ref mapping is about **0.15 KB**. A receipt operation is about **0.17 KB** for an add and about **1.2 KB** for an update, because it carries the before-image.

**The emulator does not enforce production transaction limits.** 3,000 writes and an 11 MiB request both committed. It does enforce the 1 MiB document limit (`> 1,048,487` bytes rejected). Budgets therefore come from Firestore's documented production limits (10 MiB per request, 1 MiB per document, 270 s per transaction) plus a conservative write ceiling of **≤ 500 documents per transaction**, which holds whether or not Firestore still enforces its historical 500-write cap.

**Write amplification per selected operation:**

| Operation | Document writes |
|---|---|
| Add activity | 3 (activity, ref mapping, lineage) |
| Add place or note | 3 (detail, mapping, lineage) |
| Add checklist with k entries | 3 + k |
| Update or move | 1 (live row) |
| Theme or guide | 0 extra (shares the itinerary document) |
| Fixed per apply | about 12 (itinerary, draft, receipt manifest, receipt child documents, idempotency receipt, planning revision, outbox, audit, trip activity feed) |

Receipt child documents hold up to 600 operations each, at about 0.9 MiB, below the 1 MiB limit.

**Decided budget (engineering default; enforce in `applyDraft` before any write):**

- **At most 120 selected operations per apply**,
- **and at most 400 document writes** (counted, including checklist entries),
- **and at most 4 MiB of serialized write payload.**

An over-budget selection returns `APPLY_SELECTION_TOO_LARGE` with a suggested split by day range, which the review UI offers as "Apply days 1–10". A typical 7–10-day generated trip (35–70 items) fits in one apply.

**Follow-up (optional, OWNER DECISION):** run the probe once against a **staging** Firestore project to confirm the real write ceiling. I did not run anything against a real project.

Postgres: `withPlanningTransaction` has no comparable write limit. Real-Postgres contention suites need Docker, and the Docker daemon was not running on this machine, so they run in CI or wherever Postgres is available. pg-mem is not acceptable for them (spec §5.1).

---

## 0.6 Retention policy (approved 2026-12-10)

| Record | Cap or retention |
|---|---|
| Open drafts | 5 per author per trip; 20 per trip. Creating past the cap returns `DRAFT_LIMIT_REACHED`. |
| Revisions | Newest 50 per draft, plus every revision pinned by an application receipt, unresolved feedback or a fork point |
| Revision creation rate | 20 per hour per trip per grant (spec §6.7); 200 per day per user |
| Discarded or superseded drafts | Hard-deleted after **90 days** |
| Applied drafts | Revisions pruned to pinned-only after **180 days**; draft row kept as provenance |
| Application receipts | Kept **180 days**. **Undo is offered for 30 days.** After that the receipt is evidence only. |
| Draft feedback | Lives and dies with its draft |
| Fork-point snapshots | As long as the dependent fork lives |
| Domain outbox events | Deleted 30 days after successful dispatch; failed ones flagged to ops after 24 hours |
| OAuth authorization codes / consent interactions | 60 s / 10 min, single use |
| Access / refresh tokens | 1 h / 30 days rotating (spec §6.4); revoked families deleted after 30 days |
| A2A tasks | 30 days after a terminal state |
| **Trip deletion** | Cascades to all drafts, revisions, receipts, feedback, mappings, lineage, share requests, approvals and tasks for that trip |
| **Account deletion** (`privacyRightsService`) | Revoke grants and token families; delete the user's private drafts; keep the content of shared drafts but replace authorship with "Former member"; scrub `authorUserId` on feedback the same way the existing ratings and reactions are scrubbed |
| **User data export** (`userDataExport`) | Include authored drafts (latest revision), the user's own feedback, and grants (client name, scopes, trips, created and last used; no secrets) |

Cleanup runs as a scheduled leased job (`scheduledJobLease.ts`).

---

## 0.7 Routing contract

| Item | Decision |
|---|---|
| `firebase.json` rewrites (add **before** `"**" → /index.html`) | `/mcp`, `/a2a`, `/.well-known/oauth-protected-resource/**`, `/.well-known/oauth-authorization-server`, `/.well-known/agent-card.json`, `/oauth/authorize`, `/oauth/token`, `/oauth/register`, `/oauth/revoke`, `/oauth/interaction/**`, `/oauth/jwks` → Cloud Run `travel-itinerary-app`. `/oauth/consent` stays on the SPA. |
| CSP | No change. Consent posts with `fetch()` and receives `{ redirectTo }`. |
| Reserved top-level web segments | `oauth`, `app`, `api`, `auth`, `public`, `trips`, `account`, `admin`, `confirm`, `confirm-email`, `socket.io`, `mcp`, `a2a`, `.well-known`, `sitemap-trip-blogs.xml`. `parsePublicBlogPath` returns `null` for these, and **server-side username validation must reject them** (no reserved-username list exists today). |
| Draft review deep link | `https://<web>/app/trips/{tripId}/drafts/{draftId}?rev={n}`. Opening it while logged out stores the path and shows login. |
| Consent link | `https://<web>/oauth/consent?interaction={id}` (the interaction id is issued by the authorization server) |
| `returnTo` | Today's deep links (`followCode`) are held in a module variable, which **does not survive** the full-page Google or Apple OAuth redirect. New rule: write `returnTo` to `sessionStorage['wb.returnTo']` before any login, accept only same-origin paths starting with `/oauth/consent` or `/app/trips/`, consume it once after the session is established, and drop it after 15 minutes. Email login keeps it in memory as today. |

---

## 0.8 Revised estimates (engineer-days)

| Phase | Previous | Revised | Why |
|---|---|---|---|
| 0 | 5–8 | done (spike); client matrix pending accounts | — |
| 1 Draft core | 15–20 | **22–30** | Transaction-aware Firestore primitives for every live write type; legacy duplicate projection; new `dayThemes` storage and shared duration utility; outbox dispatcher; fork lineage races; generator branching |
| 2 OAuth + read-only MCP | 12–16 | **14–20** (Option A), including a 2–4 day Jest 30 upgrade; or **9–13** plus vendor onboarding (Option B) | The SDK no longer provides an authorization server; we write the `oidc-provider` adapter and interaction glue |
| 3 MCP writes | 6–8 | 6–8 | — |
| 4 Sharing + delegated apply | 5–7 | 5–7 | — |
| 5 A2A server | 5–7 | **4–6** | `DefaultRequestHandler` plus a custom `TaskStore` on our adapters covers most of it |
| **Total 1–5** | 48–66 | **51–71** | — |

## Remaining blockers and owners

| Blocker | Blocks | Owner |
|---|---|---|
| ~~Authorization server choice~~ | — | Decided: `oidc-provider` |
| ~~Node runtime pin~~ | — | Decided: `node:22-bookworm-slim` (change lands with Phase 2) |
| ~~Retention defaults~~ | — | Decided: §0.6 as proposed |
| Client matrix (0.3) | Phase 2 exit | Someone with Claude, ChatGPT and Gemini accounts |
| Staging Firestore write-ceiling confirmation (optional) | None (budget already conservative) | Product owner |
| Real-Postgres contention runs | Phase 1 exit (Postgres half) | CI or a machine with Docker running |
