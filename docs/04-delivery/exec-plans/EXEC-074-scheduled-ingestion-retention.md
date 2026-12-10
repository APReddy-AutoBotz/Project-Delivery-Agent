# Scheduled ingestion content retention

Issue [#14](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/issues/14), STORY-034, FR-AUD-007, FR-ADM-008 and NFR-PRV-004. This covers ingestion proposal content under AC-PRV-002.

The ingestion retention policy already controls when proposal content stops being available. The hourly Graphile job will also redact the expired content for the installation's configured customer. Use the same policy and one-way tombstone as the administrator and restore paths. Leave the existing receipts, projections, revision identity and proposal hashes available to the existing authorized read paths.

The worker receives execute access to one PostgreSQL routine. It locks the current policy, selects up to 1,000 expired rows using row locks and skips rows in use. It writes one audit event for the batch with the worker identity, job ID and row count. The existing redaction guard validates expiry and the deferred trigger validates that the audit and tombstones agree. A repeated job touches only still-present eligible content.

Extend the native ingestion scenario to cover live and expired content, worker and API privileges, scope, retries and audit correlation. Validate the additive migration on the existing clean and upgrade paths. Recovery stops the worker or reverts the schedule while retaining the applied migration and audit history. A configured redaction is permanent. Restore retains the existing quarantine and expiry handling.

## Scheduled health retention

For the health portion of the same issue and AC-PRV-002, the hourly worker passes the installation's customer ID and its Graphile job ID to one worker-only database routine. The routine uses the earlier of the stored and current policy deadlines for assessment content, assessment audit and command receipts. Threshold and health policy audit changes retain their captured expiry windows. Each changed batch commits an audit event with the worker identity, job ID and counts only. Assessment redaction events retain their existing assessment and project references and share the job correlation.

Deploy migration `202612070001_scoped_health_retention` with its matching worker. The migration replaces both older cleanup routines. Stop the previous worker before the migration and start the matching worker after it succeeds. Restore reapplies the worker-only grant. To recover after a failed release, keep its worker stopped and use the isolated backup and restore procedure to validate the schema and matching worker before reopening the installation. Preserve the applied migration and audit history for a forward fix when the upgraded database is retained. [Foundation operations](../../06-commercial-deployment/FOUNDATION_OPERATIONS.md)

## Operator review

FR-AUD-003, FR-AUD-007 and NFR-PRV-004 require attributable, reviewable cleanup evidence. An authenticated `system_admin` can call `GET /api/platform/retention-runs` to see up to 30 changed batches from the last 30 days for their deployment. The response includes the worker identity, job and correlation IDs, time, and the allowed counters for health, ingestion proposal and update request or response content. Each summary covers work that committed. A sweep that finds no expired data produces no entry.

The API uses the existing audit table. Its query returns only the three scheduled worker event types and projects only the permitted metadata. Reverting the API addition removes the read path while stored audit evidence remains available.

System administrators can load and refresh the same summaries under **Platform
& access** in **Scheduled cleanup history**. The view shows the counters for
each cleanup class, the run time, and the worker and correlation identifiers.
Loading or refreshing clears the previous display. Unavailable history has
its own status, separate from a successful read with no changes in the window.
A browser check covers the three kinds of records and their visibility across
a role change. Revert the web changes to remove the panel.

## Health policy actor attribution

FR-AUD-003 and AC-AUD-001 require the ledger to distinguish administrators
from workers. Health assessment retention and blocker-age threshold changes
record the human administrator alongside the verified subject and request ID.
The scheduled cleanup records its separate worker identity and job ID.

The existing restricted database-role rehearsal matches both settings changes
to their request IDs. The threshold test checks both policy revisions, including
the captured retention windows. The change appends metadata to new audit rows.
An application rollback leaves previously recorded audit events readable.

## Ingestion proposal policy configuration

For FR-ADM-008 and NFR-PRV-004, a system administrator can load the current
proposal retention window under **Platform & access** and save a new value in
whole hours. The read and write recheck the current installation grant using
the existing retention repository. A save requires the revision the
administrator loaded, with revision zero for the initial policy. Changes use
the same transaction and immutable audit record as the existing policy writer.

When another administrator changes the policy, reload it before saving.
Shortening the window can make existing proposal content eligible for
permanent cleanup. The web and API changes can be reverted together.
Previously saved settings continue to drive the established cleanup worker.

## Configuration audit actors

For Issue #14, FR-AUD-001, FR-AUD-003 and AC-AUD-001, ingestion retention,
source mapping, connector sync scope and managed reply-provider selections
record the authenticated administrator as a human actor. Each event retains
its existing correlation ID and bounded configuration details.

XLSX source provisioning records the grant-checked PMO subject declared in
the operator manifest. Its audit labels that identity source explicitly,
and the database accepts that label only from the maintenance session.

Apply the additive guard migration before starting the matching API.
Existing ingestion audit detail remains valid, and the API reads earlier
provider selections without an actor kind. Preserve the audit ledger during
recovery. If the provider selection changed on the new build, keep the
updated reader in a forward fix or use the existing quarantined restore
procedure with a matching application and database backup.

## Preserve ingestion proposal deadlines

For Issue #14, FR-ADM-008, FR-AUD-007 and NFR-PRV-004, each source revision
keeps the retention window that determines proposal availability from its
recorded receipt time. The same deadline governs every mapping projection of
that revision. A shorter policy reduces the windows on existing revisions in
the policy transaction. A longer policy applies when new revisions are
received. The worker can redact expired content after the read deadline.

Use the existing source revision guard and the health retention approach.
Set the window under the current policy lock at insertion and permit only the
migration owner to reduce it. Keep the policy, source and content lock order
for ingestion, review and cleanup. Backfill the current bounds and recover
earlier bounds from retained, validated ingestion policy audit records.

Use the source revision deadline throughout Jira and spreadsheet proposal
reads, CSV and XLSX review, receipt display, the Atlas schedule citation and
source admission. The scheduled worker, administrator and quarantined restore
use the same deadline and write the existing one-way redaction with its
existing audit record. Receipt and projection identifiers remain available
through their authorized metadata paths.

Extend the existing synthetic ingestion and spreadsheet rehearsals to verify
shortening with cleanup delayed, a longer window for a new revision, and
withholding on the original revision across receipt, citation and review
paths. Check restricted database roles, forward migration and quarantine
restore with the same receipt metadata and redaction audit. Roll back through
a forward fix that retains deadline-aware readers and cleanup, or use the
quarantined recovery procedure for a failed upgrade.

## Preserve shortened health assessment deadlines

For Issue #14, FR-ADM-008, FR-AUD-007 and NFR-PRV-004, a health policy
change shortens the saved assessment content, audit and command receipt
deadlines in the same transaction as the existing policy audit. Increasing a
window applies to later records. Current reads and the scheduled cleanup job
use the saved deadlines, so content stays unavailable even if cleanup is
delayed. Migration reuses the current policy and retained policy audit
metadata to recover earlier deadlines where the record predates the policy
change.

The owner-only trigger changes deadlines. The API and worker roles retain
their existing table grants and restore reapplies the trigger's function
privileges. Extend the restricted PostgreSQL-role rehearsal to shorten and
then increase a window before cleanup. Verify the saved deadlines, the
continued withholding and the longer window for a new assessment.

An application rollback can retain the migration and the shortened
deadlines. Recover a failed database upgrade through the existing quarantined
restore procedure.

## PMO health retention settings

For FR-ADM-008 and NFR-PRV-004, PMO administrators can set the installation's
assessment content, audit history and retry receipt windows under **Platform
& access**. The form uses the existing policy endpoint and sends the loaded
revision so a concurrent change cannot replace another administrator's save.
Audit history must last at least as long as assessment content. Retry
receipts must last at least as long as the audit history.

The existing API-only policy commands continue to accept the three windows.
The browser requires a fresh load after a conflict or an uncertain save.
Revert the web and application changes together to roll back the form.

## Capture history in an open tab

For Issue #14, FR-ADM-008 and NFR-PRV-004, capture history includes the
stored content deadline when the viewer can read the captured request. The
open history tab removes response links and pending review at invitation
expiry. It removes the request, replies and review at content expiry, even
when the page has not refetched. Replies inherit the request's retention
duration and can only be recorded after the request was captured, so the
request deadline is the earliest content deadline for this view.

The API still checks current authorization, source access and retention.
A reply interpretation that finishes after the review deadline is discarded
by the browser. Extend the existing PMO review browser case to verify both
deadlines while the tab stays open. Reverting the paired web and API change
restores the prior view behavior. The stored retention policy, cleanup job
and audit records require no migration.

## Project report content retention

For Issue #14, FR-ADM-008, FR-AUD-007, FR-RPT-009 and NFR-PRV-004, store
new customer project report bodies separately from the audit event that
identifies the snapshot. Manual saves and scheduled freezes keep the same
snapshot, author, approval and delivery identities. The audit records the
body digest. Reads check the digest, the stored deadline and existing
project and source access. A report that compares against a retained
snapshot inherits its earlier deadline, when applicable.

The hourly worker deletes at most 500 expired bodies for its installed
customer, recording one count for a changed batch. The API can read and
insert bodies and has no grant to update or delete them. Approval and
delivery receipts remain readable through the existing audit paths.
Restored bodies past their saved deadline are withheld before the worker
resumes. The customer's backup policy governs existing backup files and
downloaded reports.

Set `PDAA_REPORT_RETENTION_HOURS` in the customer Compose environment
to a whole number from 1 to 87600 for newly saved project reports. An
unset value leaves new reports without a report-specific deadline, except
where their comparison evidence expires. Policy changes apply to future
saves, preserving deadlines already recorded. The migration leaves legacy
snapshot bodies inside earlier immutable audit records. Keep those records
under the existing audit policy.

Apply the additive migration before starting the matching API and worker.
Verify manual and scheduled snapshot reads, expiry before cleanup, preserved
approval and delivery history, and the worker's role and audited batch.
Keep the new reader in a forward fix if the database has saved separated
report bodies. For an unsuccessful upgrade, use the matching application
and database backup through the existing quarantined recovery procedure.

## Original human evidence statements

Issue #14, STORY-034, FR-ADM-008, FR-AUD-007, FR-EVD-001/002/003/004/009,
NFR-PRV-004 and AC-PRV-002. Apply a separate configurable retention window
to verbatim human evidence. Keep the normalized fact, source and evidence
identities, author, provenance and immutable mutation receipt. Those records
continue to follow their own lifecycle.

Use one insert trigger for ordinary fact appends, accepted update replies,
milestone bindings and atomic RAID reopen. The API supplies a bounded startup
setting. Each new human evidence row captures its deadline from the database
observation time. Connector evidence and earlier rows remain under their
existing policies. The API checks the recorded deadline against PostgreSQL's
clock before disclosing the human history body. An open history view uses the
deadline to hide the displayed body. Every disclosure still requires current
project and source access.

The hourly retention sweep can clear only expired original text for the
installation's customer, recording the worker, job and count. Defend the
one-way change in the database. Normal API roles have no update or delete
access to evidence. Use the history integration and browser cases to verify
cutoff, cleanup and replay. Run the existing milestone binding and RAID suites
against the shared insert path. Read restored evidence with its saved
deadline. A forward fix must retain the
expiry-aware reader after configured rows have been written. Customer backup
policy governs existing backups and exported copies.

## AI activity audit

For Issue #14, FR-ADM-008, FR-AUD-007, NFR-PRV-004 and AC-PRV-002, an
operator can set `PDAA_AI_AUDIT_RETENTION_HOURS` to a whole number from 1
to 87600 in the customer Compose environment. It applies to new audit
records for reply interpretation, leadership drafting and provider checks.
An unset window leaves new audit records on the existing policy. Changes
apply to future records. The database records each deadline in the immutable
audit detail and protects it from normal mutation. Provider checks record PostgreSQL
time in UTC before the deadline is calculated.

Scoped workflow audit searches hide expired AI records before cleanup. An
hourly worker removes up to 500 expired AI audit records for its installation
and reports the count under **Scheduled cleanup history**. An entry can
show **AI activity audit · AI audit records purged 2**. Approval decisions,
configuration changes and other durable business records keep their own
retention rules. Backups and exported copies follow the customer's policy.

Apply the additive migration before starting the matching API and worker.
Use the existing role bootstrap, native engagement and retention history
checks to verify time fences, scope, audit immutability and cleanup counts.
The bundled customer rehearsal configures a 24-hour window for the existing
provider checks. Its exact backup and restore comparison covers their saved
deadlines and the sign-in audit record without a deadline.
For a forward fix, preserve the recorded deadlines and expiry-aware reads.
Recover an unsuccessful upgrade through the existing quarantined restore.

## Identity audit retention

For Issue #14, FR-ADM-008, FR-AUD-007, NFR-PRV-004 and AC-PRV-002, operators
can set `PDAA_IDENTITY_AUDIT_RETENTION_HOURS` to whole hours from 1 to 87600.
The database records the deadline for new verified sign-ins, application
sign-out requests, and grant or revocation audit entries. An unset value
keeps the existing audit retention behavior. The identity audit writers record
PostgreSQL time in UTC. Settings apply to future entries according to the
customer's policy.

The current-access tables continue to authorize actions. Audit search and
the recent access history withhold expired entries using PostgreSQL time.
The existing hourly worker processes up to 500 expired identity audit records
for its installation and records the job ID and count. The database audit
guard retains the ordinary update and delete restrictions. Approval,
connector and other audit families keep their existing retention rules.

The existing database integration suite verifies the deadline, withholding,
worker boundary, cleanup receipt, unchanged grants and isolation. The upgrade
and backup rehearsal verifies the restored database retains the worker's
function privileges. Apply the migration before starting the matching API,
web and worker. Preserve the expiry-aware readers in a forward fix after
recording deadlines. Use quarantined restore for a failed upgrade.

## Configure retention and check cleanup

Open **Platform & access** and choose **Load retention policy** in the panel
for your role. Enter whole hours and choose **Save retention policy**.

| Role | Panel | Settings |
| --- | --- | --- |
| PMO administrator | **Health assessment retention** | Set windows for assessment content, audit history and retry receipts, in that order. Each window must be at least as long as the preceding one. |
| System administrator | **Ingestion proposal retention** | Set the window for retained proposal content. |

If the policy changed while the form was open, use **Reload retention policy**
before editing again. Use the same reload to check the current settings if the
save outcome could not be confirmed.

Shortening a window can make existing content immediately unavailable and
eligible for permanent cleanup. A longer health window applies to new
assessments. The scheduled worker processes expired records in batches.

A system administrator can choose **Load cleanup history** under **Scheduled
cleanup history** to see up to 30 changed batches from the last 30 days. Use
the worker job and correlation IDs to trace the recorded counts for health
assessments, source ingestion and project update requests and replies.
