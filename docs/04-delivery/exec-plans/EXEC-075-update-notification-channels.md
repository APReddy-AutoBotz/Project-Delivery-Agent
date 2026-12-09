# EXEC-075: Update notification channels

Status: Software implemented, customer activation pending\
Owner: Implementation controller  
Requirement IDs: FR-UPD-003/004/010/012, FR-ESC-001/002/003/005/006, FR-ADM-009, TR-MSG-001/002, TR-DATA-001, NFR-REL-002, NFR-SEC-001, AC-UPD-002/008/009/010  
GitHub issue: [#9](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/issues/9)  
Target release: R1  
Last updated: 2026-12-09

## Objective

Let a scoped PMO administrator choose in-app or email for each update stage,
including each configured reminder. Deliver an approved email to the named
recipient with the authenticated response link. Keep delivery and facts
separate so replies can stop future work even when mail delivery fails.

## In scope

Use the existing cadence editor, schedule preview, signed worker task,
engagement outbox, authorized request renderer, response route and audit
history. Apply the existing team-lead policy and de-duplication rules.
Prove behavior with synthetic data and an isolated SMTP endpoint.

## Out of scope

Live customer activation, addresses obtained from unverified source data,
attachments, inbound email, Microsoft Graph, Teams and external mailing
lists. Customer SMTP configuration, sender and recipient approval remain
release inputs under [OD-004](../../00-governance/OPEN_DECISIONS.md).

## Current state

The worker processes SHADOW and CAPTURE stages. CAPTURE materializes a
recipient-bound invitation in the existing request store. The stage and
outbox already represent EMAIL, HANDED_OFF, SENT and UNKNOWN. The secure
response and escalation history paths currently require CAPTURED. The
installation and project shadow controls already recognize update
notification and SMTP.

## Proposed design

- Add channel selection to the existing policy revision, keyed by stage
  kind and offset. Omitted settings use in-app. Validate that a selection
  corresponds to a configured stage. Pin the chosen channel when staging
  the intent and show it in the existing preview.
- Keep approved SMTP settings, the sender and the subject-to-address map
  in server-owned installation configuration. Each message has one
  envelope recipient selected by exact subject. Use the configured HTTPS
  origin for the invitation link. Put only the notification and link in
  email. Render the request, history and project impact after authentication.
- Reuse the existing signed worker and capture preparation. Commit the
  request, invitation and fenced outbox handoff before contacting SMTP.
  Recheck current recipient, evidence, issuance, policy, quiet hours and
  shadow at dispatch. Reuse the current-scope logging and audit paths.
- Keep the epoch of the approved stages when the worker replans. After a
  rotation, PMO approval is required before the next email handoff. Set
  an absolute SMTP deadline inside the worker transaction's remaining
  time and cancel the socket on expiry.
- Use a stable opaque message ID for reconciliation. SMTP acceptance
  records a receipt for handoff to the relay. Lost or ambiguous outcomes
  stay UNKNOWN until authorized reconciliation. Do not resend an ambiguous
  handoff automatically. After a temporary relay rejection or a confirmed
  preflight stop, schedule a bounded retry of the same invitation and
  message ID while the invitation is still valid. Treat a valid reply through the associated
  invitation as independent of delivery receipt. Existing retention and
  current grant checks continue to apply to the invitation.

## Files and modules expected to change

Cadence policy and web editor, engagement repository and migration guards,
platform configuration and mail transport, customer deployment and targeted
engagement acceptance fixtures.

## Data model or migration impact

Add policy-revision channel fields and extend the existing request/outbox
guards for email handoff. Keep existing immutable requests, capture receipts,
policy revisions and restore quarantine. Keep recipients' mail addresses and
credentials out of workflow history.

## Security and privacy impact

Keep the existing owner, PM and lead authorization and source readability
checks. Require TLS peer verification for SMTP and server ownership of
routing, credentials and the public application origin. A locator identifies
the invitation. Authenticated current identity controls access. Apply existing
shadow and issuance controls before any live handoff.

## Connector and permission impact

Reuse the notification action and signed API task. Give the SMTP transport
only the approved envelope and plain-text notice. Database and worker grants
remain scoped to their existing duties.

## Open-source dependency impact

Use published Nodemailer 10.6.4 for SMTP. The pinned package has an MIT-0
license, declares Node 20 or later and has no runtime dependencies. Record
the exact runtime package in the adoption register. Packaged CI retains
normal distribution evidence review. [Pinned package metadata](https://registry.npmjs.org/nodemailer/10.6.4)

## Implementation stages

1. Extend the policy, revisioned schedule, sender configuration and stage
   routing together. Preserve existing cadence values and pending stage
   behavior when upgrading.
2. Extend existing handoff and recovery to use the invitation and SMTP
   adapter. Wire the existing editor and preview to the stage channel.
3. Verify the synthetic journey, package recovery and deployment
   configuration. Record remaining customer activation evidence in Issue #9.

## Test and evaluation plan

Extend the existing cadence editor and native engagement cases. Verify
mixed-channel stages, exact owner/PM/lead routing, authenticated response,
current grants, quiet hours and shadow suppression. Simulate SMTP acceptance,
lost response and restart after the committed handoff. Verify one handoff,
stable receipt/reconciliation, no duplicate send and a reply suppressing only
satisfied facts. Validate clean upgrade and restore. Run required CI.

## Rollback and recovery

Shadow SMTP first, then settle or quarantine committed handoffs. Preserve
receipt and invitation history. Revert at the application boundary only
after active email stages have been disabled. Keep the additive schema
during recovery.

## Progress log

- Confirmed that policy channels and SMTP delivery are the remaining
  implementation boundaries for Issue #9. The current CAPTURE path,
  notification shadow and outbox are the starting point.
- The F: development branch validates and saves channel selections on an
  immutable policy revision. The existing editor and preview show the
  selected channels. Materializing and sending email stages is pending.
- Added installation configuration and the bounded SMTP transport on the
  local branch. The signed worker prepares the existing outbox handoff,
  rechecks current scope and settles relay acceptance or ambiguity.
- Added a database guard that requires the handoff, invitation, content
  and dispatch receipt to commit together. It reuses the original capture
  storage and its existing trigger.
- The shipped capture overlay configures signed update tasks for the API and
  worker through the customer's private HTTPS ingress. The update key ring
  is sufficient on its own. The email overlay mounts relay configuration
  only in the API. The packaged recovery check loads both configurations
  with shadow enabled before any runtime network activity.

## Decisions made

- Email carries the secure route. Authorized in-app views carry project
  facts and detailed escalation history.
- Record email selections by request, reminder offset, PM escalation and
  lead escalation. Every other configured stage is in-app. A reminder
  selection stays bound to its offset and cannot match a different stage.
- Record relay acceptance separately from inbox delivery. A positive
  response after SMTP DATA transfers responsibility to the relay.
  [SMTP specification](https://datatracker.ietf.org/doc/html/rfc5321#section-6.1)

## Risks and mitigations

- A lost acknowledgement can conceal SMTP acceptance. Commit handoff
  before dispatch and quarantine ambiguity by message ID.
- Stale address mappings or grants can disclose notifications. Resolve the
  explicit active mapping and authorization at dispatch. Keep project
  evidence on the authenticated route.
- A mixed-channel sequence can stall after a replan. Use captured in-app
  or accepted email predecessors under the same cadence and issuance rules.

## Validation evidence

The local domain build and 18 focused schedule tests passed. The channel
case verifies a mixed schedule and rejects duplicate, unknown and disabled
selections. The populated synthetic database upgraded and repeated migration
cleanly. The native policy-binding case verifies persisted selections,
compatibility with an omitted field and removal when a reminder is disabled.
The existing PMO Playwright scenario verifies saving and previewing the
selected channels. Web type checking, OpenAPI comparison, architecture
and documentation checks passed. The SMTP wire check passed with a
loopback TLS relay. It verified the exact named envelope, secure link,
stable Message-ID and an unknown outcome when the relay disconnected
without acknowledging the message. The existing native engagement storage
rehearsal passed on a fresh schema. It rejected handoff without an invitation
and kept the secure route available to the named recipient after ambiguity.
The focused worker run passed relay acceptance, ambiguity, known failure
retry scheduling, shadow, reminder suppression and issuance rotation.
The rotation cases cover both pending and terminal stages. The native
storage rehearsal verifies three recorded handoffs can share one invitation
and the database rejects scheduling a fourth attempt.
The loopback relay also verified an explicit temporary rejection and an
absolute deadline that cancels the connection. The release-scale SMTP
configuration test accepted 200 named mappings. Customer deployment and
complete recovery validation remain pending.

## Engagement acceptance evidence

The [manual checks on the merged implementation](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/pull/396)
record separate passing runs for FAIL-022 and E2E-ESC-008 on
`fbf450d4a5ba18f0baeac3a2d937fd7ce07606e9`. Both used a fresh synthetic database
with the full migration set and a signed local task. FAIL-022 verifies an
unmapped owner opens zero relay connections. E2E-ESC-008 verifies one PM
invitation with the original request, prerequisite reminders, missing
forecast and schedule impact.

| Criterion | Executed coverage |
| --- | --- |
| AC-HLT-001, AC-UPD-001 | The saved stale assessment creates an open obligation and a preview with the project, current source-authorized position and exact missing facts. [Freshness acceptance](../../05-quality/FRESHNESS_COMPLETENESS_ACCEPTANCE.md) |
| AC-UPD-002 | The signed API task on a fresh synthetic database sends one SMTP envelope to the configured owner even when the PM has an approved mailbox. The link belongs to the owner. With only the PM mapped, the due owner request defers with `EMAIL_GATE_CLOSED`, zero relay connections and no invitation. [Signed task and relay evidence](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/pull/396) |
| AC-UPD-003, AC-UPD-004 | The HTTP path denies expired, invalid and wrong-recipient invitations. The authorized owner's free-text response produces scoped proposed facts and waits for human review. [Secure invitation and reply evidence](../../05-quality/ATLAS_RELEASE_EVIDENCE.md#secure-invitation-and-reply-proposal-acceptance) |
| AC-UPD-006, AC-UPD-007 | Confirmation commits fact satisfaction and suppression together, including during delayed or failed comment handling. The worker checks for completion again before sending. The recipient calendar defers quiet-hour reminders and records the reason. [Confirmation and recovery](../../05-quality/ATLAS_RELEASE_EVIDENCE.md#confirmation-and-engagement-recovery) · [Cadence validation](../../05-quality/PROJECT_UPDATE_CADENCE_VALIDATION.md) |
| AC-UPD-008 | The hosted native cases verify staged predecessor waits and PM scope. A signed task through the local API issued the pending PM invitation after two recorded reminders and a captured owner escalation. The PM received the original request, both reminders, the missing forecast and the 15-day schedule impact. A second task produced zero additional captures. The hosted browser opened the protected history and withheld revoked source content. [Hosted engagement jobs](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/48291619913/job/148260627237) |
| AC-UPD-009 | The hosted native cases verify a corrected PM reply, a team lead's configured choice, reviewer authority, and denial after grant revocation. The signed SMTP rehearsal delivers a secure link. Shadow suppresses delivery, a definitive temporary failure retries the same invitation with at most three handoffs, and lost acknowledgement records an unresolved outcome with an audit link and no later send. [Role and delivery checks](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/48291619913/job/148260627237) · [Relay and retry rehearsal](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/pull/396) |
| AC-UPD-010, AC-ADM-002 | The hosted browser saves and previews stage delays, named recipients, IANA zones, weekday and quiet-hour settings, and independent in-app or email channels. The API rejects an invalid zone. The native FAIL-011 case confirms one fact from a PM escalation reply and suppresses its future reminders while preserving the lead follow-up for the remaining fact. [Browser and native evidence](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/48291619913/job/148260627237) |
| AC-WFL-001 | The native restart rehearsal stops Graphile workers before dispatch and after a committed capture. A replacement drains the original jobs with one capture and consistent obligation history. A separately restarted API returns the original approval receipt with one recorded simulated comment. The SMTP rehearsal verifies a durable handoff receipt and quarantine after an ambiguous outcome. [Workflow restart evidence](../../05-quality/ATLAS_RELEASE_EVIDENCE.md#confirmation-and-engagement-recovery) · [SMTP handoff evidence](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/pull/396) |

The merge `fbf450d4a5ba18f0baeac3a2d937fd7ce07606e9` preserves the
independently approved candidate tree. Both exact candidate workflows passed,
including 338 browser checks, 51 clean and repeat migrations, and the
packaged notification configuration with default shadow. The customer
supplies a private HTTPS ingress and approves the relay, sender and recipient
mapping before activating email. Customer inbox delivery is a deployment check.
[Candidate Foundation](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/48291619913) ·
[Candidate Documentation](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/48291620200) ·
[Main Foundation](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/48297355254) ·
[Main Documentation](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/48297355595)
