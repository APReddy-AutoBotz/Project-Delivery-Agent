# EXEC-015: Durable update engagement and recipient response

Status: Approved design — staged implementation in progress  
Owner: Implementation controller  
Requirement IDs: FR-UPD-001..012, FR-ESC-001..007, FR-ADM-004, NFR-REL-002, NFR-SEC-001, TR-DATA-001, TR-MSG-001, TR-STACK-006; AC-UPD-002/003/004/006/007/008/009/010, AC-WFL-001  
GitHub issue: #9  
Target release: R1  
Last updated: 2026-10-01

## Objective

Extend the source-authorized, revision-pinned update obligation and cadence preview into a durable request, recipient response, reminder and escalation workflow. Keep a human statement separate from a confirmed fact and a dispatched notification separate from a saved draft. This plan covers implementation stages; no criterion or story becomes accepted until its own evidence and merge gates pass.

## In scope

- Persist planned stages, request/response history, an outbox, dispatch attempts and deferral/unknown-outcome reasons.
- Provide authenticated, recipient-bound, expiring response access for the configured owner and explicitly authorized PM/lead/contributor recipients.
- Capture free text and configured choices as unconfirmed responses; prepare schema-valid proposed interpretations in the later AI stage, with confirmation before fact satisfaction.
- Use the existing deterministic IANA weekday/quiet-hour schedule, then re-evaluate current obligation and access state at dispatch.
- Suppress satisfied-fact reminders in the same transaction that commits confirmed facts. Keep unresolved facts eligible for clarification.
- Rehearse crash/restart, duplicate work, ambiguous delivery and quarantined restore using synthetic identities and a capture adapter.
- Add approved customer-hosted email delivery only after the foundation messaging security gate, sender/recipient policy and operator configuration are evidenced.

## Out of scope

- Public Jira OAuth onboarding, callback or live Jira activation under OD-013.
- Publishing spreadsheet import proposals as canonical facts.
- Automatic Jira changes, unapproved channels, leadership broadcast, employee scoring or customer holiday calendars.
- Treating a received response as satisfied facts before authorized confirmation.
- Claiming that a local capture adapter proves real SMTP deliverability.

## Current state

EXEC-012 stores an assessed, source-authorized update preview and an OPEN/SUPERSEDED obligation pinned to a policy revision. EXEC-014 stores bounded reminder offsets, one PM escalation recipient and quiet hours, and calculates a transient schedule. It sends nothing, persists no stage events and offers no response route. The worker currently invokes a signed scan endpoint but has no engagement dispatch task. Foundation security controls exist, while STORY-004/005 and the release security assessment remain unaccepted. Therefore production sends remain disabled until their applicable gate is met. Issue #9 has accepted AC-HLT-001, AC-UPD-001 and AC-ADM-002 only.

## Proposed design

1. **Revision and identity.** A due obligation retains the immutable policy revision and selected assessment/source dependencies. Each planned recipient-stage has a stable key `(customer, obligation, policy revision, stage kind, ordinal, recipient subject)`. The first request and owner reminders go only to the configured responsible owner. Additional recipients must be explicitly named by the applicable policy revision or an audited authorized delegation, and each must pass a current project responsibility and project/portfolio grant check. The already configured PM in that same revision is a valid escalation recipient; no later policy edit is required. Never infer recipients from a Jira assignee or an email address found in source text.
2. **Schedule snapshot and policy changes.** At activation, persist the logical due instant from the revision-pinned assessment. For each named stage recipient, resolve the authorized recipient-profile IANA time zone when available, otherwise the project policy zone, otherwise the configured customer zone. Record the chosen zone and its source, original candidate instant, eligible UTC instant, local wall time, UTC offset, weekday/quiet-hour/DST deferral reasons and rule revision. Validate every zone; reject an invalid configured value rather than silently substituting UTC. Reuse EXEC-014's deterministic gap/overlap rules, extending its schedule calculation to per-recipient stages. Recheck a changed recipient zone or policy before send: suppress the old unsent stage and create a new explicit revisioned stage snapshot under a lock, with history linking both, rather than silently sending at the old local time. A policy edit likewise does not silently change an active obligation; a superseding transaction closes unsent stages and creates a new snapshot only after re-assessment with the new policy. Previously sent events remain history.
3. **Domain state and outbox.** Keep the existing ProjectUpdateObligation row immutable except its existing OPEN→SUPERSEDED transition. Store current engagement owner, per-required-fact satisfaction, response and stage state in new PostgreSQL rows linked to that obligation. In one transaction, create a stage intent and outbox event when eligible. A unique key prevents a second intent for the same active stage. Graphile Worker wakes processing; the outbox and domain rows remain authoritative after a worker crash. Human waits use `nextActionAt`, not a held process.
4. **Pre-send gate.** An atomic claim locks obligation, stage and outbox; rechecks customer/project scope, current owner/delegate, policy revision, satisfaction, pause/closure, project exemption, current recipient grant, quiet hours, channel policy and global/action shadow mode. It also re-assesses the latest normalized, source-authorized fact versions and freshness rule under the current source-access boundary. If a source update now satisfies the required information, suppress the corresponding pending fact stages atomically with the refreshed engagement state; never send from an obsolete preview. An inaccessible or ambiguous source dependency fails closed and requests re-assessment. A failed check creates a reasoned suppression or deferral receipt. An authorized delegate transfer atomically cancels unsent old-owner stages, records the actor/reason/grant, updates the mutable engagement-owner row linked to the immutable obligation and creates revisioned replacement stages for the currently authorized delegate; it never leaves required facts without a next action. The worker cannot use a previous user's session. Recipient address resolution happens only through the approved customer identity/contact configuration.
5. **Delivery.** Capture mode records the exact bounded message, recipient and secure route without network I/O. Shadow mode records a suppressed attempt and never calls an adapter. Approved email mode requires an explicit customer sender/recipient allowlist and verified foundation security gate. Every adapter call carries a stable correlation/idempotency key where the provider supports it; SMTP itself provides no exactly-once guarantee. Persist a pre-call handoff marker before adapter invocation. After a timeout, crash after handoff, or uncertain provider outcome, mark UNKNOWN and require provider reconciliation or manual resolution; do not retry blindly. Only a claim proven to have expired before handoff may be reclaimed for dispatch. Success, permanent failure and transient retry have bounded, auditable transitions.
6. **Response route.** The link contains only an opaque request locator, never project facts or a bearer authorization. Server-side expiry is stored per invitation and enforced on every read and submit. Production access requires an authenticated OIDC subject equal to the current named recipient, a current project/portfolio grant, and current invitation/obligation state. An invalid, expired, revoked or wrong-recipient locator returns the same non-disclosing denial shape. CSRF, rate limits, no-store responses and redacted logs apply. A responder's allowed project information is rechecked at every read.
7. **Response and interpretation.** Store raw free text and selected choices as a scoped, append-only response with actor, time and source request. Immediately acknowledge receipt, but do not satisfy facts, create canonical versions or write Jira. The later bounded AI extraction produces proposals only, with schema and source-authority validation. Ambiguity creates a focused clarification task. A human confirms/corrects before a permitted fact version and evidence link are created.
8. **Satisfaction and races.** Human-response confirmation locks the obligation and required fact rows, writes confirmed fact versions and a satisfaction mask, suppresses future stages for satisfied facts and adds audit/outbox records atomically. Independently, an authorized source observation that now satisfies the freshness rule re-assesses and suppresses the corresponding pending stages in one transaction without treating an unconfirmed human reply as a fact. Partial confirmation or partial source satisfaction preserves unresolved clarification/reminder actions. A dispatch worker repeats source and state checks under the same lock before adapter handoff. For any send already in flight, the attempt receipt records the race; the system never claims impossible cancellation of an external email.
9. **Escalation.** The accepted R1 default template is owner request at due time, owner reminders after business days 1 and 2, and owner plus configured PM escalation on business day 3. Preserve disabled cadence fields on historical policy revisions so no old obligation gains surprise sends. A new policy becomes send-eligible only when its responsible owner is explicitly configured and currently authorized. A PM escalation stage additionally requires its configured PM recipient to be currently authorized; if that stage is enabled but invalid, keep that stage outbound-disabled and surface a configuration action. A customer may validly disable or change the default escalation without blocking authorized owner requests. Customer policy may change the bounded stages. At PM escalation, create separate recipient-stage intents for owner and PM, each with current responsibility/grant checks, only after the configured unanswered stages. The PM view includes the original request, stage/attempt history, exact unresolved facts and project impact from currently authorized evidence. It excludes hidden source content and personal performance judgments. Later lead/channel cascade requires an explicit policy extension and separate criteria evidence.
10. **Recovery.** Scheduled work is reconstructible from durable due stages/outbox. Claims use leases and fencing generations. Lease expiry permits reclaim only when the durable record proves no adapter handoff occurred. If handoff may have occurred, quarantine as UNKNOWN even if the provider has no receipt; resolve by provider reconciliation or manual review, never automatic resend. A restored database starts outbound disabled. Reconcile provider idempotency/unknown outcomes before resuming, preserving immutable attempts and audit. No duplicate material action is inferred from a completed database transaction alone.

## Files and modules expected to change

- Domain: `packages/domain/src/project-updates.ts`, `project-update-schedule.ts` and new engagement state/schema module.
- Data: `packages/data/src/project-updates.ts`, new engagement repository, Prisma schema and additive migrations.
- API/web: authorized request/response controllers and contracts, OpenAPI, owner response page and admin policy UI.
- Worker/platform: named Graphile task, narrow signed internal endpoint, shadow/capture dispatch guard and approved email adapter.
- Tests and docs: domain, repository, API, security, recovery and Playwright cases; upgrade/recovery inventories, operator guide, traceability, Issue #9 and status ledger.

## Data model or migration impact

Use additive tables for mutable engagement-owner/state, update stage, request, response, per-fact satisfaction, transactional outbox and immutable attempt/audit history, with composite customer/project foreign keys, unique stage/outbox idempotency keys, expiry and lease indexes, and constrained finite states. Historic policy, assessment and obligation identity/content rows stay immutable under their current triggers; only the established obligation supersession transition is permitted. Existing OPEN obligations are not backfilled into outbound sends; a controlled re-assessment is required. Restrict worker SQL privileges to claim/receipt procedures and scoped reads. Prefix upgrades, clean install, repeat deployment, failed migration recovery and encrypted restore must include the new tables.

## Security and privacy impact

Production response authorization is OIDC plus named recipient and current project grant; a URL alone grants no access. Project facts and invitation existence are not disclosed by denial responses. Raw reply and message bodies follow customer retention and evidence ACL, stay out of audit/log text, and are never sent to AI without configured routing/redaction. Worker identity and email credentials are separate from user sessions. Message content is drawn from current source-authorized evidence immediately before send.

## Connector and permission impact

No Jira scope or OAuth change. No Jira write. Email is a separate customer-approved outbound channel behind the common shadow guard; it adds no permission until configured and validated. Synthetic capture has no external side effect.

## Open-source dependency impact

Prefer existing Graphile Worker and platform dependencies. Any SMTP library or new runtime package requires pinned version, licence and notice review before adoption.

## Implementation stages

1. Independently review this design, resolve source-authority, delivery, identity and race concerns, then merge a plan-only PR after exact-head Documentation and Foundation checks.
2. Implement durable stage/outbox/attempt state, deterministic deferral reasons and capture/shadow processing. Prove AC-UPD-007 and the applicable AC-WFL-001 crash cases without enabling network sends.
3. Implement the authenticated recipient-bound response page and append-only response capture. Prove AC-UPD-003 and the response-access part of AC-UPD-009 using browser and denial tests.
4. Add bounded interpretation proposals and human confirmation, atomically satisfying facts and suppressing reminders. Prove applicable AC-UPD-004/006 and partial-response races.
5. Add customer-approved email delivery and configured recipients/channels only after foundation gates. Prove AC-UPD-002/008/009/010, unknown-outcome recovery and shadow suppression. Leave live sends disabled where customer configuration is absent.
6. For each implementation PR: obtain a separate non-author exact-candidate review, pass Foundation and Documentation workflows on that SHA, merge with expected head, check post-merge workflows, then update Issue #9 and status only for criteria actually evidenced.

## Test and evaluation plan

Pure schedule tests cover recipient-zone preference, project/customer fallbacks, recipient-zone changes, quiet boundaries, weekends, DST gaps/overlaps, invalid IANA zones and reason records. Repository tests cover scope, policy changes, recipient revocation, atomic delegate cancel-and-replan, stage uniqueness, atomic claims, pre-handoff reclaim versus post-handoff UNKNOWN, source-driven freshness satisfaction, stale preview suppression, satisfaction races and partial responses. API/Playwright tests cover owner/PM/lead access, wrong user, expired/revoked locator, CSRF, no disclosure, capture/shadow and denial after role changes. Recovery tests crash before/after domain-plus-outbox commit, claim and adapter call, and restart Graphile Worker; unknown delivery stays quarantined. Run required lint, typecheck, unit/integration, build, documentation, browser, migration, upgrade and restore gates on the exact candidate.

The `FAIL-012` engagement case runs the existing dispatch task in separate Graphile Worker
processes against isolated PostgreSQL and the signed loopback API route. The first process
dies before the API dispatches the pending request. The second processes that request and
dies before it receives the API acknowledgement. The next wake job runs while both abandoned
queue jobs are still locked. It leaves the obligation, outbox, attempt history and captured
request intact. A final worker then drains both original job IDs after the test releases
the locks held by the two confirmed-dead workers. It leaves one capture and invitation,
preserves the attempt history, and exits with the obligation open for the owner. The
fixture fixes the notification calendar to a business day and resets the per-project
wake throttle. Claims and audit records still use the database clock. Existing
transaction fault cases cover the stage/outbox and claim
rollback boundaries. The `FAIL-013` Atlas case kills the API process after it commits the
PM's decision and before the client receives its response. A separately started API process
recovers that exact approval. Two execution requests return the same simulated receipt,
backed by one attempt and one recorded effect. Live delivery verification remains open.

## Rollback and recovery

Keep migrations forward-only and old records readable. A rollback of application code leaves new tables intact and turns outbound dispatch off. Never drop attempt history or replay UNKNOWN attempts. An encrypted restore is quarantined, reconciles provider outcomes and owner/policy state, then explicitly resumes dispatch. A defective schedule or authorization path requires an outbound stop and forward fix.

## Stage 2b transaction-bound activation and SHADOW processing

Candidate implementation (review and validation pending):

- PMO plus a current project/portfolio administrative grant activates only the expected policy revision. Inputs contain no recipient, zone, mode, source value or satisfaction mask. Activation re-assesses source authority in the same project-first transaction and commits immutable stages, outbox and automatic receipts together. Repeated activation reuses the engagement.
- `PROJECT_UPDATE_ZONES_FILE` is an optional customer-operator file with strict `customerId`, named `customerTimeZone`, and at most 500 `recipientTimeZones` entries (`subject`, `timeZone`), bounded to 16 KiB. It must match `CUSTOMER_ID` and requires the existing signed task/service configuration. Missing recipient preferences use the project zone. Invalid configured zones fail closed, including PostgreSQL catalog mismatches. No implicit UTC default or UI profile edit is introduced. Restart after changing operator configuration; the next assessment explicitly replaces pending snapshots and links their history.
- An engagement stores a source-only satisfaction mask, current same-policy assessment reference and assessment time. Only resolved, conflict-free, currently readable selected versions with validated current timestamps satisfy a fact. Missing facts remain requestable; inaccessible or ambiguous selected dependencies block processing. Human replies still require the later separate confirmation path.
- An active cycle retains its original obligation and due instant while any fact remains unresolved; changing source timestamps does not lose pending actions. Partial satisfaction replaces pending masks under a new generation. All-current source information closes the engagement and suppresses future intents in the same transaction. A re-assessed policy change closes the old engagement and carries authorized unresolved actions to a new revision. Invalid successor configuration stays outbound disabled.
- Migration 23 adds source-state columns and constrained audited READY-to-SUPPRESSED cancellation without changing queued availability or fabricating a lease. Applied migration 22 is unchanged. Finite API column grants accompany the scoped repository/controller; the worker receives no business-table grants.
- The worker invokes a distinct signed `/internal/project-updates/process` path with an empty body, durable nonce receipt and fixed one-project/100-stage bound. Current policy binding, responsibility, grant, source access, pause and local calendar are checked. SHADOW claims and suppression receipts commit atomically; rollback before commit is safe. No adapter is called, even if global SHADOW_MODE is false. Future authorized CAPTURE/email processing, secure response routes and delegation remain later slices of the approved plan.
- Required evidence includes strict source/zone/controller/task cases, native idempotence, partial/future suppression, same-policy lineage, API-role processing, concurrent workers, source/recipient revocation and precommit crash rollback, plus forward migration, exact 23/78 inventories and quarantined populated restore. No acceptance count changes until criterion-specific evidence is complete.

## Progress log

- 2026-09-30: Corrected storage candidate passed independent review and 1615 unit tests, then the required high audit gate reported existing development brace-expansion 5.0.9. Prepared the publisher's MIT 5.0.11 patch using pinned pnpm 11.19.0 lockfile-only resolution with scripts disabled. Hosted preparation run 36720861453 read registry metadata and produced the exact lock diff; tarball integrity is `sha512-awigjhi6cLTh90bdw6+QJ9CtmJmyYhEIi70iCbc8Rozn04Fw9FeQIBjv/E22FFGuCGx1bLJyUfB64x/szUSXUg==`. Added finite override/registration and removed the temporary read-only preparation workflow. No audit gate is waived; fresh review and all checks are required.

- 2026-09-30: First Stage 2a independent candidate review found malformed dollar delimiters in one trigger function; fixed them. Hosted validation also identified the centralized function-ACL contract's old inventory; extended its exact validator/guard allowlists without expanding execution privileges. Recovery accepts the new exact engagement TRUNCATE guard when canonical CASCADE reaches linked engagement history. Fresh candidate review/checks are required.

- 2026-09-30: Stage 2a candidate adds engagement, immutable stage snapshots, transactional outbox and automatic append-only transition receipts. Composite lineage preserves the obligation's exact policy/assessment identity; fenced claims can be reclaimed only before handoff, and UNKNOWN is terminal in this slice. API and worker have no privileges on these new tables. Upgrade creates no engagement rows. This is a storage foundation, not capture dispatch, quiet-hour scheduling acceptance or a completed AC-WFL-001 crash rehearsal. Stage 2b must wire same-transaction current-source assessment, current recipient/zone checks, explicit activation, real schedule reason calculation, and signed shadow/capture processing before claiming Stage 2 complete.
- 2026-09-30: Verified PR #104 design and PR #105 pure stage gate merges, identical reviewed/merged trees and successful post-merge Foundation/Documentation runs. Updated governance and status records; no acceptance totals changed.

- 2026-09-29: Current schema inspection showed ProjectUpdateObligation is immutable except supersession. Clarified that delegation and fact satisfaction update a new linked engagement-state row, preserving the existing trigger and obligation history.
- 2026-09-29: Final design-delta review clarified that a disabled PM stage cannot block otherwise authorized owner requests; PM recipient validity gates only an enabled PM stage.
- 2026-09-29: Independent design review found an incomplete delegate transfer and unsafe lease reclaim after possible SMTP handoff. Added atomic old-owner cancel/delegate replan and a durable handoff boundary with UNKNOWN quarantine.
- 2026-09-29: Independent design review found missing source-driven stop conditions. Added current source-authorized freshness re-assessment and atomic suppression before dispatch, separate from human-response confirmation.
- 2026-09-29: Independent design review found that the PM escalation already belongs to the applicable revision and the accepted default includes the owner at day-3 escalation. Corrected recipient-stage identity, current-revision PM use, legacy defaults and new-policy send eligibility.
- 2026-09-29: Independent design review identified the recipient-local scheduling omission. Revised stage snapshots to resolve recipient, project, then customer zones and to reschedule explicitly on zone changes; clarified that SMTP has no exactly-once guarantee.
- 2026-09-29: Confirmed main `fa1f48e6987520d479ed3697b7472ed38cb29343`, Issue #9 remaining criteria, EXEC-014's no-send boundary, and the worker's scan-only task. Drafted the next engagement workflow design for independent review.

- 2026-09-30: Candidate 60e9c7 passed audit, unit and migration gates, and reached native storage evidence. ACL reconstruction correctly refused older fixture tables owned by the local synthetic superuser. Align only current-user-owned tables in the guarded isolated pdaa_test database with pdaa_migrate, matching the existing prefix-upgrade rehearsal. Production ownership checks remain strict; fresh exact-candidate review and full hosted validation remain required.

- 2026-09-30: Production validation reached TLS/OIDC/runtime authorization checks, then stopped at an old 21-migration inventory assertion. Extend both producer and independent host inventory to migration 22 and the four new business tables; require them empty after legacy upgrades and verify their least-privilege ACLs after upgrade/restore. Populated storage recovery remains covered by the native synthetic rehearsal. No production send or workflow acceptance is inferred.

- 2026-09-30: Independent review also identified the customer composition rehearsal's old 21/74 inventory. Extend its exact installed/backup/restore projection and empty-table checks with all four engagement tables; require current finite ACLs on installed, upgraded and quarantined restored databases. Keep the populated synthetic fixture evidence distinct.

- 2026-09-30: Independent inventory scan found the scalar recovery receipt's active host assertion also pinned 21 migrations / 74 tables. Extend it and its positive/negative fixtures to 22/78, retaining rejection of missing and future migration counts. Candidate fce64's native verify job passed 1,615 unit, 134 integration and 39 browser tests, populated 78-table restore and storage fixtures; production/final candidate gates remain pending.

- 2026-09-30: Production legacy-upgrade evidence exposed an intermediate-fixture misuse of current release ACL reconstruction: the deliberately pre-cadence 20-migration fixture has neither cadence nor engagement functions yet. Apply only the migration engine to this intermediate owner-only fixture, then retain the final full migrateRelease and ACL verification after all 22 migrations. Production release ACLs remain complete and strict.

- 2026-09-30: Candidate 8dbac passed native verify and production migration/whole-database restore probes. The additional independent prefix-six host inventory still omitted the four new empty tables; extend that explicit assertion while retaining exact prior-history and row checks. Final Foundation remains failed until fresh complete validation passes.

- 2026-09-30: Stage 2b preparation begins with deterministic recipient-stage snapshots and policy lineage. Owner business-day offsets remain anchored to the eligible owner request; PM fanout uses the owner escalation instant as a lower bound and then applies the PM-local weekday/quiet-hour rules. This prevents a distant PM zone from escalating before the configured unanswered owner stages. The repository must bind those server-selected anchors, subjects and revisions under its transaction; a pure planner is not authorization or dispatch evidence. Historical policy/obligation rows remain unchanged except established supersession after explicit re-assessment.

- 2026-09-30: Stage 2b independent review caught the second autumn overlap occurrence: quiet-hour end resolution must honor the current instant as a lower bound. Preserve the earlier-overlap rule for unanchored candidates, select the later overlap when necessary during eligibility, and record DST_GAP only for an actually nonexistent wall time. Added the New York second-occurrence regression; fresh review and hosted checks remain required.

- 2026-09-30: Resolve the independent review's zone-compatibility follow-up in the new engagement planner: reject numeric-offset strings and canonicalize named IANA zones through Intl; legacy preview semantics stay intact. Activation persistence must still verify the canonical zone against the database's named-zone catalog and bind current recipient preferences. Added case/offset regressions. No activation or dispatch is inferred.

- 2026-09-30: PR #108 candidate review identified immutable-row locks that require privileges absent from the API role. Removed locks on immutable responsibilities, assessments and stage snapshots; retained project-first serialization and mutable outbox fencing. Native checks now exercise activation, latest assessment, preview and SHADOW processing under pdaa_api. No immutable UPDATE privilege is added.
- 2026-09-30: Preserve an active same-policy unresolved cycle when source revocation makes aggregate freshness fall back to a recent project creation date. Continue using the immutable obligation's original due date after source thresholds move, while validating each latest assessment's own stored inputs. Added recent-project revocation and moving-threshold regressions.
- 2026-09-30: Reserve a separate per-project processing timer before material assessment/stage transactions. Last-attempt ordering and a five-minute failure backoff prevent a failing low-ID project from starving another customer's configured due work. Add nullable policy timer columns in migration 23; no extra worker grant or external dispatch is introduced.
- 2026-09-30: Replace two-second freshness sleeps with scoped birth-only synthetic creation/observation timestamps and a one-hour window. Assertions follow the actual UTC weekday: due SHADOW processing suppresses on weekdays and records a future WEEKEND deferral on weekends. Precommit fault checks cover both outcomes; immutable persisted history is never rewritten.
- 2026-09-30: Extend the guarded populated storage fixture with a genuine authorized human status, an unresolved forecast and a nonempty source-satisfaction mask bound to a same-policy assessment. Wire the fixture and restore validator into both disposable customer-composition profiles; encrypted restore must preserve mask, assessment ID, assessment time, policy identity, stage/intent/receipt integrity and terminal UNKNOWN. Fresh exact-SHA review and hosted gates remain pending.

- 2026-10-01: Classify an existing unresolved ProjectFact as source UNKNOWN even when authority selection yields no eligible candidate IDs (expired, not-yet-effective or unapproved versions). MISSING is reserved for an absent ProjectFact. Native expiry checks require blocked activation and SOURCE_UNKNOWN deferral of an existing cycle. Hosted b150 validation found three fixture defects: AccessGrant uses scopeType/scopeId, source-access revision must be read after reader-trigger updates, and the isolated production host expected a recovery receipt only wired into customer profiles. Correct all three; populated source-linked recovery is now wired into the isolated packaged profile as well as both customer-composition profiles. Guarded object connections require exact acceptance mode, run ID, environment, synthetic customer, host/database and readiness-marker contents. Packaged fixtures preserve actual migration/restore ACLs; native fixtures alone reconstruct altered ACLs. No failing gate is waived.
- 2026-10-01: Independent native fixture review corrected the recent-project result assertion to UNRESOLVED/sourceState UNKNOWN and the weekend precommit fault predicate to the actual deferral update. Both paths retain genuine rollback checks.

- 2026-10-01: ee106 passed 1,663 unit tests and all 14 new native engagement cases. Native verification then found six pre-existing broad disclosure checks whose private forecast value equalled today's real as-of/audit date. Choose a private synthetic forecast date ten years beyond the current UTC year in the two fixtures, and retain the exact same whole-payload nondisclosure assertions. Fixed historical effective/validity inputs remain unchanged. This is a fixture correction, not a privacy exception; fresh exact-SHA review and all hosted gates remain required.

## Scheduled retention audit correlation

For AC-AUD-001 and AC-PRV-002 in Issue #14, the scheduled capture purge
carries the Graphile job ID in the existing signed command. The API supplies
its request correlation ID. A nonempty purge writes a batch audit event for
the configured installation and processed count in the same transaction.
The existing row-level tombstones retain their audit links. A retry with
no remaining eligible content records no second batch.

The signed task check verifies job and request attribution and replay denial.
The existing packaged archive rehearsal exercises both a nonempty and empty
batch with the restricted API role. The batch event contains identifiers,
actor attribution and the processed count. Deploy the updated API and worker
together. For rollback, revert the worker, API and repository changes together.

## Stage 2c / Stage 3 capture-and-response batch

Preparation begins after Stage 2b PR #108 merged at `67f0ca2e8420d29161e6d204a13e48be7080a7b7`, reviewed/tested tree `53257948155c7742792c7f27e513409aa1165fb2`. Candidate Foundation 36878685246 and Documentation 36878685590 passed: 1,663 unit, 149 integration and 39 browser tests; exact native 78-table recovery plus isolated packaged and bundled/external customer encrypted recovery. Post-merge Foundation 36881853283 (native verify 110435327847 and packaged production 110435328072) and Documentation 36881853470 completed SUCCESS. No acceptance count changes.

The independent read-only design review of f0d939c recommends one useful vertical batch: immutable capture, authenticated recipient read, append-only raw reply and scoped history. Domain decisions and renderer are implementation preparation only; storage, operator controls, API, UI, browser and recovery evidence remain required before the batch is reviewable or mergeable.

- Explicit customer CAPTURE configuration requires invitation lifetime 900–604800 seconds, content retention 86400–31536000 seconds at least as long as the invitation, stable issuance UUID epoch and at most 32 named raw-response reviewers. Missing configuration and global shadow fail closed. EMAIL remains unreachable.
- Captured request and response metadata stay immutable; separate bounded content rows permit only a server-time, audited PRESENT-to-PURGED transition. Original text is never replaced. Purge runs even when issuance is disabled. Encrypted backups follow the customer's separate backup lifecycle; active-data purge cannot erase existing archives.
- NFR-PRV-004 and AC-PRV-002. The scheduled capture retention route shares the same path check as the update scanner and dispatcher. Its route test exercises unsigned denial, signed purge through the existing repository and nonce replay rejection.
- FR-ESC-005 and AC-UPD-008. The authorized PM escalation shows the saved baseline and forecast, their date difference and schedule revision. Atlas uses its currently authorized reviewed CSV receipt and withdraws those dates after access revocation or receipt expiry. This proves the schedule section of the in-app escalation. Delivery evidence remains a separate criterion requirement.
- Freeze reviewer subjects at request issuance after checking their current project/portfolio PMO administrative grants; OIDC identity roles are checked whenever the reviewer actually authenticates to read. Scheduling cannot infer an offline user's OIDC session. Later body reads intersect that frozen set with current configuration, current identity/grant and exact source ACLs. Configuration additions cannot expand old readership; removal revokes it. The named recipient reads their own raw response only while currently authorized. Project or global administration alone grants no raw-text access.
- The locator is opaque, never a bearer authorization. Read and submit authenticate first and require the exact named OIDC subject, current role/responsibility/grant, OPEN/ACTIVE current policy and generation, unexpired invitation and content, committed capture and the enabled matching issuance epoch. Wrong, missing, expired, superseded and revoked requests share a non-disclosing denial.
- Retain the exact rendered values and immutable source/version/evidence references. Both the current viewer and current named recipient must still read every dependency; otherwise withhold the entire captured message and raw replies. A saved source-access revision is provenance, never permission. Plain text stays untrusted and escaped. No inferred project impact is added.
- A raw reply accepts exact nonempty text up to 8,000 characters and 16,384 UTF-8 bytes, bounded idempotency key and optional same-request correction linkage. Identical retries reuse immutable metadata; changed text under the same key conflicts. Corrections append. Receipt says required facts remain unconfirmed. No canonical, Jira, satisfaction-mask or reminder-state mutation follows receipt alone.
- Capture commits message, invitation, CAPTURED completion and automatic receipt together; no network adapter is invoked. Historical SHADOW suppressions remain terminal. Reissuing a capture exercise requires an explicit audited new generation, not reinterpretation of old receipts.
- Seed a customer issuance gate disabled. Ordinary API routes may read it but cannot enable or rotate it. Explicit operator enablement binds expected gate revision/epoch and a nonquarantined owned database. Restore rotates the gate epoch and disables issuance before connections can resume. Migration, provisioning and restart preserve that state; manually disabling global shadow cannot revive saved invitations. Old invitation epochs and locators are never rewritten.
- Owner UI retains the Antigravity shell and memory Bearer authentication. OIDC redirect state preserves the opaque route. Logout, expiry, account change and denied access clear request bodies and drafts, including late responses. History requires scoped PMO authorization and conservative body gates.
- Full required evidence includes capture/response concurrency and rollback, exact current access and expiry denials, revoked source/reviewer nondisclosure, escaped browser text/session cleanup, finite ACLs, additive upgrade/repeat deployment and populated encrypted restore with PRESENT/PURGED content and old epochs.

Public onboarding/live Jira activation remain disabled under user-confirmed OD-013. Structured choices, absence/delegation, interpretation, human confirmation and live email remain later planned slices. AC-UPD-003 may gain criterion-specific evidence, but AC-UPD-004/009 and story totals must not be claimed from raw-response capture alone.

## Capture-and-response implementation preparation checkpoint

Branch `codex/exec-015-capture-response` contains logical preparation commits only. No full-candidate approval, hosted passing validation or merge is claimed. Root retains edit/Git ownership. The early read-only storage review of d8e8ec found direct SQL quarantine checks and the older incomplete CAPTURED fixture as concrete integration obligations. Direct quarantine checks now protect both birth guards. A narrow fixed-row SECURITY DEFINER gate reader holds a row lock without granting ordinary API gate UPDATE; a separate fixed maximum 100-row purge function grants EXECUTE without content UPDATE/DELETE.

Prepared domain/config/repository code covers explicit bounded CAPTURE configuration, server-owned modes, exact plain-text rendering and dependencies, atomic request/content/invitation/receipt, named-recipient reads, append-only idempotent raw replies, conservative history disclosure and bounded 20-entry history pagination. The signed processing route now invokes the generic bounded processor; a separately signed empty-command retention task purges at most 100 content rows independently of SHADOW. Worker business privileges remain unchanged.

The preparation now includes the explicit PMO capture-generation API with policy/generation concurrency, maintenance-only status/enable/disable, disabled provision seeding and restore epoch rotation, finite table/function ACL reconstruction, 24-migration/84-table inventories, a complete transactional CAPTURED request/invitation/content/raw-response fixture plus incomplete-capture denial, unavailable/synthetic ports, authenticated-before-parser invitation API, generated 60-operation OpenAPI, and recipient/history UI preserving Antigravity's global stylesheet. SQL function quoting and case-insensitive boundary matching were corrected after nonauthor advisory review; neither advisory review is final candidate approval.

Local execution recovered through the approved elevated shell using Node 24.19.0 and pnpm 11.19.0. Frozen installation, build, type checking and lint passed. A bounded two-worker unit run passed 1,735 tests in 101 suites, including the unchanged 15-second startup-disclosure check; an earlier run concurrent with database work exceeded that timeout and is not a passing result. Four synthetic-browser response tests passed, covering escaped text, retry-key reuse, unconfirmed wording, invitation expiry, sign-out, delayed response cleanup, OIDC locator callback and SDK token-expiry cleanup. The identity provider and API in these browser cases are synthetic route fixtures; no live IdP or Jira activation is inferred. Native PostgreSQL clean/repeat deployment, prefix-nine upgrade, complete capture storage/ACL checks, actual operator status/enable/disable and all 152 integration cases in 13 suites passed on `pdaa_test_1790876030731`. Populated native restore passed into retained isolated `pdaa_restore_1790876492604`: all 84 business tables and the migration ledger match exactly, capture/raw-response digests and source-linked engagement integrity remain valid, and immutable history mutations were denied. No application was started against that restore. The isolated rehearsal changes only import resolution and the owned Compose project; the source script SHA-256 is `0adfca2810bc59e29e52f5f510a54a4354a65ed98e3f5584f29fa5eab4283979`, isolated copy `361f1dbe4046f1286203286d21a83e2a0a05607109ad611f9acb6b47257544ab`. This is plaintext native recovery, not encrypted packaged recovery or operator-quarantine acceptance. Final candidate gates remain pending.

Still required for this same coherent batch: finish UNKNOWN recovery, sequencing and retention/backlog coverage; prove expired PRESENT and already PURGED content in populated encrypted recovery, including a restore failure before maintenance commit; finish customer and packaged recovery checks, including the mounted optional configuration and packaged operator command; rerun every required check; obtain separate exact-candidate review; and pass all hosted and post-merge gates. This list is a continuation checkpoint, not a new approval request. Live Jira/OAuth stays disabled.

Checkpoint `3f68525f990ab69ae9e9f7a124716d372f90dcc6` is draft PR #109, tree `7397037603e1a76644644a6bc68857d26dfb0a54`, based on verified main `67f0ca2e8420d29161e6d204a13e48be7080a7b7`. Hosted Documentation `36901825627` passed; Foundation `36901825392` passed unit/database/native recovery steps but its browser job failed the OIDC expiry case. The virtual clock must be installed before SDK timers exist; the corrected four-case suite passed twice locally. Nonauthor checkpoint advisory reviews found no further concrete defect in corrected epoch/replan/operator behavior; final candidate approval remains pending. Five additional native source/reviewer and precommit rollback cases passed with the prior engagement suite (22 targeted cases): revoked sources deny read and idempotent replay, removed current or unfrozen added reviewers cannot read raw history, and capture/invitation/content and response/content faults roll back metadata and audits before safe retry. Continue with replan/sequencing and historical expiry/archive evidence. Expired archive fixtures must use normal pre-data/data/post-data restore ordering in a separately run-owned database, preserving coherent historical lineage and unchanged production guards; do not disable guards on a live source or reduce retention bounds.

Follow-up `16ab7509cdc207714d3170c60c4eb6fd8995b8e4` contains the browser clock correction and five permission/rollback cases. Hosted Documentation `36903143893` passed; Foundation `36903143880` is running. Two further native cases prove a partial-source update or PM-zone replan after capture advances the generation, preserves an unresolved forecast, denies the old locator and creates a fresh owner request (24 targeted cases passed). The initial packaged production job completed authenticated whole-database restore, then its independent scalar recovery receipt rejected 84 tables against its old 78-table/23-migration inventory. Update that exact validator and positive/negative fixtures to 84/24, preserving rejection of old and future counts; a fresh complete production pass remains required.

The next historical archive fixture should contain 53 complete request/response pairs: 51 expired PRESENT, one already PURGED with valid immutable audit, and one live PRESENT. Normal archive restore installs unchanged post-data guards before exercising the real API purge and encrypted backup/restore. Restore must purge exactly 50 per content kind, leave one expired PRESENT pair withheld from readers and the live pair unchanged, preserve prior PURGED content and all metadata/locators/epochs, then allow an API purge of two remaining bodies followed by zero. This is a concrete fixture design, not execution evidence.

Checkpoint `81b63e4ae2c6a4ec8ba3230c16e0e123388c55cc` (tree `1f3fd058440295286dbe9b0bc551bd68562dfae7`) passed all hosted checks: [Foundation 36904689389](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/36904689389) and [Documentation 36904689437](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/36904689437). Logs verified on 2026-10-02 record 1,735 unit, 159 integration and 43 browser tests, exact populated 84-table native recovery, and successful production acceptance. This validates that checkpoint, including the corrected scalar receipt inventory; it does not supply the still-required historical expired-body/backlog encrypted archive proof or final independent candidate approval. PR #109 remains draft and Issue #9 remains open.

On 2026-10-02, the native engagement suite passed all 26 cases after adding same-mask UNKNOWN recovery and claimed-generation reissue denial, and extending overdue sequencing to exclude an earlier generation's actual capture. The fixture uses real database clocks and guarded API-role transitions. UNKNOWN recovery proves a replacement REQUEST is prepared before source recovery and captures afterward without another generation change; it does not rehearse waiting through an already-dispatched five-minute UNKNOWN deferral. CLAIMED denial survives explicit disable/rotate/re-enable and rolls back engagement, stage, outbox and audit changes. Sequencing suppresses the new REQUEST through an allowed audited transition and verifies the first reminder receives the missing-predecessor five-minute wait rather than using the old capture's business-day delay. Independent nonauthor advisory review found no blocker; it is not final immutable-candidate approval. Local lint, typecheck and documentation checks passed. Final hosted gates must run on the next published checkpoint.

On 2026-10-02, the guarded historical archive construction and native maintenance rehearsal passed in owned `pdaa_test_1790910105195`: 53 complete request/response pairs, 51 expired PRESENT, one prior PURGED, and one live PRESENT per content kind. Normal schema pre-data/post-data restoration installs unchanged production guards and finite ACLs; historical canonical/policy/assessment births use existing repositories with fixture-only timestamps, preserving generated envelopes and source dependency hashes. Real deterministic REQUEST snapshots, delayed outbox availability, predecessor links, zone-replan audits and claim leases retain coherent lineage. Native checks proved expired body withholding, 50 request plus 50 response purges by the exported restore-maintenance helper, a following API purge of two bodies then zero, exact metadata/locators, unchanged prior PURGED/live bodies, rollback before maintenance commit with runtime CONNECT still quarantined, and explicit operator re-enable. This is native historical storage/retention proof; it does not establish full cadence activation or encrypted packaged recovery.

The native fixture exposed an acceptance-verifier ordering defect: JSON-sorted content rows change order when their body becomes NULL. Normalize validated content by immutable identity before exact comparison, retaining unique identity, digest, one-way expired purge, fixed audit and per-kind bound checks; the new positive reorder/negative duplicate regression passed. Added fixture guard denial cases (remote/wrong-port/non-test/parameterized targets, production misuse, and before-mutation marker/guard/customer/identity mismatches). Local full-unit validation passed 1,741 tests in 102 files; the subsequent source-equals-target negative case passed with all archive/projection checks (16 targeted tests). Packaged acceptance now builds the same historical fixture in separately owned `capture_history`, runs the real encrypted backup/restore commands, and independently verifies backlog and quarantine. A separate invalid canonical archive is constructed before guards install and must fail the real restore at diagnostic phase `integrity`, preserve all original rows after maintenance rollback, and retain runtime CONNECT quarantine. Hosted execution and final exact-candidate review remain pending; optional configuration/operator composition proof remains to be completed.

The follow-up packaged operator proof uses the unchanged optional `deploy/customer/update-capture.yaml` alongside the isolated acceptance composition. It mounts one explicit capture file into API/operations, checks default SHADOW mode, requires packaged status/enable denial while quarantined, then performs fixture-only marker promotion without granting runtime CONNECT. Real packaged enable/status, disable/epoch rotation and stale-change denial are asserted. A separate API container loads the mounted configuration without starting its server; fixture zone and task keys satisfy both project-update and connector URL/key validation, and the generated task key is registered with the disclosure tracker. Old invitation metadata remains exact and old epochs stay denied after explicit enable. Two host-control unit cases check ordering, no live-mode composition and host environment restoration; these mocked cases do not establish Docker execution. Advisory nonauthor review found the missing connector key setting, which was corrected. The combined encrypted recovery and optional operator/overlay proof still needs hosted execution and independent final exact-candidate approval.

Checkpoint `125e1cf672906a398030aadfa0973fa7a87b4bd1` passed hosted Documentation `36958672295` and native verify in Foundation `36958672301`; production-boundary failed after the historical archive checks at the existing database-restart source projection comparison. The parent project had been seeded after `restore-source.json` was recorded. Move guarded historical preparation before the baseline operations fixture so backup/restore and restart compare the complete original source, with no relaxed projection or refreshed reference snapshot. The real historical encrypted restore and integrity-phase failure steps reached their subsequent outage checks, but the full production run remains failed and must pass fresh validation. Local full-unit validation for the operator follow-up passed 1,744 tests in 103 files; lint and targeted archive/operator checks passed. The final combined candidate must receive new hosted checks and separate nonauthor immutable-SHA reviews before merge.

### Capture sequencing and historical disclosure decisions

- An overdue CAPTURE request must actually commit before reminders can become eligible. Each owner reminder waits its configured business-day difference from the preceding actual capture; PM escalation waits the owner escalation and applies the PM's own calendar. Missing predecessors defer with `UNANSWERED_STAGE_WAIT`. Predecessors must share the current issuance epoch and be at or after the newest initial-request generation, so a reissue cannot consume an older request's timing receipt.
- A source-mask or recipient-zone generation replan prepares a fresh owner request when existing captured locators become invalid. Pending stages stay in the new generation, and terminal receipts retain their history. Every replacement request must pass current capture authorization before its locator is created.
- Prepare that fresh request even while a source is UNKNOWN; processing defers it until current source authorization is restored. A same-mask recovery cannot strand the response path. Stage birth audits bind the configured capture epoch, enabling explicit PMO replacement of prior-epoch READY work while rejecting same-epoch duplicate generations and every CLAIMED or handoff hazard.
- Nonauthor advisory review identified the epoch reissue deadlock and UNKNOWN replan gap; both were fixed. The native epoch case now verifies old-link/replay denial, authorized historical retention, explicit fresh REQUEST recovery, stale approval denial and same-epoch duplicate rejection. The Jira rotation fixture now owns a separate synthetic customer and retention policy, removing a cross-file order dependency and retention race.
- Restore projection allows only independently checked gate quarantine and at most 50 expired request and 50 expired response body purges per customer, each with its fixed audit. Metadata and old invitation epochs/locators remain exact. Added positive and negative projection cases; those unit cases do not replace populated encrypted expiry/backlog evidence.
- Epoch rotation invalidates invitation use. After explicit maintenance enable with the new epoch, retained historical bodies may be read only by frozen and currently authorized readers with current recipient/source access and unexpired retention. `QUARANTINED` history means the invitation is invalid; the UI explains this distinction and returns no response path. Restore does not rewrite old invitations or silently enable issuance.
- Operations uses the domain's public capture and issuance validation schemas through an acyclic workspace dependency, registered in the architecture checker. No external runtime dependency was introduced. Response styles live in a separate scoped stylesheet; the approved global stylesheet remains byte-equivalent.

- 2026-10-02: Exact candidate f20d4ab received three independent nonauthor approvals and passed hosted native validation (1,744 unit, 161 integration, 43 browser tests and exact 84-table recovery). Packaged production failed at host capture-file creation because the base fixture directory is deliberately container-owned. Place the host-generated optional-overlay files in a separate private host-owned sibling directory; retain base fixture ownership, secret disclosure scanning and every production assertion. Eighteen targeted harness tests and lint passed after the correction. Fresh exact-SHA review and complete hosted validation remain required.

- 2026-10-02: e8e1d04 passed exact-candidate native hosted validation again (1,744 unit, 161 integration, 43 browser and 84-table recovery); design/recovery reviewers approved that SHA. Production progressed past the host-owned file fix, then found the Compose configuration inspection excluded the profiled operations service. Explicitly include the existing operations profile for configuration inspection. Actual local Docker Compose config now verifies API and operations capture paths/mounts and default SHADOW without starting containers; all 18 targeted tests and lint passed. Packaged operator commands and complete production acceptance still require a fresh hosted run.

- 2026-10-02: d1b0ac4 passed all hosted native checks (1,744 unit, 161 integration, 43 browser and exact 84-table recovery), with independent design/recovery approval. Production then failed launching the first packaged operator status command. Local owned Docker reproduction showed a nested secret mount into a read-only directory exits 125 when its destination is absent, and succeeds after an empty destination exists. The acceptance harness now creates only that empty destination through fixture-owner UID 1000 using an isolated, network-disabled operations-image process; actual configuration stays in the separate private host-owned directory. Fixture ACLs, existing secrets, runtime CONNECT quarantine and production checks are preserved. All 18 targeted tests and lint passed. Fresh immutable review and complete hosted acceptance remain required.

- 2026-10-02: c7a488a passed hosted native 1,744 unit, 161 integration, 43 browser tests and exact 84-table recovery. Production progressed through historical encrypted restore/rollback, packaged capture operator controls and repeated outage/restart preservation, then stopped at an invalid host-disclosure addSecrets call. The host checker intentionally delegates secret access to the private verifier; addSecrets exists on the in-container checker only. Mount the late-generated task-key file read-only at a fixed separate verifier path, validate its bounded fixture shape, and register it inside the existing guarded disclosure check. No secret values enter command arguments or public receipts. Four new regression tests plus the existing scanner/operator cases passed (20 targeted total); lint and the complete local 1,748-test / 104-file unit suite passed. Fresh complete hosted acceptance remains required; customer-profile gates have not yet run on this candidate.

## Decisions made

- Begin with durable capture/shadow and authenticated response access; production sends require the existing foundation security gate and approved customer email configuration.
- Record human fact evidence on the PostgreSQL clock used for the same-transaction
  freshness assessment. For AC-UPD-006, a faster API host clock must never place
  a just-confirmed fact after that assessment and keep satisfied reminders open.
- Use an opaque locator plus current OIDC recipient/project authorization, never a bearer link with project data.
- Preserve immutable obligation policy snapshots and explicit supersession.
- Keep raw replies and extraction proposals outside canonical facts until human confirmation.
- Keep OD-013 and reviewed spreadsheet import-proposal boundaries in force.

## Risks and mitigations

- A stale policy or revoked recipient could misdirect a message: lock and recheck current grants and policy at claim/send, with a reasoned stop.
- SMTP may return an ambiguous result: UNKNOWN is a quarantined state, not an automatic retry.
- A response can race dispatch: transactional suppression plus a recorded in-flight outcome avoids a false cancellation claim.
- A restored outbox can replay: restore starts outbound disabled and requires reconciliation.

## Validation evidence

- Design [PR #104](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/pull/104): independently reviewed candidate `dfb37b894912b9b4b8d1582611d07a41abce4ae3`, merge `8fa204eb25ee7fe7f14b4f90a15f5048a0d0c9d5`, identical tree `db38a1bcff56dc4775d84eacc7ea9172a30b0269`. Candidate [Foundation](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/36598915585) and [Documentation](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/36598915538), and post-merge [Foundation](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/36602482509) and [Documentation](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/36602482117), passed.
- Pure stage gate [PR #105](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/pull/105): independently reviewed candidate `78d448c66d719ebd0522b4248f9e52360bde1af8`, merge `036b5bb5804b5cf3feab6853845b3cc49a086820`, identical tree `3fa9504ffb4245b88a8bbc3c3ff281dd6e4cfd48`. Candidate [Foundation](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/36600702589), and post-merge [Foundation](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/36603903345) and [Documentation](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/36603903354), passed.
- Stage 2b scheduling/lineage [PR #107](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/pull/107): reviewed candidate `ae856847196d6894cc43c751bac8dbc6f321b96a`, merge `ef56807e78a115a458e250f60a475ff2ce6730e4`, identical tree `ac40c6d253d9cfc0f50dc3cd0a901ee38fa51c47`. Exact-candidate Foundation 36727288467 and Documentation 36727288447 passed; post-merge Foundation 36732009209 and Documentation 36732009414 passed. Native verify passed 1,624 unit, 135 integration and 39 browser tests and populated 78-table restore. This prerequisite added no activation or adapter.
- Stage 2a storage [PR #106](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/pull/106): reviewed candidate `ffc81b3f1e7bcd841625142670bae3b692576007`, merge `a40908840185e7fe4246137ac076261ad4ba834e`, identical tree `7df480462d1d0296dc8dd067ba10f0f946972947`. Exact-candidate Foundation 36725454443 and Documentation 36725454314 passed; post-merge Foundation 36731551729 and Documentation 36731551679 passed. Local execution remains unavailable because the desktop process helper fails before launching PowerShell; required checks run in hosted CI. Native synthetic fixtures test atomic stage/intent commit, uniqueness, concurrent claims, pre-handoff lease expiry, terminal uncertain handoff, reason persistence, immutable receipts, finite ACL reconstruction, empty prefix upgrades and populated restore. They do not prove live email or a recipient response workflow.

## Confirmation with optional Jira write-back

For AC-UPD-006 and FAIL-027, exercise a failed optional Atlas comment
attempt in the existing native confirmation case. Confirm the required
facts after the attempt fails and verify that confirmation closes the
engagement, suppresses pending reminders and leaves the optional attempt
available to the authorized PM for reconciliation. Use the existing
captured-fact, approval and attempt records.

Atlas reviewers retain access to the current-generation evidence when the
engagement's audited close reason is required facts satisfied. Existing
scope, source access, policy revision, retention and restore checks still
apply. The owner invitation and generic response review still require an
active engagement. Reverting the authorization change restores the earlier
Atlas review gate. The change uses the existing audit records and schema.

Exercise the dispatch race with a native fixture that has a captured owner
request and due reminders. Commit the reviewer’s confirmation after the
worker's project-selection transaction, before its dispatch transaction.
Verify that the already-selected worker rechecks the closed engagement,
claims no suppressed intent and creates no second capture. The existing
partial-response and failed-comment cases cover clarification and confirmation
without optional write-back. This evidence uses capture mode and needs no
mail delivery, schema change or change to the dispatch policy.

## Manual pause, resume and close

For FR-ESC-007, FR-AUD-001/003 and NFR-SEC-001, a PMO administrator with a
current project or owning portfolio grant can control the current update cycle
under **Captured update requests**. Each change requires a brief reason and
appears in **Workflow audit**. Reload the status after a conflicting or
unconfirmed change.

Pause holds pending requests and replies until an authorized resume. Resume
uses the existing scheduler and access, calendar and evidence checks. Close
ends the selected cycle and suppresses its pending stages in the same
transaction. The original assessment and request history remain available to
authorized readers. A new cycle can begin under a different policy or when
the project becomes current and later goes overdue. A verified update dated
after closure can make the latter transition even if the scheduler misses its
fresh period. The closed cycle's missing facts remain unresolved until updated.

Use the existing project lock, engagement states, append-only audit and
outbox suppression. Reuse the current audit ID to reject actions against a
changed engagement. Verify the role and revision guards, paused dispatch,
resume, and closed cycle deduplication in the native fixture. If the controls
must be withdrawn after use, remove the UI and command route with its contract
while retaining data-layer closure checks. Resolve paused cycles before removing
their resume control.

## Recipient cadence requests

For FR-UPD-011, FR-AUD-001/003 and NFR-SEC-001, use the active invitation to
record an absence date, nomination of another authorized project owner, a
request that does not apply, or a request for PM reassignment. Treat each
submission as a request for human review. Keep it out of fact interpretation
and preserve the current cadence until an authorized workflow command changes
it. The configured PM and scoped PMO can see the latest requests on the
existing capture history panel while the engagement and capture context remain
current. A request contains only its structured choice and the applicable date
or nominee, with no free-text personal details.

Reuse the project-first invitation guard and the existing append-only audit
record. A retry of the same invitation command returns its original receipt.
The future delegate approval must recheck the nominee's current responsibility
and grant, suppress old-owner intents and schedule the replacement in one
transaction. This submission path can roll back with its UI and OpenAPI while
retaining the recorded history. Verify the invitation recipient, retry, project
scope, reviewer visibility and unchanged fact and dispatch state in the
existing synthetic fixture.

## Approve an update-cycle reassignment

For FR-UPD-011, FR-ESC-006 and NFR-SEC-001, a scoped PMO administrator can
reassign the current cycle to another authorized project owner. A paused
cycle requires the explicit **Reassign and resume** action. The command checks
the current engagement revision, delegate responsibility, grant and source
access before it records the reason, suppresses outstanding old-generation
stages, and prepares a fresh request and cadence for the delegate. Commit the
owner and generation change, stage replacements and audit together. Keep the
underlying obligation, current policy and prior responses and attempt history.
The worker uses the effective engagement owner for the current generation.

Verify scoped denial, rollback on a failed transfer, old invitation denial,
the delegate's invitation and follow-up schedule, and the same obligation ID
under the restricted API role. The feature is for existing capture and shadow
cycles. Revert the controls with their contract while retaining application
reads and scheduling for any recorded delegates, or resolve active delegated
cycles before a full application rollback.

## Shared owner and PM escalation

For FR-ESC-003, FR-ESC-005, FR-ESC-006 and AC-UPD-008, keep one escalation
intent when the same subject is both the current owner and the configured PM.
The stage keeps the owner's schedule and continues to wait for the prior
owner stages. The recipient can read the original request, preceding stage
history and available impact through the existing invitation when their PM
role and grant are current. An owner-only session keeps its ordinary request
access. A different owner and PM continue to receive separate stages.

Verify activation and stored escalation history in the existing capture
fixture, including a same-subject read with and without the PM role. The
change uses the existing schema and authorization checks. Revert the code
to restore the previous planner and context gate. Resolve any shared-recipient
policy before reverting, since the previous planner cannot activate it.

## Team-lead escalation policy

For FR-ESC-004, FR-ESC-005 and FR-ESC-006 in Issue #9, a project PMO can
name a team lead and choose a business-day offset greater than the configured
PM offset. New policies default to a disabled lead cascade. Omission during an
edit preserves the last setting, and an explicit null disables it. Existing
policy revisions keep their current schedules. Use the existing policy editor,
revision check and audit ledger for configuration.

The later stage uses the current owner, configured PM and authorized team
lead, with one intent per subject. Each recipient uses their own calendar.
In CAPTURE mode, the later stage waits for an actual PM capture in the same
issuance epoch and current request lineage, including a shared owner/PM stage.
It then waits the policy's business-day difference from that capture.
Existing satisfaction, closure, pause, shadow and source checks apply. The
lead uses the existing recipient invitation and can see authorized escalation
context under a current team-lead grant and project responsibility. The lead
finds their invitation in captured requests. If the lead also owns the update
or serves as PM, the later stage retains one invitation and accepts either
current entitlement for that named recipient.

The change adds nullable policy fields and extends the existing stage role and
policy guard. Apply the matching migration before deploying the API. Verify
stage order, old policy defaults, deduplication, scope, revocation, and
suppression after confirmation. Disable active lead policies and settle their
stages before rolling back application code. Keep audit and stage history in
the retained schema. Customer email requires the separate delivery gate.

Focused local evidence covers clean and repeat deployment, upgrade from
populated nine- and 24-migration baselines, and the policy editor's save, preview and
disable flow. The worker defers all later recipients when the owner's first
escalation is captured but the PM's is missing. After PM capture it calculates
the next eligible time from that receipt. A saved team-lead invitation shows
permitted request history and denies access after the lead grant is removed.

### Responses to escalation

For AC-UPD-009 and FAIL-011, PM and team-lead recipients can use the
configured choices and correct their own replies through the captured
invitation. The existing scoped PMO reviewer can request clarification or
confirm facts from these replies. The recipient and reviewer checks still
use current grants, frozen invitation scope, current source readership and
retention. Provider interpretation remains limited to owner replies.
Confirmation uses the existing fact ledger and due-stage
recalculation. After the earlier PM escalation, an authoritative partial
reply suppresses the pending lead stages that included the confirmed fact
and keeps the outstanding fact in the replacement stages.

Once the focused owner request is captured, a replacement can reuse its
earlier PM capture for timing if that capture also asked for the outstanding
facts and belongs to the same issuance epoch. The worker follows only stage
replacements caused by satisfied facts. This preserves the wait without
repeating the earlier escalation.

The existing native suite verifies lead choice submission and denial after
grant revocation, a corrected PM reply, reviewer authorization, recorded
timing and suppression. No schema, connector scope or notification transport
changes are required. Reverting the application change restores the
previous review and choice availability for escalation replies.

## Completion summary

The [engagement acceptance record](EXEC-075-update-notification-channels.md#engagement-acceptance-evidence)
collects the executed software evidence for Issue #9. Customer activation
and inbox delivery remain open.
