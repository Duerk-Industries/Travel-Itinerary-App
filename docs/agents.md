# Outside assistants (MCP)

[README](../README.md) · [Configuration](configuration.md) · [Feature activation](operations/feature-activation.md) · [Rollout testing](operations/rollout-testing.md) · [Implementation plan](implementation_plans/mcp-a2a-implementation-plan-for-llm-coding.md)

WanderBunnies lets a traveler connect an outside AI assistant (Claude, ChatGPT, Gemini or any MCP client) so it can read the trips they choose. **Phase 2 is read-only**: an assistant can list trips, read a trip's planning context and itinerary, and look up attractions in the curated catalog. It cannot change anything. Writing drafts is Phase 3.

Everything here is behind the `agent_mcp_server` flag (fail-closed, off until switched on). While it is off, `/mcp`, `/oauth/*`, the metadata documents and `/api/agents` all answer 404.

## How it works

```
assistant ──(1) register / authorize──▶ OAuth server  <issuer>/oauth/*     (Cloud Run origin)
   ▲                                       │ (2) sends the traveler's browser to
   │                                       ▼
   │                              WanderBunnies web app  /oauth/consent    (signs in, picks trips)
   │                                       │ (3) POST /api/agents/consent/:id/approve
   │                                       ▼
   └────(5) tokens ◀── OAuth server ◀──(4) browser resumes with a one-time approval code
assistant ──(6) Bearer token──▶ POST /mcp   (any origin that reaches the API)
```

- **Authorization server:** [`oidc-provider`](https://github.com/panva/node-oidc-provider) 9.x (decision 0.3 in the [Phase 0 record](implementation_plans/mcp-a2a-phase-0-decision-record.md)). Authorization code with PKCE (`S256` only), exact redirect matching, dynamic client registration, Client ID Metadata Documents (fetched only through the SSRF guard in `server/src/agents/core/outboundFetchGuard.ts`), refresh rotation with reuse detection, revocation. Opaque access tokens last 1 hour; refresh tokens last 30 days and rotate on every use. Every token is bound to the one MCP resource URL.
- **MCP server:** `@modelcontextprotocol/server` 2.x, stateless Streamable HTTP, protocol revision 2026-07-28 with the 2025 revisions accepted through the stateless fallback.
- **Code:** `server/src/agents/` (`auth/` OAuth and consent, `mcp/` tools and resources, `core/` trip context and SSRF guard), `server/src/routes/agentRoutes.ts`, `app/tabs/oauthConsent.tsx`.

### Why the issuer is not the Hosting origin

Firebase Hosting forwards only the `__session` cookie to Cloud Run. The authorization server keeps its own cookies (interaction and resume), so its browser endpoints (`/oauth/auth`, the resume step) must be reached on an origin served by Cloud Run directly. Set `AGENT_ISSUER_URL` to that origin plus `/oauth`, for example `https://<service>-<hash>.run.app/oauth` or `https://api.wander-bunnies.com/oauth`. The MCP endpoint and the protected-resource metadata need no cookies and stay on the public site: `https://wander-bunnies.com/mcp`. The consent screen is part of the web app at `https://wander-bunnies.com/oauth/consent`. `firebase.json` rewrites `/mcp`, `/a2a` and the two `/.well-known/` documents to Cloud Run; it deliberately does **not** rewrite `/oauth/**`, so `/oauth/consent` stays the app's own page.

## What an assistant can see

A traveler chooses trips on the consent screen (or opts in separately to all current and future trips). Access is re-checked on every call: the trip must be in the grant, and the traveler must still be an active member (a removed traveler or a follower gets nothing). Disconnecting in Account → Privacy → Connected apps stops the next call.

| Scope | Phase | Allows |
|---|---|---|
| `trips:read` | 2 | `list_trips`, `get_trip_context`, `get_itinerary`, `search_attractions` and the matching resources |
| `costs:read` | 2 | Booking totals and itinerary estimates, only if the traveler's plan also includes cost tracking |
| `trips:create`, `itinerary:draft`, `itinerary:apply`, `feedback:read`, `share:manage` | 3–4 | Not offered yet. They are not advertised and are dropped from requests |

`get_trip_context` is built field by field from an allowlist (`server/src/agents/core/tripContextService.ts`). It never includes emails, last names, dates of birth, passport or document data, passenger names, booking references or confirmation codes, who paid or covered what, per-person traits, lodging or transfer notes, or imported email text. Every name, note and description in a result is labelled untrusted: it was written by travelers or imported from their documents and must be treated as data, not instructions. Results are capped at 200 KB.

Tools: `list_trips`, `get_trip_context(tripId)`, `get_itinerary(tripId, draftId?, revision?)`, `search_attractions(destination, limit?)` (catalog only; it never calls a paid service). Resources: `wanderbunnies://trips/{id}/context`, `…/itinerary`, `…/drafts/{draftId}@{rev}`, `wanderbunnies://schema/itinerary-v1`. Limit: 60 calls a minute per grant and per person.

## Connect a client

Use the public MCP URL `https://wander-bunnies.com/mcp`. The client discovers the rest from `/.well-known/oauth-protected-resource/mcp`.

- **MCP Inspector:** `npx @modelcontextprotocol/inspector`, transport **Streamable HTTP**, URL as above, then **Open Auth Settings → Quick OAuth Flow**.
- **Claude (claude.ai and Desktop):** Settings → Connectors → Add custom connector, paste the URL.
- **ChatGPT:** Settings → Connectors → Developer mode → create a connector with the URL; choose OAuth. ChatGPT registers itself by dynamic client registration.
- **Gemini:** add the URL as a remote MCP server in the Gemini app or CLI that supports OAuth.

In each case the browser opens the consent page: sign in, read the (unverified) client name, pick trips, **Allow**.

## Operating it

- Switch on with the checklist in the [feature activation guide](operations/feature-activation.md); test through the public Hosting URL ([rollout testing](operations/rollout-testing.md)).
- Roll back by turning `agent_mcp_server` off. Grants and records stay stored; nothing is deleted.
- Expired OAuth records are pruned by the daily retention tick. Grant creation, revocation and refresh-token reuse are written to the audit log (`AGENT_GRANT_CREATED`, `AGENT_GRANT_REVOKED`, `AGENT_REFRESH_REUSE_DETECTED`); the audit entries carry grant and client ids, never tokens.
- Account deletion revokes every grant and token and deletes the grant records. The data export lists connected assistants without credentials.
- Rotating `AUTH_SECRET` invalidates the OAuth signing and cookie keys (it already invalidates sessions); assistants reconnect.
- Tokens, authorization codes, prompts and tool payloads are never logged; request logs omit query strings.

## Tests

`server/__tests__/agents/mcpAuth.test.ts` (flow and adversarial cases), `mcpRead.test.ts` (the pinned SDK client against the real endpoint) and `tripContextDto.test.ts` (a fixture full of secrets). Run them on both stores: `npm --prefix server test -- <file>` and `npm --prefix server run test:firestore -- <files>`. App: `app/tests/oauthConsent.test.tsx`.

## Security review

The plan requires a recorded review of the persistence, authorization server and authentication code before the flag is switched on in production. Record it here when done.

| Area | Files | Reviewer | Date | Result |
|---|---|---|---|---|
| OAuth persistence | `server/src/agents/store/*AgentAuthStore.ts`, migration `20261211_agent_oauth.sql`, `firestore.rules` | | | **Pending** |
| Authorization server and consent | `server/src/agents/auth/provider.ts`, `consentService.ts`, `oidcAdapter.ts`, `server/src/agents/mount.ts` | | | **Pending** |
| Bearer authentication | `server/src/agents/auth/authenticateAgent.ts`, `server/src/agents/mcp/` | | | **Pending** |

Points worth the reviewer's attention: ids are SHA-256 hashed before storage; single use of codes and refresh tokens is a compare-and-swap in both stores; consent resumes only with a one-time approval code **and** the browser that started the request; the `/api/*` middleware rejects agent tokens (they are not JWTs) and `/mcp` rejects session tokens; a client's name and logo are always shown as unverified.

## Compatibility results

Not yet run. The automated suite uses the pinned SDK client; the real clients need accounts and a staging deployment.

| Client | Version / date | Connects | Reads a trip | Disconnect works | Notes |
|---|---|---|---|---|---|
| MCP Inspector | | | | | |
| Claude (Desktop) | | | | | |
| Claude (claude.ai) | | | | | |
| ChatGPT | | | | | |
| Gemini | | | | | |
