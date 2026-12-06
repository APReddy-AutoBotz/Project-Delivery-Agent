# EXEC-051 Atlas comment attempt recovery

- Status: In progress
- Target: Release 1 controlled action
- Requirements: FR-WRB-004, FR-WRB-007, FR-WRB-008, FR-APP-007, FR-APP-008
- Evidence: AC-WRB-002, INT-WRB-002, FAIL-015
- GitHub issue [#10](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/issues/10)

The Atlas flow already binds a PM's approval to the proposed comment and
fixture revision. Persist one attempt before dispatching the approved comment
to the same fixture. The fixture stores the action marker and payload digest
before the application records the receipt. A repeated command checks for that
exact effect. Without a matching effect, the original attempt stays open for
verification, and the command cannot post again.

Reuse the Atlas project lock and PM assignment to recheck the approval, reply
and fixture revision before submission. Keep the separate application
receipt and synthetic fixture effect in the existing audit ledger. They
contain event references and digests. The existing proposal retains the
approved text. No schema migration or network service is required.

Check the existing Atlas browser workflow and add a focused recovery check
at the boundary between the synthetic fixture effect and its receipt.
Preserve existing receipt decoding and reapproval on a changed fixture.
The proof applies to the synthetic fixture. Real Jira connector permissions,
lookup completeness and live approval decisions remain release gates.

If recovery cannot establish the marker and digest, leave the attempt
unresolved for manual verification. On rollback, the existing receipt
projection can still read finalized comments. Verify any unresolved synthetic
attempt before re-enabling its workflow.

## Connector comment write contract

Issue #7, STORY-006, FR-CON-011 and TR-TEST-003. Define a first-party port
for proposal comparison, approved attempt execution and receipt reconciliation.
The proposal identifies the customer, internal project, source and origin, external
project and issue, source revision, content hash, and proposed comment. Execution
uses the saved approval, expiry, marker, digest and durable attempt. Reconciliation
returns the exact recorded effect or a finite unresolved reason.

Atlas implements the port through its existing scoped fixture and audit events.
The target derives from the configured synthetic project and issue identifiers
for the authorized Atlas project. The repository still checks the current
approver, source comparison, shadow mode, expiry and issuance generation. It
claims the attempt before dispatch and reconciles by reading the fixture. The
existing native engagement case checks that an effect from another project
cannot resolve the attempt and that exact effect recovery produces one receipt.
Live Jira remains subject to OD-013 and OD-014. Revert the application change to
restore the earlier internal interface. Existing audit rows and receipt shapes
remain compatible.

## Record a source conflict after an attempt starts

For AC-APP-008, FR-WRB-007 and FR-AUD-002, if the final source comparison
finds a changed fixture after the durable attempt starts, record the blocked
attempt alongside the replacement proposal. The audit event links the
approval, decision, attempt, correlation and approved revision. It records the
source conflict rather than an uncertain dispatch. The scoped comment audit
shows the reason without disclosing the source or proposal text.

Exercise the change between the claim and final preflight in the existing
native engagement suite. Verify that the old approval cannot dispatch and
that the replacement needs an independent decision. The change uses existing
audit storage and permissions. No live Jira scope or data migration is needed.
Reverting the API and web together restores the earlier audit view. The
saved events and superseded approvals remain available in the audit ledger.

## Audit approval and access denials after a claim

For AC-APP-008, FR-AUD-002, FR-WRB-007 and FR-APP-006, record a terminal
pre-dispatch stop when a claimed Atlas comment loses its approval or access.
Use the approval, decision, source revision and attempt IDs saved by the
claim. The event records the outcome and request correlation without reply
or comment text. It covers expiry at the fixture's last database-time check.

PMO can find the reason through the existing scoped audit. A restored grant
does not make the old attempt eligible for dispatch or receipt recovery.
The PM can review a fresh proposal from a current reply. Keep the existing
source-change and shadow behavior and reconcile genuinely uncertain outcomes
through the existing marker lookup.

Extend the existing native engagement cases to check expiry and revoked PM
access, no fixture effect, and terminal behavior after access is restored.
No schema, runtime dependency or live connector scope change. Revert the
web and API changes together to restore the earlier view.
