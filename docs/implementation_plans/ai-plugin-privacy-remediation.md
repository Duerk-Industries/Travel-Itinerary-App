# AI plugin privacy remediation

Source: [December 20 review](../ai-plugin-security-review.md). Scope: all six code/disclosure findings; no production rollout or grant changes are part of implementation.

## Plan and acceptance criteria

1. Remove booking notes from the shared external itinerary redactor used by MCP tools/resources and trip context. Preserve omitted notes when an assistant sends back its own draft. Test private human-authored and shared drafts through the actual protocol, and clarify the limits of free-text filtering in consent and the privacy notice.
2. Place session-authenticated connection listing/disconnect before the feature/entitlement gate. Preserve ownership checks and protocol gating. Display loading failures with Retry. Test disable → disconnect → re-enable, tier denial, and attempts to revoke another person's connection.
3. Enumerate grants with bounded database pages until complete, including ties, for connection management, replacement, export and account erasure. Do not let revoked history consume a fixed result cap. Test more than 200 records in both adapters.
4. Refuse to finish re-consent if earlier access cannot be revoked. Invalidate an unfinished new grant where possible and allow safe retry of partial revocations. Test injected failures, older broad grants and successful recovery.
5. Retain revoked consent records for 30 days for security troubleshooting, then remove them and associated direct-apply approvals in bounded batches. Run cleanup through the existing retention scheduler independently of plugin feature flags. Keep active/recent records and account erasure behavior intact. Update the privacy notice and generated pages.
6. Direct users to Preferences in all active assistant-management instructions. Update rollout guidance and record completed checks here.

## Validation and rollout

- Run focused backend protocol/lifecycle/redaction/retention tests, frontend consent/management tests, both package typechecks, generated legal-page validation and diff checks.
- Run adapter-parity suites on a local Firestore emulator with a disposable demo project when available.
- Before production enablement, use staging and synthetic accounts to test ChatGPT authorization, renewed access, narrower reconnect, membership removal, disconnect while disabled, sharing and rejected direct apply. Verify deployed indexes, retention execution, sanitized infrastructure logs and alerts. Record results in the compatibility table. These live checks require the target environment and real-client sign-in and cannot be substituted by unit tests.

## Implementation results

All six code/disclosure findings are implemented:

- [x] Shared read redaction omits booking notes; protocol tests cover human/private/shared drafts, and a full replacement preserves hidden notes unless explicitly changed.
- [x] Connection listing/disconnect precede feature gating; ownership checks remain, and management errors show Retry.
- [x] Both stores exhaust bounded pages. Regression coverage includes tied timestamps, 205 historical records, management, export, replacement and erasure.
- [x] Re-consent returns `CONSENT_REPLACEMENT_FAILED` without finishing authorization when revocation fails. Unfinished grants are invalidated where possible; partial token-family cleanup is retried.
- [x] Both stores purge revoked grants/direct-apply approvals after 30 days. The existing independent retention step processes up to 5,000 grants per tick and records the count in its audit entry. Account erasure also removes approval references.
- [x] Consent and active instructions point to Preferences. Privacy Notice 3.5 includes free-text limits, always-available disconnect, provider-side data limits and revoked-record retention. Generated HTML is rebuilt.

Validation completed so far: frontend and backend typechecks; 18 frontend tests; three primary backend suites (45 tests), eight expanded backend suites (65 tests), and the latest three focused backend suites (30 tests). These runs overlap and should not be summed. Initial Firestore parity run: three suites, 27 tests. Final Firestore regression run: three suites, 30 tests, all passing, including replacement beyond 200 historical records, cutoff retention, private/shared reads and preservation of hidden notes. The local emulator used disposable project `demo-plugin-privacy-tests` and was stopped after validation. Generated legal-page checks and `git diff --check` also passed.

Deployment remains separate from implementation. Apply/verify migration `20261220_agent_grant_retention.sql`, publish the generated 3.5 notice, confirm existing Firestore grant-list indexes, and verify the retention scheduler is enabled. Staging ChatGPT sign-in, infrastructure log inspection and production monitoring were not performed; the rollout checklist records them.
