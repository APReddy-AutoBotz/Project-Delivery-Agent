# EXEC-056: Selected-project leadership answer

Status: In progress

Requirements: FR-QA-001, FR-QA-002, FR-QA-003, FR-QA-004, FR-QA-006, FR-QA-008, FR-QA-009 and FR-QA-012.

GitHub issue [#12](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/issues/12).

## Scope

Provide a current schedule answer for a selected authorized project in the
normal application. Recognize supported questions about the selected project's
delay and schedule. Ask for clarification on other requests without looking up
names, other projects or historical periods from the question.

Read the sealed canonical baseline and forecast under the existing project
lock. Calculate the date difference deterministically. Apply current source
access to the latest saved assessment for the current policy before disclosing
update freshness or an open update obligation. Cite the schedule revision and
the assessment actually used. State that cause is unknown when no cause has
been established through the general answer path.

## Boundaries

Reuse existing project and evidence authorization. This increment is read-only
and uses no model provider. The synthetic Atlas approval, causal assessment,
clarification and report flows continue to use their existing contracts. General
causal evidence, action routing and historical answers require further release
work. There is no database migration or connector scope change.

## Verification

Extend the existing browser journey to select a real canonical project outside
the Atlas fixture designation. Verify the date difference and source references,
the unsupported-question response and denial on the formerly authorized Atlas
project. Verify the API contract and run the required hosted checks. Revert the
increment to remove the selected-project panel and read endpoint.

## Authority-backed answer claims

STORY-028 and AC-QA-002. FR-QA-003, FR-QA-004, TR-AI-003, NFR-AI-002,
PR-010 and BR-004 apply with ADR-006 and ADR-009.

Use the existing scoped authority reader for the current Atlas Jira blocker and
the selected project's PM-confirmed delay cause. Compose each sentence from the
resolved value and attach the exact fact, version, evidence and policy revision.
Carry provenance, freshness, conflict and assessment time separately. The browser
checks the returned claim against the answer scope and renders its validated text.
Include the authority deadline in the claim and recheck the answer when it
arrives. Withdraw the Atlas inference with its expired Jira support. The existing
unknown-cause state and source revocation checks still apply.

This increment covers two statements with immutable source versions. Other
answer statements and validation of model wording remain open under STORY-028.
There is no new provider, connector scope, migration or external action. Extend
the existing decoder and native browser cases to exercise the claim and its
withdrawal. Revert the API and web changes together to restore the prior response
shape.

## Atlas receipt-backed statements

Compose the reviewed schedule movement and the PM-confirmed cause and
confidence from the receipts already authorized by the Atlas answer read.
Bind the displayed wording to the exact project, schedule revision,
supporting receipt IDs and answer time. Reuse the existing spreadsheet and
reply expiry checks to withdraw these statements when their support expires.
Apply this to the live answer. Saved reports retain their own fact sets.

Verify the exact wording and receipt bindings in the existing Atlas journey
and the browser decoder. STORY-028 and AC-QA-002 also cover the other answer
statements and model output validation.

## Atlas update evidence

Cite the saved update assessment and the current open obligation in the live
Atlas answer. Use the existing, source-authorized assessment read and withhold
both references when its source access is withdrawn. Check the assessment
against the management draft and the obligation against the PM's update
assessment in the existing Atlas browser journey. Check that the browser and API
reject a missing assessment reference or an inconsistent obligation reference.
The references belong to the live answer contract and use existing records.
Revert the API and web changes together to restore the earlier answer contract.

The normal selected-project answer also cites the exact ID of the open
update obligation in its existing assessment evidence. It uses the same
source-authorized read as Atlas. Saved reports and comparison responses
retain their existing evidence shape.

## Selected-project schedule and assessment claims

The live answer builds and validates exact wording for the schedule movement
and saved update assessment. The sealed schedule cites its creation receipt
and revision. The update assessment cites the saved assessment, its policy
revision and the open obligation when present. A stale assessment keeps its
stale label. The browser validates the claim text, scope, as-of time and
citations against the authorized response before rendering. The existing
native and browser cases verify the persisted references and the decoder
rejects unsupported wording. This extends STORY-028 and AC-QA-002.
Apply or revert the API and browser together.

The Atlas live answer uses the same assessment claim and cites the saved
assessment, its policy revision and the open obligation when present. If
source access is withdrawn, the API withholds the freshness data and its claim
together. The existing Atlas browser case verifies the wording, references
and withdrawal. The decoder also rejects unsupported text and mismatched IDs.

## Atlas reply, action and clarification claims

Render the owner reply, simulated comment, simulated escalation and open
update clarification from validated claims. Cite the authorized response,
action receipt, captured request or clarification and assessment records
already loaded for the answer. Keep the existing retention deadlines and
withhold a statement when its supporting record is unavailable. The existing
Atlas journey checks the exact records. The decoder cases exercise altered
wording and extended deadlines. Apply or revert the API and browser together.

The unreviewed Atlas fallback uses the sealed canonical creation receipt for
schedule movement and for the immutable integration milestone's planned and
actual dates. The forecast inference binds those records and the current
Jira evidence, with the earliest source deadline. The answer marks it as
inference and withholds it if the supporting blocker is withdrawn.

## Snapshot comparison claims

Build the project and Atlas comparison rows from the currently authorized
answer and the selected saved snapshot. Validate each changed field, both
values, the snapshot and source references, and any evidence deadline.
The browser table uses the validated values and exposes the evidence per row.
Saved snapshots keep their original format. Apply or revert the response and
table changes together.

## Validate leadership drafts before streaming

The existing project and Atlas readers negotiate SSE with an explicit
`Accept: text/event-stream` header. They retain the JSON response contract for
other clients. The browser reads the bounded final answer event and applies
the existing project, evidence, and citation checks before rendering.

After the repository authorizes a read, an optional draft can arrange the
available claim slots. The permitted response is a complete permutation of
the server's slots. Free text, omitted or repeated slots, and unknown slots
revert to deterministic ordering. The server reauthenticates and reads
scoped evidence again after drafting. It validates the final answer and the
draft order against that answer before committing any SSE headers or events.
Each claim event contains the server's exact text and citation metadata.
Uncertainty remains in the final answer, including when no claim is available.

The optional `PDAA_LEADERSHIP_DRAFT_FILE` binding uses the existing
OpenAI-compatible synthetic provider format. It is available only in local
synthetic mode outside production and sends only slot names. It needs its
own approved endpoint configuration. The default browser experience is
deterministic. The CI provider returns synthetic drafts so the HTTP case can
verify that unsupported claims never leave the server and that authorization
withdrawn during drafting produces a JSON denial before streaming.

For AC-AI-002, exercise the existing leadership HTTP route with both its
mock and the configured OpenAI-compatible adapter. Compare the emitted
claims and citations, verify that the provider receives only the slot names,
and check the recorded provider and contract revisions. A simulated
provider timeout must preserve the deterministic answer and record an
unavailable audit outcome. This extends an existing contract case. It uses
synthetic data and a controlled transport.

For FR-AUD-004 and the leadership drafting portion of AC-AUD-001, the server
records the draft input under the existing project answer authorization before
calling the provider. The input record contains the model and contract
versions, slot names, and supporting evidence
IDs. The linked result records the validated order or a bounded fallback
outcome. Both use the request correlation ID. Claim text, questions, provider
diagnostics and credentials stay out of these records. If the start cannot be
recorded, the answer uses its deterministic order. The existing authorization
and evidence recheck still controls what the stream can show after drafting.

Rollback removes the optional binding and reverts the API and browser
stream change together. Existing report snapshots use the same stored format.

## Delay clarification status claims

The selected-project and Atlas leadership answers cite the saved request for
the current schedule revision. Atlas cites the matching PM confirmation when
the request has been answered. It reuses the current PM assignment, issuance
epoch and schedule scope and keeps the reviewed schedule's evidence deadline.
The server validates both statements before streaming. The existing browser
journey verifies the claim events and opens their evidence links.
Apply or revert the API and browser changes together.
