# Decision Log

## STORY-016 through STORY-019 update engagement software acceptance, 2026-12-09

Accept the shipped engagement workflow under the existing controller
delegation once main verifies the implementation merge and this acceptance
record passes independent review, required checks and verified merge. The
record brings R1 to 24 of 33 stories and the combined total to 27 of 38.
Issue #9 still tracks customer SMTP activation and inbox delivery.
[Acceptance evidence](../04-delivery/exec-plans/EXEC-075-update-notification-channels.md#engagement-acceptance-evidence)

## STORY-006 connector contract software acceptance, 2026-12-07

Accept STORY-006 under the existing controller delegation once this change
passes independent review, required checks and verified merge. AC-MNT-003
retains the synthetic Jira adapter and runtime evidence. Atlas exercises the
shared comment write interface through comparison, one approved attempt and
exact effect reconciliation. Issue #7 remains open for the live Jira read
scope, and Issue #10 tracks external write-back.

## STORY-035 outbound shadow software acceptance, 2026-12-06

Accept the shipped shadow controls for AC-APP-006 under the existing
controller delegation, effective after independent review, required checks
and verified merge of the acceptance record. Issue #14 remains open for
its other release requirements. Customer Jira and SMTP activation retain
their gates. [Acceptance evidence](../04-delivery/exec-plans/EXEC-073-outbound-shadow-controls.md#software-acceptance)

## STORY-031 report-run fact set software acceptance, 2026-11-27

Accept the frozen report-run fact set under existing controller delegation.
This decision takes effect after independent review, required checks and
verified merge of the acceptance record. Issue #13 remains open for the rest
of the reporting scope. [Acceptance evidence](../05-quality/ATLAS_RELEASE_EVIDENCE.md#versioned-report-software-acceptance)

## EXEC-048 delivery concern design approval, 2026-11-23

Approve the bounded [EXEC-048 design](../04-delivery/exec-plans/EXEC-048-delivery-concern.md)
under delegated controller authority. Independent non-author review approved
corrected design SHA256 `E0D2F0B6A935D643195AB28A74B1B5813BD23CB2D6089E0032EA92F4FE172E26`.
Use explicit project critical-target policy, authorized source evidence and a
single assessment instant. Preserve the recorded reported status and separate
schedule result. Exact implementation review, hosted verification and software
acceptance remain gated.

## STORY-009 reviewed CSV import software acceptance, 2026-11-18

Accept the approved CSV alternative under the existing controller delegation,
effective after this record's review, required checks and verified merge.
PR #168 supplies real preview, reviewed-row receipt, replay and recovery
evidence. Only STORY-009 gains credit, bringing R1 to 5/33 and overall to 8/38
when the decision takes effect. Issue #7 remains open for its other scope.
[Acceptance record](../05-quality/CSV_REVIEWED_IMPORT_ACCEPTANCE.md)

## EXEC-020 bounded PM history design approval, 2026-10-22

Under the Product Owner's existing controller delegation, approve the bounded
[EXEC-020 design](../04-delivery/exec-plans/EXEC-020-pm-escalation-history.md).
Separate non-author design and coverage reviews approved the complete pre-edit
file SHA256 `74ca1bd478b0f20e370efe08e317404c41e6e4af3c280fcb8c51fd3acfbe10be`.
Implementation must retain every existing PM invitation gate, independently
check each origin's current permissions/retention and withhold original reviewer
names, digests, locators and raw replies. Historical text is not a current fact;
project impact remains UNKNOWN. Preserve schema, immutable messages and privileges.
Exact-candidate implementation reviews, all validation and verified merge remain
required. No full AC-UPD-008, E2E-ESC-008 or Issue #9 acceptance is delegated by
this bounded design record. Original19/20 capture remains stopped.

PR #113 separately completed its exact-candidate, actual merge-tree/ordered-parent
and post-merge gates at 9e1d84323c280b74f4f17bf62de80ec664e600fc. Its STORY-008/013
acceptance is effective: R0 3/5, R1 4/33, total 7/38. Issues #7/#8 remain open.
OD-013/014, proposal-only imports and all five release holds remain in force.


## STORY-008 and STORY-013 software acceptance, 2026-10-22

Under the Product Owner's existing controller delegation, accept only STORY-008
(FR-CON-004/005/010, NFR-REL-001, NFR-SEC-006; AC-CON-004/007) and STORY-013
(FR-HLT-001/002, FR-UPD-001; AC-HLT-001/002). Separate non-author complete-story
audits find all canonical requirements satisfied on verified PR #112 merge
58da66bcb4d2db78b5d7f3e1e6adf8ffdaced758/tree1a6115c. Exact reviewed candidate
fbad59b and actual merge pass required Foundation and Documentation checks,
including packaged/customer and exact 85-table recovery evidence.

This decision becomes effective only after the acceptance/traceability increment
itself passes independent exact-candidate review, required CI and verified merge.
Complete evidence, limitations and recovery are in
[webhook acceptance](../05-quality/JIRA_WEBHOOK_RECONCILIATION_ACCEPTANCE.md) and
[freshness acceptance](../05-quality/FRESHNESS_COMPLETENESS_ACCEPTANCE.md).
Then R0 remains 3/5, R1 is 4/33 (12.1%) and combined acceptance is 7/38 (18.4%).
No denominator or requirement/test ownership changes. Other stories and Issues
#7/#8/#9 remain open; shared GOLDEN-003, delivery, interpretation and approval work
retain their existing scope. OD-013/014, reviewed-proposal imports, all five
release/security/customer holds and stopped Original19/20 capture remain in force.



## EXEC-015 durable engagement storage sequence, 2026-09-30

The approved design in PR #104 and decision core in PR #105 are merged with required post-merge checks passed. Continue its implementation in reviewable stages. Storage Stage 2a keeps exact composite obligation/policy/assessment lineage, immutable stage snapshots, unique stage/outbox intents, fenced pre-handoff claims and terminal UNKNOWN handoff outcomes. PostgreSQL writes the append-only transition receipt atomically with the outbox transition; callers cannot supply a dispatch receipt directly. The new tables grant no API/worker access until the processing candidate passes review. EMAIL is a stored proposal mode only; no adapter, credential or network capability is introduced.

Rebuild existing ProjectUpdate table/function ACLs centrally after upgrade and restore; migration-only grants are otherwise lost during privilege reconstruction. Include every public business table in exact-row recovery evidence and require populated new histories. This storage slice does not satisfy AC-UPD-007 or AC-WFL-001 by itself. Next add explicit activation, recipient-local reason calculation, current source and recipient authorization and signed shadow/capture dispatch. Preserve reviewed spreadsheet proposals, OD-013 and accepted-story totals.


## EXEC-013 persisted schedule overdue design, 2026-09-29

Approve the bounded design in [EXEC-013](../04-delivery/exec-plans/EXEC-013-persisted-schedule-overdue.md)
after independent non-author design review. Keep schedule timezone and overdue
thresholds in an append-only project policy separate from update freshness. New
projects without a user revision resolve to SYSTEM_DEFAULT UTC/one local day;
existing projects receive revision 1 with those values. A PMO administrator
must also hold project scope to write policy. The transaction serializes writes
and assessment snapshots, records an audit event, and keeps replays frozen.
Evaluate only the sealed canonical graph, retain selected date/target/revision
inputs including clear and unassessable targets, and do not load reviewed import
proposals or provider output.

The design review required persisted rule-coverage compatibility, fixed-clock
boundary/replay evidence, existing-project migration evidence, least-privilege
table grants, and a rollback pause that keeps the API offline whenever a
non-default policy would be misread by old code. These are implementation gates,
not validation results. The user-selected proposal-only import behavior and
OD-013's disabled live OAuth/Jira onboarding remain unchanged.

This decision approves design only. The implementation PR still requires
independent exact-head code review and passing Foundation, Documentation,
migration, recovery and browser gates. AC-HLT-007/STORY-013..015 acceptance and
Issue #8 remain open; accepted totals stay R0 3/5 and R1 2/33 (5/38 combined).
No release or customer activation is approved.

## EXEC-011 source-authorized blocker-age design, 2026-09-27

Approve the plan-only design in [EXEC-011](../04-delivery/exec-plans/EXEC-011-authority-backed-blocker-age.md), independently reviewed at Proposed design section SHA256 `58ad9c83f9dd3b2cae3c3b74529c45aab73d02f09b3659f3fa7cc41d77e139a2` in candidate `83df679cd847f3ded110c1bb0ccc90bb63e02431` against base `93290cfa1fa209ce8db2f1c48c0d6082bb6c8be7`. The exact fact identities and source authority rules, blocker inventory attestation, current-open-period date semantics, coverage states, lock order, customer-scoped threshold capability, finite captured audit retention, source-access rechecks and atomic reopen/date update are part of the approved boundary. Withdrawal cannot reactivate an older date, and reopen retries cannot append duplicate date versions.

The reviewer found no blockers. Preserve project-first locking and serialize different-key reopen requests with a row lock or compare-and-set when implementing the command. The plan-only PR may merge only after independent review of its final exact head and green Foundation and Documentation validations on that head. Start application implementation only after that PR is merged. The implementation PR may merge only after separate exact-candidate code review, hosted CI, integration, upgrade and recovery checks pass.

This decision approves design only. AC-HLT-003/STORY-013..015 acceptance remains open; Issue #8 remains open; accepted-story totals remain R0 3/5 and R1 2/33 (5/38 combined, 13.2%). No release or customer activation is approved.

## EXEC-009 Jira Cloud distribution and comment-data gates, 2026-09-26

Current Atlassian guidance says apps that collect API tokens or instruct customers to create individual OAuth 2.0 3LO apps do not comply with its cloud app requirements; it recommends one distributable 3LO app. The configured OAuth redirect URI must exactly match the registered app callback. See [Atlassian 3LO app guidance](https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/). The customer-hosted product architecture has no vendor-operated callback/control plane. This creates an unresolved app-distribution, callback reachability and client-secret delivery decision (OD-013). Do not add customer-specific app instructions, token collection, public OAuth callback, onboarding UI or live activation until an approved design resolves it.

Jira comment reads return body data with comment metadata. Do not call comment endpoints or persist comment bodies/authors until OD-014 approves purpose, visibility, access, retention and deletion policy. Continue synthetic redaction work and independent issue/changelog/link/sprint sources. These constraints do not waive Issue #7 scope; AC-CON-001/003 and story acceptance stay open.

## EXEC-009 layered Jira unknown-outcome retry policy, 2026-09-26

AC-MNT-003 review clarified two retry boundaries already present in the implementation. A Jira adapter classifies an ambiguous provider response as `UNKNOWN_OUTCOME` once and supplies no immediate retry hint; the shared adapter retry advice remains limited to rate-limit and temporary-unavailability failures. The durable scheduled-read runtime separately retries that idempotent job with capped exponential backoff for at most five claims. A failed read commits neither its page receipt nor its cursor transition, so the retry begins from the same persisted source position.

The integration evidence must assert both the safe adapter result and the durable job state/cursor behavior. This is not approval for live Jira activation, comment reads, canonical fact publication, or Issue #7 acceptance.

## EXEC-009 PR #58 merge and current integration boundary, 2026-09-26

PR #58 merged the exact reviewed 71-file candidate `5977f08c6a453d079e647814cafd4ace425a5df1` as `8d9700da69b45f033c5304b1c09999680f49fd34`. The merge tree equals the candidate tree `671090e3b46fae3b1e245f295093587bb5a0ca7c`; ordered parents are the prior main `4fc1b24f3ece9c10cce30ee6dc054455b5777b6e` and candidate. Exact-candidate Foundation, Documentation, production TLS/OIDC/customer-profile, package, upgrade and recovery gates passed. No source proposals were published as canonical facts and no acceptance totals changed.

The verified PR merge contains 13 migrations and 63 business tables; this corrects earlier checkpoint text that listed 12 and 61. Post-merge Foundation run `36181813845` completed successfully on attempt 2: the targeted Browser workflows retry `108244821250` passed, and isolated production-boundary job `108244822443` passed. Main Documentation run `36181813787` also passed. The exact-candidate and post-merge evidence are distinct; each new PR still requires checks on its exact final head and separate non-author review.

Proceed with bounded synthetic-first Jira issue links, allowlisted changelog fields, selected custom fields, and board/sprint reads through explicit board-to-project mappings. Keep every entity under the first-party connector identity/page contract, enforce project allowlists at both endpoints, check configured OAuth scopes before a source can be healthy, and keep SDK types inside the connector package. Comments remain disabled under OD-014; OAuth callback/onboarding/live activation remain disabled under OD-013. All acceptance criteria remain open until their full evidence is complete.

## EXEC-009 reviewed spreadsheet import semantics, 2026-09-24

The Product Owner selected durable reviewed-import proposals as the import
commit outcome. A user may select eligible rows from an authorized CSV preview;
the system records an immutable receipt for that selection, tied to the exact
preview rows, source/configuration/mapping revisions and current project/source-
reader authorization. The receipt records review intent only. It does not append,
publish or update canonical project facts, assert `SYSTEM_VERIFIED`, or authorize
any external write. Invalid, identity-ambiguous, stale or expired rows cannot be
selected. Preserve existing fact history and keep Issue #7 acceptance open.

Implement CSV upload/preview/review in this batch. Defer XLSX parsing until a
permissively licensed parser is independently checked for actual expanded-byte,
entry-count, workbook/worksheet/row/column/cell, execution-time and concurrency
bounds, with adversarial fixtures and a registered dependency review. The reviewed
research found the available candidate parser path did not yet provide sufficient
verified resource bounds; do not add an unverified XLSX runtime dependency.

## EXEC-009 Stage 3 Jira reader, 2026-09-24

Proceed with the bounded Jira Cloud read adapter behind the first-party
`ReadOnlyConnector` contract. Pin approved MIT `jira.js` 6.2.0 inside the new
connector-specific workspace package. Require caller-supplied project-key mapping
and explicit typed scalar field mapping; query only those Jira project keys and
retain Jira-side project/issue visibility filtering. Normalize results into typed
proposals without asserting provenance or publishing fact versions. Keep the SDK
client and any token handling inside the adapter package. This authorizes no live
credential activation, OAuth persistence, webhook, write, app route or Issue #7
acceptance. Complete exact-candidate review and checks before PR merge.

## EXEC-009 Jira runtime follow-up, 2026-09-24

Proceed with the bounded Jira Cloud runtime behind the Stage 3 read adapter.
Persist OAuth credentials using the credential keyring, single-owner refresh
lease, operation/revision fencing and atomic rotated-token commit. Verify the
selected Cloud ID and read scope on each access. Accept an administrator-secret
HMAC webhook only after a durable event receipt and idempotent reconciliation job
are committed; treat its payload as a wake-up signal and fetch Jira state through
the read adapter. Dispatch one-time internal tasks with signed short-lived
requests and database nonce receipts. Persist proposals, cursor progress, source
health and service receipts under the current configuration and exact active
source/project grants, without impersonating a human or publishing source facts.

The independent design review cleared refresh ownership/late-response fencing,
page-commit authorization races, and the requested crash/recovery cases. The
follow-up adds source-scoped uniqueness for authenticated webhook body digests,
so duplicate bodies reuse their original receipt across delivery-ID changes.
Definitive OAuth 429 responses release the refresh lease and honor bounded
Retry-After; ambiguous refresh outcomes still require reauthorization. This
increment does not add a public OAuth authorization callback or UI, Jira write,
source-fact publication, or Issue #7 acceptance. Complete exact-candidate review,
database/recovery checks and matching hosted workflows before merge.

## EXEC-009 durable proposal persistence design, 2026-09-23

Approve the Stage 2 design in
[EXEC-009](../04-delivery/exec-plans/EXEC-009-read-only-ingestion.md), reviewed
independently at section SHA256
`3dcc2f58a4d0762b0a351a3265b45bed08e4f7661216216b014975091a8ad563`.
Persist connector-instance, external-record, source-revision, mapping-projection,
per-fact stream and command/event/import receipt identities independently. Same
source revision with changed source digest and same revision/mapping projection
with changed proposal digest are integrity conflicts. CSV identity is exact
customer/source/sheet/key and excludes filename/row order. Require both current
project grants and a current per-project source-reader ACL for content and
replays. Use a never-reset cursor revision and generation-fenced explicit reset.
Retain proposals separately from immutable receipt metadata with customer-set
expiry, fail closed without retention configuration, and redact expired content
while preserving permitted hashes, identities and finite outcomes.

The independent review's P1 design findings were resolved in the reviewed
section. This approves only the synthetic-first durable proposal control plane;
it does not approve source-evidence publication, live Jira authorization,
credential/webhook processing, worker privileges, external writes or story
acceptance. Proceed with additive schema and native scoped repositories after
this gate; preserve all released migrations.

## EXEC-009 Stage 2 implementation checkpoint, 2026-09-23

The additive implementation now contains 14 ingestion tables, scoped services,
finite grants and receipt/configuration/cursor/proposal controls. The database-
independent unit suite passes 1,489 tests across 74 files; Prisma validation and
strict package TypeScript checks pass. Local Docker/PostgreSQL is unavailable, so
native migration, integration/COMMIT, populated-prefix-nine upgrade and encrypted
recovery evidence remain pending. The default `pdaa` database was not used. Keep
the source-publication boundary, accepted-story totals and Issue #7 status unchanged
until those gates and exact-candidate review/CI are complete.

## Scalar merge and next synthetic ingestion batch, 2026-09-22

PR54 merged exact reviewed candidate `2929a14` as `ddbafb4` after green required CI and
independent original-artifact/source reviews. [Scalar validation](../05-quality/SCALAR_RECONCILIATION_VALIDATION.md)
records postmerge raw-source/migration/style verification and criterion disposition:
FAIL-009 implemented; AC-EVD-004/STORY-012/Issue6 remain open for full shared
GOLDEN-003. No release/activation or accepted-story increment is inferred.

Proceed to approved Issue7 via EXEC-009's independently reviewed synthetic read
contract and CSV dry-run core. Treat unmatched new keys alongside missing prior
keys as identity review, never inferred renaming; optional blanks do not clear facts.
Trusted scope is supplied separately from adapter data. Use bounded pure helpers,
existing Zod and canonical fact schemas; no new SDK, infrastructure or permission.
Actual Jira/XLSX, durable ingestion and user-facing workflows remain next stages,
not waived acceptance. Final implementation/CI/independent review gates still apply.

## Scalar reconciliation implementation design, 2026-09-13

Approve EXEC-008 design candidate `5e5987a343c9c7cc6fcf876fd2f9b6451473a593`
under delegated routine authority after independent workflow and persistence
reviews found no P0/P1 blockers. Use a separate scalar request family with explicit
policy opt-in and manager action; immutable owned assessments and all conflict
contributors determine one fact-level business identity. Pin configuration receipt
and portfolio in append-only assignment history so later configuration cannot
invalidate a legitimate legacy unassigned request. Preserve ordinary evidence-read
authorization and independently enforce exact current PM request delivery.
No milestone fabrication, external action, source selection, new dependency or
story acceptance. Proceed with implementation and all EXEC-008 validation gates.

## Canonical reconciliation integration; remaining scalar request gate, 2026-09-13

Under the existing implementation delegation, record verified canonical milestone
request integration through PR #51, not full AC-EVD-004/STORY-012 acceptance.
[Milestone reconciliation validation](../05-quality/MILESTONE_CONSISTENCY_VALIDATION.md)
binds the exact candidate, independent source/acceptance/distribution reviews,
required passing CI, original artifacts and verified merge
`42bcd1104a709fc2adab5368f277144f390f42c9`.

The post-integration acceptance review identified a remaining generic scalar
request path. FR-EVD-007/012's retention/nonselection behavior is implemented, but
FAIL-009's referenced recovery specification additionally requires requesting
reconciliation. A scalar flag is not a durable request, and the canonical rule
correctly refuses unresolved scalar targets. FAIL-009 belongs only to AC-EVD-004;
it is not the shared GOLDEN-003 health/Q&A remainder. Keep FAIL-009/STORY-012
planned and Issue #6 open. Mark only INT-EVD-004's complete literal test behavior
implemented. Do not narrow the recovery specification or change test ownership
as an acceptance shortcut.

Next, prepare a concrete generic scalar-conflict request design under the existing
approved requirements, with independent schema/permission/API/UI/recovery review
before implementation. No generic request DDL or new product behavior is approved
by this progress record. Accepted counts stay R0 3/5 and R1 2/33. All five customer
release gates, 728 unresolved High/Critical scanner occurrences and real-source
activation remain open. Earlier decisions below retain their historical scope.

## Milestone consistency kernel, 2026-09-12

Under delegated routine authority and independent Stage 1 design approval, adopt
EXEC-007's explicit state bindings, shared budgets and conservative historical
predicate. COMPLETE versus mandatory OPEN/IN_PROGRESS is a cross-fact contradiction
only when every required state independently resolves from current readable
evidence. CANCELLED, missing links/bindings/policy or another unresolved target
cannot yield that conclusion. Retain all agreeing-source support and independent
scalar dimensions; restriction withholds the entire result. A negative check does
not close an old case. This internal component creates no PM request or new story
acceptance. Concrete persistence, permissions and delivery designs remain gated.

Also repair queued browser-disclosure work before context destruction, preserving
bounded failure and late-close checks. The failed main run remains failed evidence;
new required CI and independent exact-candidate review must pass before merge.

## Project evidence workflow acceptance, 2026-09-12

Under the Product Owner's existing delegation, the controller accepts the verified
PR #47 workflow for AC-EVD-001/002/003 and AC-ADM-003, completing STORY-011.
The exact candidate, independent reviews, successful required checks, original
artifacts and verified merge are recorded in
[PROJECT_EVIDENCE_WORKFLOW_VALIDATION](../05-quality/PROJECT_EVIDENCE_WORKFLOW_VALIDATION.md).
Routine design remains EXEC-006: literal project fact keys, explicit human
confirmation, PMO-only authority/source-reader configuration, and server-owned
historical captures with current authorization. No canonical binding is inferred
from a fact key. Configuration does not become human approval or verified evidence.

Issue #6 stays open for AC-EVD-004 / GOLDEN-003 and STORY-012. R0 remains 3/5;
R1 is 2/33 accepted stories. All five commercial/customer release gates and
real-source activation remain open; no legal/security disposition is added.
The next coherent increment needs explicit canonical state-evidence binding,
bounded milestone contradiction checks and a durable deduplicated internal PM
request under current recipient/source permissions. Its design and implementation
must pass their own review and validation; this record does not approve a new plan.

## Synthetic canonical model activation, 2026-09-09

Under delegated implementation authority, start EXEC-004 after PR #40's verified
merge `5d45e1d0da36218f27b81c55201ec3d3affa1560`. Independent private sequencing and
design reviews support this bounded transition. This decision explicitly supersedes
the historical next-task interpretation in PUBLICATION_RECORD.md and status,
applying the master plan's foundation-control/per-increment/release distinction
and ADR-010. Real-source activation, Issue #5, STORY-004/005 and all unresolved
security/distribution/signing criteria stay open. Accepted story counts do not change.

Start with an internal deterministic temporal fact model for FR-EVD-001/002/003/
004/006/007/010/012. It retains source versions, evidence dependencies and independent
fact dimensions, with explicit as-of and ambiguous-tie behavior. It is not an
authority decision or a public read/write service. Complete current authorization,
trusted ingestion, durable versioning, policy resolution and API/browser evidence
in subsequent reviewed increments. Tracked planning and each immutable code
candidate require independent non-author review and applicable validation.

| Decision                                                                       | Date       | Status                               | Reference                |
| ------------------------------------------------------------------------------ | ---------- | ------------------------------------ | ------------------------ |
| Build as a standalone product rather than inside AvalaOS                       | 2026-09-05 | Accepted                             | BRD, PRODUCT_SCOPE       |
| Position as delivery assurance and coordination, not only reporting            | 2026-09-05 | Accepted                             | VISION_AND_STRATEGY      |
| Use a TypeScript-first modular monolith                                        | 2026-09-05 | Accepted under 2026-09-06 delegation | ADR-001, ADR-008         |
| Use PostgreSQL and pgvector                                                    | 2026-09-05 | Accepted under 2026-09-06 delegation | ADR-002                  |
| Use Graphile Worker for schedules and durable background work                  | 2026-09-05 | Accepted under 2026-09-06 delegation | ADR-003                  |
| Use customer-controlled AI provider routing                                    | 2026-09-05 | Accepted                             | ADR-004                  |
| Use customer-hosted, single-tenant deployments first                           | 2026-09-05 | Accepted                             | ADR-005                  |
| Require human approval for material writes                                     | 2026-09-05 | Accepted                             | ADR-007                  |
| Adopt libraries through package managers, not copied repositories              | 2026-09-05 | Accepted                             | OPEN_SOURCE_POLICY       |
| Defer broad connector support until the Jira-plus-spreadsheet loop is complete | 2026-09-05 | Accepted                             | RELEASE-1-VERTICAL-SLICE |

## 2026-09-06 delegated controller decisions

The Product Owner authorized applying the five controller corrections and starting
implementation. Routine baseline/ADR decisions below are accepted under that
delegation; independent review, checks and merge remain separate evidence gates.

| Decision                                                                | Disposition                                    | Reference                                               |
| ----------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------- |
| Routine baseline and ADR approval                                       | Delegated to controller after documented gates | DOCUMENT_CONTROL.md                                     |
| Preserve fact origin through staleness/conflict                         | Accepted                                       | ADR-009                                                 |
| Security enforced in foundation; review exact candidate with non-author | Accepted                                       | ADR-010, CONTRIBUTING.md                                |
| R1 Jira comments only; fields R2                                        | Accepted                                       | OD-003, ADR-010                                         |
| R1 single-project Q&A; portfolio analysis R3                            | Accepted                                       | ADR-010                                                 |
| R1 weekday/timezone/quiet hours; holidays R2                            | Accepted                                       | OD-006, ADR-010                                         |
| PowerPoint required; PDF optional; two initial contradictions           | Accepted                                       | OD-007, ADR-010                                         |
| Independent information satisfaction and external action                | Accepted                                       | WORKFLOW_ARCHITECTURE.md                                |
| Retry preflight and restore quarantine                                  | Accepted                                       | APPROVAL_AND_WRITEBACK.md, DEPLOYMENT_AND_OPERATIONS.md |
| No unsupported commercial outcome claim                                 | Retain proposed terms; measure pilot evidence  | PILOT_SUCCESS_METRICS.md                                |

## Publication and partial-increment acceptance, 2026-09-06

The Product Owner explicitly approved public publication. PRs #2/#3/#4 merged
after separate exact-candidate review and passing remote checks. Four milestones
and ten implementation issues are published. Accept the foundation merge only
for its documented synthetic scope; keep STORY-001..005 in progress until their
full contracts pass. Tailwind and pgvector deferrals are outstanding requirement
work, not approved waivers. R0 remains 0/5 and R1 0/33 accepted.

## Customer-hosted boundary implementation, 2026-09-06

Accept ADR-011's native React/Tailwind layer, explicit production file secrets,
shared verified database transport and configurable OIDC scope/logout behavior
under delegated routine architecture authority. Modern pnpm deploy and bounded
optional-build-peer metadata hooks separate runtime packages from development
tools; upstream package files are unchanged. Controlled TLS/Keycloak fixtures run
only in isolated development containers. Commercial distribution, OS license
review, complete notices and final image vulnerability disposition are not waived.
EXEC-003 remains open until its complete acceptance scope is evidenced.

## Executable foundation contracts, 2026-09-06

Accept ADR-012 under delegated routine architecture authority. Shared Zod schemas
generate OpenAPI and validate requests/successful responses; development-only Ajv
independently verifies actual HTTP bodies. Exact MIT Ajv 8.20.0 and ajv-formats
3.0.1 are approved for development validation. TypeScript import/package gates
enforce the documented boundaries, and worker heartbeat persistence moves behind
a domain repository port. No new schema or integration is required. STORY-001/002
acceptance remains conditional on complete evidence, exact review, CI and merge.

## First foundation story acceptance, 2026-09-06

Accept STORY-001 / AC-FND-001 and STORY-002 / AC-DATA-001 under delegated
implementation controller authority. Non-author review approved exact `56e4fbd`;
all three remote jobs passed and PR #18 merged as `5829e23`. Saved CI artifacts
match the reviewed source tree and confirm 44 native tests, eight production
groups, migration/recovery and the remaining required checks. See
FOUNDATION_CONTRACT_VALIDATION.md for full immutable references. R0 is 2/5 (40%);
R1 is 0/33 (0%). STORY-003/004/005, Issue #5, customer deployment and commercial
release/distribution remain open; no release gate or customer prerequisite is waived.

## Foundation operations adapter, 2026-09-06

Accept ADR-013 under delegated routine implementation authority. A separate
operations image reuses approved dependencies and PostgreSQL 17 tools, shares the
pinned Prisma migration ledger/lock, provisions restricted roles, and authenticates
encrypted backups before a fresh quarantined restore. Customer reference Compose
supports bundled or external PostgreSQL. No dependency version, business schema,
connector scope or customer activation is introduced. Cross-cluster bootstrap,
restore promotion/action reconciliation and full distribution gates remain open.
Independent review and immutable packaged acceptance are required before merge.

## Foundation security criteria and story gate, 2026-09-07

Under delegated authority, conditionally accept AC-ADM-001, AC-AUTH-001/002 and
AC-SEC-001/003 after the portfolio authorization candidate passes exact non-author
review, required CI, downloaded evidence verification and merge. Record actual
commit/check identities on the PR and Issue #5 before updating criterion checkboxes.
See FOUNDATION_SECURITY_ACCEPTANCE.md for the requirement/evidence mapping.
STORY-005 remains in progress: the Definition of Done high/critical security review
requires assessment of unresolved image matches, which are neither proven
exploitable findings nor evidence of their absence. No DoD waiver or customer
credential prerequisite is introduced. R0 stays 3/5 (60%); R1 stays 0/33.

The same effective gate applies to AC-MNT-002: register the already executed
CI-MNT-002 workflow and documentation regression evidence without accepting the
broader STORY-004 distribution criterion. After verified merge, six additional
Issue #5 criterion checkboxes may be checked; story counts remain unchanged.

## Web runtime build, 2026-09-07

Under delegated controller authority, retain Caddy 2.11.4 and its upstream
module selection while rebuilding with the pinned Go 1.26.8 toolchain. Preserve
the supported HTTPS interface, original notices and complete scanner evidence.
Require a fresh layer graph and reject inconsistent binary/compiler copies in
both image scopes. This adoption becomes effective after exact independent
candidate review, required checks and verified merge. ADR-014 and EXEC-003 record
the constraints; detailed security assessment remains private. No story,
distribution, signing or customer deployment gate is waived.

## Web transfer-tool exclusion, 2026-09-08

Under delegated implementation authority, remove the unused curl closure from
the existing web image using its offline package resolver. Preserve Caddy,
BusyBox health checks, shared native dependencies and original attribution.
ADR-014 and EXEC-003 require an exact package-set comparison, absence of removed
payloads from both image scopes and full candidate acceptance before merge.
This reduces the shipped dependency inventory without assigning exploitability
verdicts or waiving distribution, legal, signing or story completion gates.

## Compiled Go notice evidence, 2026-09-08

Under delegated routine implementation authority, preserve original attribution
for the existing Caddy module graph with a standard-library-only build helper.
Pin all compiled module h1 values and discovered original notice paths/hashes;
verify source archive contents offline and reconcile actual shipped bytes in both
image scopes. ADR-014 records the schema-3 evidence contract and source-superset
limits. No module, license category or runtime policy is newly adopted. Unclear
or custom source-subtree terms remain review-required, and STORY-004/005, legal,
security and signing gates stay open. Exact non-author review, required checks
and immutable artifact verification are required before merge.

## Npm original notice attribution, 2026-09-08

Under delegated routine implementation authority, capture the three existing
README notices and explicitly associate five source-pinned RxJS entrypoints with
their physical parent LICENSE. Preserve original bytes, native scanner records
and separate target/image/manifest/file/layer occurrences. ADR-014's schema-4
amendment requires source-file/lock-integrity pins, both-scope reconciliation and
replay from retained original evidence, including missing/altered-file denials.
No dependency, image package contents or license category is newly adopted.
Full candidate validation and a non-author immutable-SHA review gate merge;
commercial licensing, vulnerability dispositions and trusted signing stay open.

## Node binary metadata and source coverage, 2026-09-08

Under delegated routine implementation authority, bind the unchanged Node binary
and original notice to a reviewed source/metadata policy and each accepted image.
Capture direct metadata with bounded isolated execution and replay the full
contract from retained schema-5 evidence in both scopes. Preserve 29 metadata
keys, 44 original source sections, valid cross-layer operations packaging, and
explicit ABI/data/disabled/source-only distinctions. Missing component-source
attribution remains unresolved; no license choice, dependency upgrade, runtime
permission or customer-release approval is introduced. ADR-014 and EXEC-003 record
the contract and limits. Non-author immutable candidate review, full required CI
and downloaded evidence verification remain merge gates.

## Node supplemental original source notices, 2026-09-08

Under delegated routine implementation authority, package nbytes's original
LICENSE and all reviewed SQLite attribution comment occurrences for the existing
Node binary. Authenticate complete immutable parent sources before offline
extraction and retain original bytes, source spans and separate occurrences.
Ship only the notices/index; keep source and helper build-only. ADR-014 and
EXEC-003 require fixed component/source coverage, bounded reads, image/layer
binding and shared schema-6 collection/retained replay. ncrypto, literal root
notice gaps and linked-source/legal applicability remain explicit review work.
No dependency version or licence choice is made. Required validation and a
separate immutable candidate review gate merge; distribution approval stays open.

## Observed Node resource inventory, 2026-09-08

Under delegated routine implementation authority, retain bounded observations of
the exact Node binary's native resource table. Independent design review narrowed
the scope to measured resource pins and residual sections derived from existing
validated notices, without duplicate historical assertions. The initial experiment
found an undefined `configs` property alongside 371 strings; preserve its exact
descriptor rather than silently omitting it. An independent traversal reproduced
the inventory. Add lossless UTF-8 encoding checks and trusted checkout policy
anchoring before accepting retained observations. ADR-014 and EXEC-003 require
all 80 files, both scopes, unchanged runtime files and full candidate validation.
Candidate resource names do not authorize source-membership or legal conclusions.
No dependency, notice packaging or licence choice is introduced; all release
review gates remain open.

## Selected Node source/resource correspondence, 2026-09-08

Under delegated routine implementation authority, retain seven independently
authenticated JavaScript originals that match existing observed resources by
size/SHA-256. Bind a deterministic original-byte bundle to reviewed source pins
and both existing Node policies. Fixed-pair completeness, exact source bytes,
bounded separate preparation and offline physical/resource replay are required
by ADR-014 and EXEC-003. The schema-8 manifest has 82 files. A separate fetch
receipt repeating the bundle's own assertions adds no independent authority.

Preserve all residual section identities and distinguish verified selected-file
correspondence from unresolved execution, full membership and licence applicability.
ncrypto and all release blockers remain open. No runtime source packaging,
dependency version, application, database, permission or connector scope changes.
After this bounded correspondence bridge, prioritize actual vulnerability
dispositions and release review. Required validation and separate non-author
immutable candidate review still gate merge.
