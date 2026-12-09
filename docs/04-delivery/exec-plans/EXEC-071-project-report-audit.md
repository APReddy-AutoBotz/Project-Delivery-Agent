# EXEC-071 Project report audit search

Issue #14 and STORY-034. FR-AUD-005, FR-AUD-006, FR-AUD-007, FR-RPT-009,
NFR-SEC-001 and NFR-PRV-004 apply with ADR-007.

Expose a read-only search over the existing project report audit events.
Require a current PMO administrator grant for the requested project. Filter
the existing append-only events by actor, action and time, and return a
bounded page in newest-first order. The event metadata identifies the report
snapshot and correlation without including the report, reply or source text.

Reuse the existing report approval and delivery browser journey to check the
saved events and access denial. Verify the API schema with the existing
serialized contract case. Other audit events and retention policy remain part
of STORY-034. Revert the read endpoint and its query to roll back. The audit
ledger uses its existing schema and retention policy.

The project view reuses the Atlas audit search controls for management reports.
A PMO administrator can filter report actions by actor and time, see the report
snapshot and request IDs, and page through older events. The Atlas demo keeps
its comment receipt search. The browser checks the current project admission
and validates the returned audit page before displaying results.

## Atlas comment audit

For FR-AUD-002, FR-AUD-006 and FR-WRB-007, reuse the project audit scope
and pagination for the existing Atlas decision, attempt, shadow suppression
and simulated receipt events. PMO administrators can filter by project,
approval, actor, action and time. Return identifiers, actor, timestamps,
outcome and recorded fixture revisions. Reply text, proposed comment text,
credentials, raw audit detail and source markers stay out of the response.

The Atlas screen uses the same current project admission as other evidence
panels. Verify a completed receipt and a scope denial through the existing
Atlas journey. Revert the read endpoint and panel to roll back.

For AC-APP-008 and INT-AUD-008, link the audit entry for an unverified
comment outcome and the eventual receipt to the original attempt. Record a
bounded reason when dispatch cannot be verified, or a later lookup cannot
find exactly one matching effect. Preserve one entry per observed reason
and attempt. The PM can check the existing effect again without dispatching
the comment a second time. If recording at the time of failure is unavailable,
the stored attempt still permits a later authorized lookup. The audit search
links a receipt to a single matching attempt from existing records. Receipts
keep their stored format so earlier versions can read them after rollback.

## Sign-in audit

FR-AUD-001, FR-AUD-003 and FR-AUD-005 cover the application sign-in after the
identity provider returns the browser token. The API verifies the token using
the existing identity service and appends the verified subject, tenant, actor
kind and request correlation. The browser accepts sign-in after that write
succeeds. The synthetic development token endpoint records issuance through the
same ledger. Routine identity refreshes are reads. OIDC denials record a bounded
operational event with the request correlation. The ledger retains no token,
email, role claim, or provider error text.

Reuse the existing API audit grants and table. The focused HTTP and database
case verifies both sign-in modes, correlated rows, denied requests, read-only
identity refresh and the response when recording fails. Revert the sign-in
audit changes to roll back.

The packaged identity remapping and expiry checks verify the one sign-in row
against the browser response's request ID before continuing their permission
and expiry checks. The invitation browser fixture holds the sign-in response
and verifies that protected reads wait for it.

## Application sign-out audit

FR-AUD-001, FR-AUD-003 and AC-AUD-001 cover the authenticated application
sign-out request. The browser clears protected state immediately and sends the
audit request using the access token it held at sign-out. The server uses the
existing identity service and append-only ledger to record the verified human
actor, tenant and request ID. The event records the application request. The
OIDC redirect follows audit completion or the two-second request timeout.
Local sign-out and provider sign-out also work when audit storage fails.

Extend the existing HTTP/database case to verify the exact row in both identity
modes and denial without a valid token. The existing browser sign-out case
checks the endpoint response and protected-state teardown. The change uses the
existing table and privileges, with no migration or connector change. Revert
the route and browser call to restore the earlier sign-out flow.

## Jira sync job audit

For FR-AUD-001 and FR-AUD-003, the signed connector dispatch carries the API's
request ID into page, cursor-reset, health and failed-job audit events. A
linked outcome event records the job, claim generation and worker or service
actor kind. Each existing receipt and health event keeps the detail shape
required by the database. The outcome commits with its job transaction.
A job that expires after a configuration or scope change records the bounded
reason in that transaction. Repeating the expired attempt returns its state.
A direct service call links its events by the job ID. The task nonce and
connector credentials stay outside these audit rows.

## Scheduled project update audit

For FR-AUD-001 and TR-API-003, the signed update scan and engagement dispatch
carry the server request ID into their existing audit records. A scan uses
the same ID for the assessment and reassessment claim, completion or failure.
Dispatch uses it for the claim and the recorded capture, suppression or
deferral. Direct synthetic fixture calls generate their own IDs. The existing
signed scan and replacement worker cases verify the exact audit links.

## Project workflow audit search

For FR-AUD-006, PMO administrators can switch the project audit panel to
workflow events and search by actor, action, request ID or time. The existing
cursor pagination covers policy changes, assessments, response activity,
provider drafting, delay decisions, reassessments and dispatch attempts.
Project scope comes from the event's project ID or its linked reply or
dispatch attempt. The response lists event metadata and request IDs. Report
and Atlas comment views keep their existing specialized search.

Use the existing Atlas and signed worker cases to check an actual reply and
dispatch attempt, exact correlation, and current project isolation. A code
revert removes the workflow search without changing the stored ledger.

For FR-AUD-006 and Issue #14, the workflow audit action **Jira shadow review
decided** shows whether the assigned PM approved or rejected the proposal
and displays any saved reason category, for example **Approved in shadow
mode · Source evidence**. The audit includes the actor, time and request ID.
The projection uses the existing current PMO project scope and two
allowlisted fields from the decision event. Comment text, reply text,
source reference IDs and comparison digests stay outside this view.
Earlier decisions show their outcome even when they have no reason.
Revert the audit projection and web display to roll back.

## Scheduled workflow job correlation

Issue #14, STORY-034, FR-AUD-003 and AC-AUD-001. The scheduled scan and
dispatch send their Graphile job ID in the existing path-bound signed request.
The audit rows retain the configured service subject and server request ID,
with the worker classification and job ID from that request. Reassessment
claims, completions, blocks, failures and lock contention keep that link
even when no assessment commits. The project
workflow view shows the optional job ID. Existing entries keep their original
metadata, and the API accepts earlier workers' empty commands. Deploy or roll
back the bundled worker and API together so they agree on the signed command.

## Scheduled report render correlation

The signed report preparation and completion routes use the API request ID
for the audit event. The replay nonce stays in the task receipt store. The
render worker includes its Graphile job ID in both signed commands. The
frozen draft and render receipt record that ID and the worker classification,
with the configured report service subject as the actor. Retry matching
continues to use the same project, reporting period, snapshot and receipt.
Earlier command bodies and stored service receipts remain supported.
Deploy or roll back the bundled worker and API together. The existing
reference workload checks the stored job and request IDs during report rendering.

The project Workflow Audit lists the scheduled draft and render events for PMO
admins with current project access. It shows the request ID and worker job ID
and supports an exact worker job ID search alongside the existing filters.
Scheduled report rows without valid worker metadata stay in the ledger and
out of this view, including pagination. Older service rows may have used the
replay nonce as the correlation ID. The reference workload covers both events
and verifies that a service row cannot be read or used as a search cursor.
Reverting the search change preserves all recorded events.

## Provider run audit summaries

For FR-AUD-003, FR-AUD-004, NFR-AI-005 and AC-AUD-001, record the human
initiator and classify the reply interpretation and leadership draft actions
as AI-assisted. Reply interpretation starts record the permitted fact types,
and completed runs record only the types for validated suggestions. The
reply ID, provider, model, prompt and schema revisions, request ID and linked
run ID remain available for review. Leadership drafts retain their existing
evidence IDs, input slots and bounded outcome. The extra audit metadata
contains no reply text, suggested values, questions or provider response text.

The existing authorization, capture expiry and stale response checks still
apply before displaying results. Existing leadership start records can still
be read when recording a linked finish. Reverting the application change
stops writing the extra fields and retains the append-only history. Reuse the
native reply provider and leadership audit cases to check the stored details.

## Actor attribution in project audit

For FR-AUD-003 and AC-AUD-001, project audit results identify scheduled workers
when the record has a validated job ID. They identify human actors for events
written by interactive configuration, reply, approval and report commands.
Reply interpretation and leadership drafting also show the AI-assisted action
alongside the human initiator. A historical record whose event can come from
more than one kind of actor needs a recorded job ID to receive a worker label.
The project views derive these labels without updating past audit records or
adding fields to the stored configuration and approval records. Those records
keep their existing shape for rollout and rollback.

Verify the classifications through the existing Atlas approval browser
journey, captured reply provider case and scheduled report reference workload.
Reverting the API and web change removes the labels from the search results.

## Committed Jira sync outcomes

For FR-AUD-003, FR-AUD-006 and AC-AUD-001 in Issue #14, include the existing
receipt-linked Jira sync outcome in Project workflow audit. Require the
existing PMO project grant, a saved receipt covering that project and
current source-reader access. Show the request and connector job IDs,
service or worker attribution, and the saved page or cursor-reset outcome.
Failures without a linked project receipt stay in the connector ledger.
The read path uses existing grants and needs no migration. Revert the API
and web changes together to remove the projection. The existing Jira
reconciliation case verifies the saved worker result and a denied source
read under the restricted API database role.

The connector job ID filter finds the saved reset and page outcomes together
when they came from different requests. Apply the exact UUID match inside
the existing authorized search and pagination. The same Jira fixture
verifies both request IDs and source denial with the job filter.

## Request IDs in report and comment audit

For FR-AUD-003, FR-AUD-006 and AC-AUD-001 in Issue #14, administrators can
search both report and comment audit by the Request ID shown on each event.
The three project audit views use the same exact UUID filter within the
existing project, actor, action, time and pagination boundaries. The Atlas
browser journey checks a saved receipt and a nonmatching request in each
view alongside existing scoped denials. Revert the API and web together
to remove the filter. Saved audit records retain their current shape.

## Access change actor attribution

For FR-AUD-001, FR-AUD-003 and AC-AUD-001, grants and revocations through the
operator and PMO access controls record the verified administrator as a
human actor alongside the existing request ID. The append-only ledger records
the actor classification in the same transaction as the operation. The
existing HTTP authorization test verifies both administrator roles, earlier
audit records and denied changes. The packaged scalar reconciliation rehearsal
checks the label on the live revocation record. The access history continues
returning its bounded projection. Revert the repository and rehearsal assertion
together to roll back. Previously recorded attributes remain in the ledger.
