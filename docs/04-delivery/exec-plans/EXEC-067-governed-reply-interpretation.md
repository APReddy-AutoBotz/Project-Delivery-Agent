# EXEC-067 Governed reply interpretation

Issue #10, STORY-020, FR-ADM-007, TR-AI-001, TR-AI-004,
NFR-PRV-001 and AC-AI-002. ADR-004 governs the provider boundary.

Add an optional interpretation action to the existing capture review. Start
with one active response and the status and forecast fields already supported
by human confirmation. Use the same project, reviewer, retention and source
checks as capture review before and after the provider call. Apply the earliest
invitation, request content and reply retention deadline at both audit writes.
Wait for the provider response outside repository transactions. Treat the reply as untrusted data.

Use a first-party structured interface shared by a deterministic fixture and
an operator-configured private endpoint. The initial routing policy permits an
explicitly enabled local synthetic development or test configuration. The
request carries only explicit values for supported, allowed fields. The original
reply stays in capture storage for authorized review and grounding. Skip the
provider when there is no qualifying value. Use a bounded request and a strict
response schema. Check each proposal against the
complete value explicitly stated on a status or forecast line. Expose accepted
proposals as agent inference and route confirmation through the existing review.
Manual entry and the current deterministic suggestions cover unavailable and
uncertain results.

Use existing audit storage for provider, model, prompt and schema revisions
and the bounded outcome. Verify exact reviewer scope, one approved request
shape, invalid output and timeout fallback through the same interface. Customer
routing and a real endpoint acceptance require configured data policy and
provider access. Recovery disables interpretation in deployment configuration.

For NFR-PRV-004 and AC-PRV-002, use PostgreSQL time for the expiry check
immediately after the start audit commits and before invoking the provider.
If the invitation or retained content has expired, keep the start audit
and end the request before dispatch. The existing engagement integration
case verifies expiry at the start write, between commit and dispatch, and
before suggestions are returned. Revert the clock change to recover the
earlier behavior.

For local synthetic use, set `PDAA_REPLY_INTERPRETATION_FILE` to a JSON file
with `dataClass` set to `SYNTHETIC_INTERNAL`, the approved HTTPS `endpoint`
ending in `/chat/completions`, the `model`, and `bearerFile` pointing to an
operator-owned secret file. The request uses the provider's JSON-object
response format and the repository validates the result against the reply.

An authenticated administrator can check the configured adapter from the
Platform page. The request supplies no endpoint, credential, model or project
data. The server sends one fixed synthetic status through the same adapter and
validates the returned suggestion against that status. The response contains
only the result. The operational log records the result category and request
correlation ID. The local synthetic routing restriction still applies.

For AC-ADM-004, an operator can instead set
`PDAA_REPLY_PROVIDER_CATALOG_FILE` to a JSON file with a `profiles` array
of up to eight entries such as `{"id":"private-a","file":"/run/config/reply-private-a.json"}`.
Each file uses the existing private-endpoint format. Use unique lower-case
profile identifiers suitable for display. Do not set both environment variables.

A System Administrator selects an approved profile or Off in Platform, then
checks the active provider with the fixed sample. The API exposes only the
identifiers and the saved selection revision. Selection starts Off, is customer
scoped, and persists as a revisioned audit event with the actor and request
correlation. The same selection applies to subsequent capture interpretation
requests. A concurrent stale save requires reloading the current selection.
The system administrator's probe carries its displayed revision. The API
checks that revision before invoking the adapter, and the page reloads the
selection if it changed.
An unavailable catalog selection leaves manual review available.

For Issue #14, AC-AUD-001 and FR-AUD-001/003/004, record the start and outcome of an
administrator's managed provider check in the existing append-only audit ledger.
Both entries identify the checked profile and its resolved revision, the actor,
the request correlation, the provider and model, and the prompt and schema
versions. The fixed sample has no project source IDs. Store the bounded
outcome without sample text, endpoint details, credentials, or provider output.
Write the start entry before invoking the provider. If it fails, skip the
provider call. An audit write failure returns the existing unavailable result. A stale
selection or an unavailable profile never invokes the adapter and creates no
check event. Revert the pre-dispatch audit change to return to outcome-only auditing.

To disable the managed integration, select Off or remove the catalog setting
and restart the API without a legacy provider file. Removing the active profile
from the catalog also disables its use. A request that has already resolved its
approved adapter can finish under the existing reply review controls.

## Customer deployment

For FR-ADM-007, FR-ADM-008 and AC-PRV-001, an operator can add the
`deploy/customer/reply-provider.yaml` overlay to the reference composition.
Set `PDAA_REPLY_PROVIDER_DIR` to an operator-controlled directory readable by
the API process. The overlay mounts it read-only into the API at
`/run/pdaa/reply-providers`. Place `catalog.json` there with the profile
IDs and file paths described above. Use container paths in the catalog and
provider files.

A customer profile uses this policy shape.

```json
{
  "dataClass": "CONFIDENTIAL",
  "endpoint": "https://provider.customer.example/v1/chat/completions",
  "model": "customer-model",
  "bearerFile": "/run/pdaa/reply-providers/provider-token",
  "allowForecastDates": true,
  "allowedStatusValues": ["Integration testing blocked."]
}
```

This catalog is available in customer production deployments using OIDC.
The system administrator selects an approved profile in **Platform** or
leaves the selection Off. The check sends a fixed synthetic forecast and
returns the result category. The endpoint and bearer are read from the
operator's files.

The routing policy sends only an explicit forecast date when enabled and
only exact status values listed in the profile. Set `allowForecastDates`
to false or use an empty status list to omit those fields. The request
carries the permitted values under their fixed labels. The original reply
stays in capture storage. Returned suggestions must match what the adapter
sent and still require human confirmation. Reviewers can structure any
retained reply manually.

Select Off to disable interpretation or remove the optional overlay and
restart the API. Removing a selected profile disables its use. The customer
decides which private endpoint may receive the configured values and manages
its credentials and provider agreement.

The bundled database acceptance run uses the shipped provider overlay and
checks that the API alone receives the read-only mount. In the existing OIDC
operator session, select each of two configured HTTPS fixture profiles and
verify that only the selected endpoint receives the fixed synthetic probe.
Selecting Off again must send no request. The recorded evidence contains the
profile identifiers and result. The external database profile continues to
exercise deployment without the overlay. Customer endpoint interoperability
and provider agreement evidence still require a customer.

The AC-AI-002 native case switches the approved selection from a deterministic
fixture to the customer-configured adapter. Both process the same captured
reply and return the same grounded forecast. A controlled transport verifies
which data would leave the API and injects a malformed result and a timeout.
The capture remains available for manual review, fact versions stay intact,
and the audit keeps the provider and contract versions with each outcome.

## Completion boundary

For AC-AI-001, the shared adapter accepts a completed text response for
reply interpretation and leadership drafting. It rejects tool and function
calls even when the response also carries usable JSON. Compatible providers
may omit those fields or return empty tool metadata. A rejected completion
leaves the reply available for manual review and records the existing
unavailable outcome. The focused tests use an inert provider response and
verify that the run leaves facts, approval decisions and dispatch attempts
untouched.

## Recheck the selected provider for each reply

For FR-ADM-008, NFR-PRV-002/003 and AC-PRV-001, use the existing provider
selection ID and revision to check the routing policy after recording the
start. Hold the existing provider-selection lock from the recheck through
handoff to the managed adapter. Release it before waiting for the response.
Use the same lock through the terminal audit commit. A changed selection prevents the
original request from going to either provider. If the operator changes
the selection while the call is in flight, withhold its suggestions.
Selecting Off and then restoring the same provider still changes the
revision. A request already handed to the provider can finish there.

Keep the retained reply available for manual review. The existing audit
events record the original profile and selection revision and record the
known routing-change outcome without response content. Verify both cases
using the current native engagement test and the customer adapter's inert
transport fixture. Confirm that the database holds the selection lock at
handoff and terminal audit commit. No schema, dependency or connector scope changes.
Reverting the change restores the earlier routing checks.

## Recheck reply access at handoff

For NFR-SEC-001, NFR-PRV-002/004 and AC-PRV-001, re-read the same retained
reply and field permissions using the existing project lock before handing
reply data to the provider. Revalidate the requester, recipient, evidence
dependencies and issuance gate through the existing invitation check. If
access changes after the start audit, stop before sending. Use the
database clock again after authorization and provider selection checks.
Wait for the response outside both locks and preserve the final recheck.

Extend the existing native engagement case to revoke the reviewing
administrator's project grant after the start commits and verify zero
provider calls for that request. Use the existing scoped audit and response
storage. Revert the application change to restore the earlier timing.

## Audit access changes and expired replies

For AC-AUD-001, FR-AUD-001, FR-AUD-003 and FR-AUD-004, link a stopped
interpretation to its original run and request ID. The scoped project workflow
audit shows whether the request stopped before provider handoff or a result
was withheld. Store the original actor and provider versions and a bounded
reason. The stop event contains no reply text, suggestions or provider payload.
Keep the existing API denial or conflict and response-retention policy.

Extend the existing native expiry and grant-revocation cases. Verify zero
handoffs when access stops before dispatch and no result disclosure after
handoff. Revert the API and web changes together to roll back.
