# EXEC-073 Outbound shadow controls

Issue #14 and STORY-035. FR-APP-010, FR-ADM-009, FR-CON-012, BR-011,
PR-014 and AC-APP-006 apply.

Reuse the global operator setting and dispatch guard. The customer Compose
operator can set `PDAA_SHADOW_CONNECTORS` to `jira`, `smtp` or a comma-separated
list. `PDAA_SHADOW_ACTIONS` accepts `jira-comment` and `update-notification`.
Global shadow remains the default and applies to every operation. Connector
and action settings only add restrictions. The API reads these settings at
startup alongside the existing customer configuration.

Apply the same decision to the update stage processor and the Atlas simulated
comment. Suppressed update stages keep their existing audit and obligation.
The Atlas proposal and approval remain available under their existing access
checks. Apply the startup configuration and record suppression before claiming
a dispatch attempt. A blocked comment can be submitted again after the
operator changes the configuration and restarts the API. A request that
already has an attempt can only reconcile its existing marker. Jira reads
use the existing read-only path.

Verify the operator settings and independent controls in the existing
outbound unit suite. Prove that a due notification is suppressed in the
native update case, and a shadowed comment keeps the PM approval available in
the Atlas journey. The fixture then proves the normal approved comment can
still be recorded. These are synthetic proofs. Customer deployment, email
delivery and the parked Jira staging activation retain their release gates.

Roll back by removing the scoped settings and reverting the change. Existing
proposals, approvals, suppression receipts and outbox history remain saved.

## System administrator controls

In **Platform & access**, the system administrator can add or lift the
application's global, connector and action-class restrictions. The operator
settings are a floor and apply in combination with the saved settings.
Changes require the current revision and record the actor and correlation in
the append-only audit ledger. This deployment-wide control requires the
system administrator role. A scoped PMO grant does not extend to the entire
installation.

Both dispatch paths check the saved restrictions against their customer
inside the transaction. A shared lock holds that policy through the capture
or simulated comment. An administrator change takes the exclusive lock.
The dispatcher reads the current committed revision after locking. If shadow
starts after a comment claim, the dispatch check records that it withheld the
effect for that exact attempt. Once the restriction lifts, the assigned PM
can try again through the normal preflight. Uncertain outcomes still require
reconciliation. Confirmed facts, proposals and audit remain available.

Reuse the existing Atlas browser and native notification cases. Verify the
administrator command, stale revision, denial for a scoped role, audit
receipt and continued proposal after suppression. Before reverting, carry any
active application restrictions into the operator's deployment settings.
Live delivery retains its release gates.

## Restore quarantine

AC-DEP-003 and FR-APP-010 require outbound actions to stay suppressed during
recovery. The dispatcher checks the PostgreSQL restore marker when it acquires
the existing installation policy lock. A quarantined database blocks both
supported action classes even when the saved application policy permits them.
Keep the existing connection restrictions and issuance checks as separate
controls.

Extend the packaged restore drill to call the production guard on the
restored database through the fixture's maintenance connection. Check that
the default unshadowed application policy cannot enable either action while
the marker is present. This change uses existing database metadata and
requires no migration. Reverting the dispatcher change restores the earlier
policy check. The customer still reconciles external actions before promotion.

## Project-scoped PMO controls

A PMO administrator with a current project or owning portfolio grant can
manage additional restrictions on that project's page. The global option
shadows all outbound actions for the selected project. The connector and
action options use the same form and settings as the installation panel.
Installation restrictions always apply. A project change records the
project ID, actor, revision and correlation in a separate audit event.

Reads and writes check the current grant. The form clears as soon as a read
or write returns a permission denial. The write takes the same project
row lock as dispatch, so each action uses the policy committed before it
acquires that lock. The receipt history remains available under its existing
authorization. Verify that a PMO change suppresses only the authorized
project's due notification, a different project remains eligible, and
revocation denies reads and updates. Before reverting, cover active project
restrictions with equivalent installation settings.

## Software acceptance

[PR #285](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/pull/285)
added deployment settings, [PR #295](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/pull/295)
added installation administration, and [PR #296](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/pull/296)
added project administration. Foundation validation on main
`dc3f447829cbe5e94246bb3f1941601b31311ba4` executed the following evidence
for AC-APP-006 and INT-APP-006.

| Requirements | Executed evidence |
| --- | --- |
| FR-ADM-009 | Recording adapters verify global shadow blocks both operations, connector shadow blocks its operation, and action shadow leaves the other operation eligible. The Atlas browser saves installation and project controls under the correct roles. The revision check rejects a stale change. A PMO grant cannot change installation policy and revocation removes project controls. [Code checks](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/47646890237/job/146073794269) · [Database and browser](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/47646890237/job/146073794267) |
| FR-APP-010, BR-011, PR-014 | PostgreSQL retains the due obligation and writes a suppression without a delivery handoff or capture. A project restriction leaves a separate project eligible. The Atlas browser records a suppression against the approved proposal and then records the same approved comment on the fixture after the restriction lifts. The audit evidence retains actor, policy revision and correlation. [Database and browser](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/47646890237/job/146073794267) |
| FR-CON-012, BR-011 | The Jira fixture connects and discovers within its configured scope. The adapter contract verifies that the same read-only interface exposes only connection, discovery, read and link operations. [Code checks](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/47646890237/job/146073794269) |

This accepts the shipped software with synthetic fixtures after the evidence
record passes independent review and hosted checks and merges. Customer SMTP,
Jira activation and external write acceptance remain open. This record changes
no runtime behavior. Reverting it restores the prior traceability status.
