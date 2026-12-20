# AI plugin privacy and security review

Reviewed December 20, 2026. Scope: the current checkout's MCP and related A2A access boundaries, consent, data disclosure, draft writes, delegated apply, sharing, connection management, retention and existing automated coverage. This is a code and functional review, not a production security certification.

## Assessment

The implementation has substantial safeguards, but I would not sign off on an unrestricted public plugin launch yet. Resolve the disclosure and connection-management findings below, then validate the deployed system with real clients. Existing passing tests do not cover every finding in this review.

## Findings

### 1. High: draft booking notes escape the promised read redaction

Evidence: `server/src/agents/core/tripContextService.ts:165–176`, `server/src/agents/mcp/tools/read.ts:70–74`, `server/src/agents/mcp/resources.ts:54`.

`redactItinerary` copies each item, deletes `source` and the structured `reference`, and conditionally deletes cost fields. It keeps booking `notes`. Both the draft-reading MCP tool and resource return the resulting draft payload. An authorized assistant can therefore read notes from a human-authored or shared draft, including sensitive details placed in those notes. This is distinct from live booking projections, whose separate field filtering has existing coverage.

The consent screen says confirmation codes and passport details cannot be seen; the privacy notice and assistant guide also promise exclusion of booking notes. Deleting named fields cannot uphold that promise if the same information is present in a retained free-text note.

Verification: a temporary functional test called the actual redactor with a synthetic lodging draft. The structured reference and cost disappeared, while the synthetic private note remained. The temporary test was removed after the review.

Recommendation: omit lodging/transfer/car-rental notes from external draft reads, apply the same policy to every tool/resource/protocol response, and add regression coverage for human-authored and shared drafts. Separately make the disclosure precise about remaining traveler-written free text: filtering structured identifiers does not guarantee their absence from arbitrary titles, comments or activity notes.

### 2. Medium: disconnect is unavailable when the feature or entitlement is unavailable

Evidence: `server/src/routes/agentRoutes.ts:25–33,83–102`; `app/tabs/oauthConsent.tsx:54–60,227–247`.

The feature/tier gate runs before both listing and deleting grants. A disabled feature returns 404 and an entitlement denial returns 402. The frontend hides the connection-management section in both cases, and also hides it on loading failure.

Protocol calls are denied while access is disabled, so this is not an access bypass. However, the stored grant is not revoked by disabling access. A traveler cannot permanently disconnect it during that interval, and the connection can become usable again when access is restored if its token/grant remains valid.

Recommendation: keep authenticated grant listing and revocation available independently of feature purchase/activation. Keep ownership checks. Show a retryable error when management cannot load rather than silently hiding the control. Test disable, disconnect and re-enable as one lifecycle.

### 3. Medium: older active connections can disappear from management

Evidence: `server/src/agents/store/postgresAgentAuthStore.ts:187–189`, `server/src/agents/store/firebaseAgentAuthStore.ts:197–199`, `server/src/routes/agentRoutes.ts:83–89`.

Both adapters load only the newest 200 grants, including revoked ones. The route filters revoked grants after that limit. Consequently an older still-active grant can be absent from Connected apps even though request authentication still loads that grant directly by id. Re-consent replacement and bulk revocation also use the bounded listing helper.

Recommendation: paginate grant enumeration to completion for lifecycle operations. For the management screen, query active grants before limiting and expose pagination if needed. Test more than 200 historical grants with an older active connection, including export and account-deletion cleanup.

### 4. Medium: reduced-permission re-consent does not fail safely on replacement errors

Evidence: `server/src/agents/auth/consentService.ts:165–166`; `server/src/agents/auth/agentGrantService.ts:51–57`.

The new grant is saved, but failure to revoke earlier grants for the same client/resource is logged and ignored before completing consent. If that operation fails, the traveler can finish reconnecting with a narrower trip selection while the earlier, broader grant remains live.

Recommendation: make grant replacement atomic where feasible, or refuse to finish the narrowed consent until old access has been invalidated. Add recovery for a partially completed replacement and a test that injects a revocation/storage failure. Address finding 3 so replacement considers every relevant older grant.

### 5. Medium: revoked-grant retention does not match the published duration

Evidence: `docs/legal/privacy-policy.md:151`; `server/src/agents/store/postgresAgentAuthStore.ts:191–205`; `server/src/agents/store/firebaseAgentAuthStore.ts:201–221`.

The policy lists connected-assistant retention as until disconnect or account deletion. Disconnect invalidates access but retains a grant record containing user/client ids, scopes, selected trip ids and timestamps. I found account-deletion cleanup, but no retention cleanup for these revoked grant records.

Recommendation: define a justified retention period for revoked consent/security records, implement bounded cleanup in both adapters, and disclose the retained fields and period. Keep access-token invalidation separate from consent-record retention.

### 6. Low: consent still points to the old disconnect location

Evidence: `app/tabs/oauthConsent.tsx:152`.

The consent text sends travelers to Account → Privacy, although connection controls were moved to Preferences. Update the consent text and any remaining user-facing references. The live privacy page checked during this review also still contained the earlier Privacy disconnect instruction.

## Safeguards present

- Authenticated requests check the live grant, current account state, resource audience and feature access; effective scopes are intersected with the stored grant.
- Trip access requires the selected trip and current traveler membership. Knowing another trip or draft id is insufficient.
- Costs require a separate scope and entitlement. Trip context is built from selected fields; traveler names are disabled for external context.
- Draft writes are private initially, validated server-side, rate limited and protected against repeated operations and stale revisions.
- Direct apply requires the relevant scope, runtime feature, trip switch and approval by the current group owner. Booking changes, removals and conflicts remain subject to human review.
- Follow-link publication and invitations are staged for owner approval. Draft sharing is separately disclosed and annotated as a potentially irreversible action.
- External metadata fetches have URL/address restrictions, response/time limits and redirect refusal. Protocol responses use `Cache-Control: no-store`.
- The app has grant revocation, account-deletion integration, export support and retention jobs for drafts, protocol records, share requests and A2A tasks. Those controls still need deployed verification.
- Untrusted trip text is identified to the assistant, and permissions are enforced on the server rather than relying on model compliance with that notice.

## Verification and production limits

Eight existing backend suites passed, 106 tests total: `mcpAuth`, `mcpRead`, `mcpWrites`, `tripContextDto`, `agentGrantLifecycle`, `directApply`, `shareRequests`, and `outboundFetchGuard`. These used the normal test configuration; a Firestore-emulator rerun was not performed. One additional temporary redaction check passed and confirmed finding 1.

Read-only public GET checks returned:

- `https://wander-bunnies.com/.well-known/oauth-protected-resource/mcp`: HTTP 200 JSON, `Cache-Control: no-store`, canonical MCP resource, and a Cloud Run OAuth issuer. It advertised both `itinerary:apply` and `share:manage`; verify runtime flags and trip approvals rather than assuming the conservative launch checklist is the deployed state.
- `https://wander-bunnies.com/privacy.html`: HTTP 200 HTML containing the 3.4 version text and outside-assistant disclosure, but still containing the old disconnect-location instruction.

No real-user OAuth authorization, production grant revocation, token renewal, client confirmation behavior, database permissions, infrastructure logs, backup deletion, retention-job execution or monitoring alerts were verified. The repository's real-client compatibility table remains unfilled. Test ChatGPT with a staging account and synthetic data before launch; include disconnect/reconnect, removal from a group, narrowed permissions, shared drafts, direct-apply rejection, and owner-approved sharing. Confirm infrastructure logging excludes authorization queries and headers, and that retention/deletion jobs run against the production adapter.

## External reference

Reviewed against OpenAI's current [Security & Privacy guidance](https://developers.openai.com/plugins/guides/security-privacy) and [plugin submission guidelines](https://developers.openai.com/apps-sdk/app-submission-guidelines). These call for least privilege, explicit consent, server-side validation, minimal disclosure, published retention/deletion behavior and appropriate human confirmation. This review does not certify legal compliance or directory approval.


## Remediation follow-up — December 20, 2026

All six code/disclosure findings above have been addressed in the working tree. The original findings and references describe the pre-remediation state. See the [implementation plan and results](implementation_plans/ai-plugin-privacy-remediation.md) for changes, regression coverage and rollout requirements. The remaining production-verification limitations still apply; implementation is not a production sign-off.
