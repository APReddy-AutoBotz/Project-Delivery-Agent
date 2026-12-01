# EXEC-067 Governed reply interpretation

Issue #10, STORY-020, FR-ADM-007, TR-AI-001, TR-AI-004,
NFR-PRV-001 and AC-AI-002. ADR-004 governs the provider boundary.

Add an optional interpretation action to the existing capture review. Start
with one active response and the status and forecast fields already supported
by human confirmation. Use the same project, reviewer, retention and source
checks as capture review before and after the provider call. Apply the earliest
invitation, request content and reply retention deadline at both audit writes.
Run the provider outside repository transactions. Treat the reply as untrusted data.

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

To disable the managed integration, select Off or remove the catalog setting
and restart the API without a legacy provider file. Removing the active profile
from the catalog also disables its use. A request that has already resolved its
approved adapter can finish under the existing reply review controls.
