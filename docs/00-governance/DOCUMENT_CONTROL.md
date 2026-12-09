# Document Control

## STORY-016 through STORY-019 update engagement software acceptance, 2026-12-09

Under the Product Owner's existing controller delegation, accept the update
obligation, contextual request, secure response and escalation software for
Issue #9. The [criterion evidence](../04-delivery/exec-plans/EXEC-075-update-notification-channels.md#engagement-acceptance-evidence)
covers the original request and escalation history, signed notification
delivery and recovery, and fact-specific reminder suppression. This decision
takes effect after the implementation merge passes its main checks and the
acceptance record passes independent review, required checks and verified
merge. Live SMTP activation and the other customer release gates require
their own evidence.

## STORY-006 connector contract software acceptance, 2026-12-07

Under the Product Owner's existing controller delegation, accept STORY-006
for FR-CON-011, TR-TEST-003 and AC-MNT-003 once this change passes independent
review, required validation and verified merge. The read and health contracts
have [synthetic Jira evidence](../04-delivery/exec-plans/EXEC-009-read-only-ingestion.md#issue-7-synthetic-criterion-acceptance-2026-09-28).
The [Atlas write contract](../04-delivery/exec-plans/EXEC-051-atlas-comment-attempt-recovery.md#connector-comment-write-contract)
covers comparison, approved attempt execution and receipt reconciliation.
Live onboarding and external comment execution keep their existing gates.

## STORY-035 outbound shadow software acceptance, 2026-12-06

Under the Product Owner's existing controller delegation, accept STORY-035
for AC-APP-006 after independent review, required checks and verified merge
of this record. The [executed evidence](../04-delivery/exec-plans/EXEC-073-outbound-shadow-controls.md#software-acceptance)
covers installation and project controls, both supported outbound operations,
and read-only Jira connection and discovery. Customer SMTP and Jira activation
retain their release gates.

## STORY-031 report-run fact set software acceptance, 2026-11-27

Under the Product Owner's existing delegation, the controller accepts
STORY-031 once the acceptance record passes independent review, required
hosted checks and verified merge. The executed evidence covers AC-RPT-001
and AC-RPT-004. [Acceptance evidence](../05-quality/ATLAS_RELEASE_EVIDENCE.md#versioned-report-software-acceptance)

## EXEC-048 delivery concern design, 2026-11-23

The delegated controller approved the independently reviewed
[EXEC-048 design](../04-delivery/exec-plans/EXEC-048-delivery-concern.md).
Implementation and acceptance for STORY-015 and GOLDEN-002 remain subject to
the existing exact-candidate review, hosted validation and verified merge gates.

## STORY-014 blocker and overdue signal software acceptance, 2026-11-22

Under the Product Owner's existing controller delegation, approve
STORY-014 after the independent evidence audit. AC-HLT-003, AC-HLT-005,
AC-HLT-006 and AC-HLT-007 have executed evidence on the verified
implementation revisions and current main. This decision takes effect
after the acceptance record passes independent exact-source review,
required checks and verified merge.
[Evidence and scope](../05-quality/DELIVERY_SIGNAL_ACCEPTANCE.md)

## STORY-012 source-authority software acceptance, 2026-11-22

Under the Product Owner's existing controller delegation, approve the
STORY-012 software scope and the shared criterion decisions for AC-EVD-004,
AC-HLT-005 and AC-QA-005. The implementation evidence is the reviewed
PR #184 head and actual merge `8247eb17701432b7596e926f278e76bf9f13ede6`.
The audit preserves the separate INT-EVD-004, INT-HLT-005 and FAIL-009
owners. This decision takes effect after independent exact-source review,
required checks and verified merge of this acceptance record.
[Evidence and scope](../05-quality/EXEC_047_SOURCE_AUTHORITY_ACCEPTANCE.md)

## STORY-009 reviewed CSV import software acceptance, 2026-11-18

Under the Product Owner's existing controller delegation, approve the
STORY-009 software scope for FR-CON-006/007 and AC-CON-005. The independent
whole-story audit matched the configured CSV journey, exact selection and
FAIL-006 evidence to verified PR #168 merge
`ab2745c4ed7b47e2a91667f1c085421952b4ee3f` and the original customer-profile
artifacts. This decision takes effect after the acceptance increment passes
independent exact-source review, required checks and verified merge.
[Complete evidence and limits](../05-quality/CSV_REVIEWED_IMPORT_ACCEPTANCE.md)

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



## EXEC-015 engagement design approval, 2026-09-30

Under the Product Owner's existing controller delegation, approve [EXEC-015](../04-delivery/exec-plans/EXEC-015-update-engagement-workflow.md) following independent exact-candidate review, required hosted checks and verified PR #104 merge. Its design resolves recipient-local scheduling, current-revision PM escalation, owner-plus-PM default, atomic delegate transfer, source-driven suppression, immutable obligation identity and uncertain handoff quarantine. PR #105 adds only the reviewed pure stage decision core. The plan contains immutable candidate, merge-tree and post-merge evidence.

Continue Stage 2 through separately reviewed storage and processing candidates. Stage 2a stores durable intent and automatic transition receipts, grants API/worker no new business-table privileges, backfills no active work and preserves restore quarantine. Stage 2b must add current source/recipient/calendar checks and signed shadow/capture processing before workflow acceptance. Public OAuth onboarding and live Jira activation remain disabled under OD-013, reaffirmed by the Product Owner. No source publication, messaging activation, criterion/story acceptance or customer release approval is granted by this record.


## EXEC-013 persisted schedule overdue design approval, 2026-09-29

Under the delegated routine implementation authority, approve the bounded
AC-HLT-007 design in [EXEC-013](../04-delivery/exec-plans/EXEC-013-persisted-schedule-overdue.md)
after independent non-author design review. The review found no source-authority
or OD-013 conflict and approved implementation subject to persisted coverage
compatibility, server-derived assessment time, canonical target provenance,
policy-change replay, populated-prefix migration, ACL and race evidence, and an
operational rollback stop. Preserve a separate schedule-health timezone policy,
UTC/one-local-day defaults, and sealed canonical schedule inputs only. Spreadsheet
imports remain reviewed proposals; they do not become canonical health inputs.
Live OAuth/Jira onboarding remains disabled under OD-013.

The implementation PR may merge only after separate exact-candidate code review,
Foundation and Documentation checks, migration and recovery validation, and
browser proof pass on the exact head. This is design approval only. It does not
accept AC-HLT-007 or STORY-013..015, close Issue #8, change accepted-story totals
(R0 3/5, R1 2/33, combined 5/38), or approve release or customer activation.

## EXEC-011 blocker-age design approval, 2026-09-27

Under the delegated routine implementation authority, approve the source-authorized blocker-age assessment design in [EXEC-011](../04-delivery/exec-plans/EXEC-011-authority-backed-blocker-age.md) after independent non-author review of plan-only candidate `83df679cd847f3ded110c1bb0ccc90bb63e02431` against base `93290cfa1fa209ce8db2f1c48c0d6082bb6c8be7`. The approved design defines explicit blocker classification and inventory completeness, current-period source-authorized opened dates, fail-closed coverage, customer-scoped threshold locking and administration, finite per-event threshold-audit retention, current source-access checks, and an atomic idempotent reopen/date update. The approved Proposed design section SHA256 is `58ad9c83f9dd3b2cae3c3b74529c45aab73d02f09b3659f3fa7cc41d77e139a2`. Review found no blocking findings.

The plan-only PR may merge only after independent review of its final exact head and green Foundation and Documentation validations on that head. Start application implementation only after that PR is merged. The implementation PR may merge only after separate exact-candidate code review, hosted CI, integration, upgrade and recovery checks pass. At implementation, use project-first locking for reopen and serialize different-key reopen attempts with a row lock or compare-and-set.

This is a design approval only. It does not accept AC-HLT-003 or STORY-013..015, close Issue #8, change accepted-story totals (R0 3/5, R1 2/33, combined 5/38), or approve release or customer activation.

## EXEC-009 stage-two design approval, 2026-09-23

Under the delegated routine implementation authority, approve the bounded
durable-proposal design in EXEC-009's Stage 2 section after independent review
of design-section SHA256
`3dcc2f58a4d0762b0a351a3265b45bed08e4f7661216216b014975091a8ad563`.
The review identified and resolved mapping/source-revision separation, exact CSV
sheet identity, native sealed-receipt completeness, proposal-content retention
and redaction, generation-fenced cursor reset, and the finite `SYNC_RESET`
receipt kind. The source-reader ACL is independent of project grants; upstream
Jira permission remains a later adapter gate. No P0 or unresolved blocking P1
remains in the reviewed design.

Proceed to additive persistence and scoped services within that boundary. Keep
all nine released migrations immutable, deny ingest when proposal retention is
not configured, keep content out of audit, and do not publish these proposals as
facts or `SYSTEM_VERIFIED`. No live activation, OAuth/webhook, worker privilege,
external write, UI, or Issue #7 story/acceptance closure is approved by this
design decision. Implementation, native/upgrade/recovery tests, independent
final-code review and exact-candidate CI remain required.

## EXEC-009 Stage 2 implementation checkpoint, 2026-09-23

The additive migration and repository implementation are present. Database-
independent validation passes 1,489 unit tests across 74 files, Prisma schema
validation/generation, and strict domain/data/operations TypeScript checks. Native
PostgreSQL integration, populated-prefix-nine upgrade, encrypted recovery,
independent final-code review and exact-candidate CI remain required. This status
does not approve source publication or close an Issue #7 story.

## Scalar merge disposition and ingestion design, 2026-09-22

Under existing delegation, record verified PR54 merge `ddbafb4` and the explicit
[criterion disposition](../05-quality/SCALAR_RECONCILIATION_VALIDATION.md).
FAIL-009's generic request recovery is implemented, superseding its earlier missing
status below. Full AC-EVD-004/STORY-012/Issue6 acceptance remains withheld for the
unchanged shared GOLDEN-003 health/leadership-answer remainder. No criterion/test
ownership is narrowed; accepted counts stay R0 3/5 and R1 2/33. All nine migrations
are immutable. Five release gates and 802 unresolved High/Critical scanner occurrences
remain open; merge is not customer activation or vulnerability/legal approval.

Approve the bounded synthetic read-contract/CSV dry-run design in EXEC-009 under
Issue7's existing scope after independent resolved design review SHA256
`259259b3effe4f36852c253d30ddc371d6a93481b7bfd8c1dedaa0940722dbe8`.
Explicit row identity, optional missing values without clearing, finite budgets,
scoped cursor/link checks and lossless decimal round trips are required. No runtime
dependency, database/API/UI, external write or real-source activation is added by
this batch. Full connector/import/story acceptance and final-code tests/review remain
required. Earlier decisions below retain their historical scope.

## Scalar reconciliation design approval, 2026-09-13

Under existing delegation, the controller approves EXEC-008's concrete design at
`5e5987a343c9c7cc6fcf876fd2f9b6451473a593` after independent non-author workflow/
API/authorization/UI and persistence/DDL/COMMIT reviews found no P0/P1 blockers.
Adopt explicit manager action, policy opt-in, owned scalar proof, revisioned
contributor identity and immutable configuration/portfolio routing snapshots.
All implementation and exact-candidate validation/review gates remain required.
This is not implementation acceptance, Issue6 closure or customer release approval;
STORY-012/FAIL-009 remain planned, with R0 3/5 and R1 2/33 unchanged.

## Canonical reconciliation integration; acceptance withheld, 2026-09-13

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

## Baseline information

| Field               | Value                                                        |
| ------------------- | ------------------------------------------------------------ |
| Product             | Project Delivery Assurance Agent                             |
| Baseline version    | 0.1                                                          |
| State               | Approved candidate; effective after Issue #1 review PR merge |
| Baseline date       | 2026-09-05                                                   |
| Product owner       | AP                                                           |
| Intended repository | `APReddy-AutoBotz/Project-Delivery-Agent`                    |
| Intended branch     | `docs/baseline-v0.1`                                         |

## Purpose

The documentation baseline is the implementation contract for Codex, developers, reviewers and testers. It prevents product behaviour from being invented during implementation and maintains a visible link from business need to code and tests.

## Versioning

Use semantic document baselines:

- `0.x` for discovery and pre-release baselines
- `1.0` for the first approved commercial baseline
- Minor versions for backward-compatible requirement additions or clarifications
- Major versions for material changes to product boundaries, architecture or commercial deployment

Each document change must be committed to Git and reviewed through a pull request.

## Approval

A document may move to **Approved** only when:

1. Blocking review findings are resolved.
2. Related requirements are represented in `requirements/requirements.yaml`.
3. Conflicts with other documents are resolved.
4. Acceptance criteria exist for Release 1 requirements.
5. Security and autonomy implications are documented.
6. The Product Owner or explicitly delegated implementation controller approves the baseline under the gate below.

## Change history

| Version | Date       | Change                         | Status |
| ------: | ---------- | ------------------------------ | ------ |
|     0.1 | 2026-09-05 | Initial documentation baseline | Draft  |

## Review responsibilities

| Review area      | Required perspective                            |
| ---------------- | ----------------------------------------------- |
| Business and PMO | PMO leader or experienced delivery manager      |
| Product          | Product manager and user-experience reviewer    |
| Architecture     | Enterprise solution and data architect          |
| AI               | Agentic AI, grounding and evaluation specialist |
| Security         | Security and privacy reviewer                   |
| Delivery         | Engineering and QA reviewer                     |
| Commercial       | Licensing, deployment and support reviewer      |

A single person may cover more than one perspective during early product development, but the review outcome must still address each area.

## Delegated approval and merge gate

On 2026-09-06 the Product Owner instructed the implementation controller to apply
the five reviewed corrections and start implementation, following the supplied
autonomous controller authorization. This delegates routine baseline and ADR
approval to the root controller after specialist review and validation. It does
not delegate material commercial/legal choices, unavailable credentials, or
irreversible effects outside the repository/development environment.

Approval is conditional on the corrected candidate: no unresolved P0 or blocking
R1 P1 finding, direct R1 Must acceptance coverage, registered planned tests,
coherent story scope, accepted implementation ADRs, a separate non-author review
of the exact candidate SHA and passing checks for that SHA. An approved document
is an implementation contract, not evidence that the product is implemented.
Issue #1 stays open until its review PR is merged and every gate item is evidenced.
The controller may prepare independent local work during an access outage, but
must not represent remote approval, review, checks or merge as complete.

## 2026-09-06 approval record

The controller accepts the corrected R0/R1 implementation contract under the
Product Owner delegation. This candidate's approval becomes effective only after
its independent review, passing remote checks and review PR merge. R1 structured
requirements are approved as contracts; future-release requirements remain draft.
Commercial/legal documents remain planning positions. See ASTRA_BASELINE_REVIEW
and the linked PR for findings, exact review SHA and validation evidence.

## Verified publication and effective approval

On 2026-09-06 the Product Owner explicitly approved public publication. Baseline
[PR #2](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/pull/2) merged at `70378ed` after separate non-author approval of
`5f37c65` and passing remote documentation checks. The conditional R0/R1 baseline
approval above is therefore effective and Issue #1 is closed. Master-plan PR #3
and partial-foundation PR #4 also merged after review and checks. See
PUBLICATION_RECORD.md for full immutable SHAs and links. This does not mark any
complete R0/R1 story or customer release accepted.

## EXEC-009 Stage 3 implementation delegation, 2026-09-24

The existing Product Owner controller delegation covers this bounded,
synthetic-first Jira read-adapter implementation after the approved Issue #7
requirements, EXEC-009 and exact-SHA review/check gates. The adapter is read-only
by interface, project/key and field allowlists are explicit, and upstream Jira
visibility remains enforced by the integration identity. This entry does not
activate live credentials, approve a commercial/legal change, grant external
access, publish source facts or change story/release acceptance. No user-visible
workflow or design change is part of this increment.

## EXEC-009 Stage 4 implementation delegation, 2026-09-24

The Product Owner's existing controller delegation covers this bounded Jira
runtime increment under EXEC-009 and its approved scope. It authorizes encrypted
credential storage and refresh, signed internal task dispatch, administrator-
configured HMAC webhooks, scheduled reconciliation and proposal/cursor
persistence with exact current grants. It does not authorize Jira writes, fact
publication, a public OAuth onboarding workflow, or changes to story/release
acceptance. Publish only after exact-candidate non-author review and passing
required checks.
