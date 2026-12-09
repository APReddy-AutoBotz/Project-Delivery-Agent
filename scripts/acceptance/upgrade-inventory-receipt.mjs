// NFR-REL-001/002: independent host inventory; never derive expected names from
// the producer receipt or its mutable exported table lists.
import assert from "node:assert/strict";
const releases = [
  [
    "Customer",
    "Portfolio",
    "Project",
    "AccessGrant",
    "AuditEvent",
    "ConnectorCredential",
    "ServiceHeartbeat",
  ],
  [
    "ProjectFact",
    "FactSource",
    "FactSourceAccess",
    "FactSourceReader",
    "FactEvidence",
    "ProjectFactVersion",
    "FactAppendReceipt",
  ],
  [
    "AuthorityPolicy",
    "AuthorityPolicyRevision",
    "AuthorityPolicyReceipt",
    "FactAuthorityConflict",
    "FactAssessment",
    "FactAssessmentVersion",
    "FactAssessmentConflict",
  ],
  [
    "Programme",
    "CanonicalProject",
    "ProjectResponsibility",
    "Sprint",
    "Milestone",
    "WorkItem",
    "RequiredWorkItem",
    "RaidItem",
    "CanonicalSourceMapping",
    "CanonicalCreationReceipt",
  ],
  [
    "CanonicalStateBinding",
    "CanonicalStateBindingReceipt",
    "MilestoneConsistencyAssessment",
    "MilestoneConsistencyTarget",
    "MilestoneConsistencyContributorVersion",
  ],
  [
    "MilestoneReconciliationRequest",
    "MilestoneReconciliationCheck",
    "MilestoneReconciliationAssignment",
  ],
  [
    "ScalarReconciliationRequest",
    "ScalarReconciliationCheck",
    "ScalarReconciliationAssignment",
  ],
  [
    "IngestionSource",
    "IngestionConfigurationRevision",
    "IngestionConfigurationProject",
    "IngestionConfigurationReader",
    "IngestionRetentionPolicy",
    "IngestionExternalRecord",
    "IngestionFactStream",
    "IngestionSourceRevision",
    "IngestionProposalProjection",
    "IngestionProposalContent",
    "IngestionOperationReceipt",
    "IngestionReceiptProjectScope",
    "IngestionCursorTransition",
    "IngestionRowOutcome",
    "IngestionReviewedImport",
    "IngestionReviewedImportRow",
    "ConnectorSyncGrant",
    "ConnectorSyncJob",
    "ConnectorWebhookReceipt",
    "ConnectorTaskReceipt",
    "IngestionSyncReceiptProjectScope",
    "HealthAssessmentRetentionPolicy",
    "HealthAssessment",
    "HealthAssessmentCommandReceipt",
    "RaidReopenReceipt",
    "BlockerAgeThresholdPolicy",
  ],
  [
    "ProjectUpdatePolicy",
    "ProjectUpdatePolicyRevision",
    "ProjectUpdateAssessment",
    "ProjectUpdateObligation",
    "ProjectUpdatePreview",
  ],
  ["ScheduleHealthPolicyRevision"],
  ["ProjectUpdateEngagement", "ProjectUpdateStage", "ProjectUpdateOutbox", "ProjectUpdateDispatchAttempt"],
  ["ProjectUpdateIssuanceGate", "ProjectUpdateCapturedRequest", "ProjectUpdateInvitation",
    "ProjectUpdateResponse", "ProjectUpdateRequestContent", "ProjectUpdateResponseContent"],
  ["IngestionProjectReassessment"],
  ["IngestionCsvHead", "IngestionCsvContext"],
  ["IngestionXlsxHead"],
  ["IngestionXlsxContext"],
  ["ConnectorPageDispatch", "SourceObservationWitness", "SourceAdmissionBindingRevision", "SourceAdmissionCommand"],
  ["ProjectReportContent"],
];
export function assertBusinessTableInventory(names) {
  assert.deepEqual([...names].sort(), releases.flat().sort());
  return true;
}
export function assertUpgradeInventory(receipt, prefix) {
  assert([1, 2, 3, 4, 5, 6, 7, 8].includes(prefix));
  assert.equal(receipt.priorMigrationCount, prefix);
  const oldTables = releases.slice(0, prefix).flat().sort();
  const addedTables = releases.slice(prefix).flat().sort();
  assert.equal(receipt.businessTableCount, 94);
  assert.deepEqual(receipt.scheduleHealthPolicyTables, [
    "ScheduleHealthPolicyRevision",
  ]);
  assert(receipt.scheduleHealthPolicyBackfill.project_count > 0);
  assert.equal(
    receipt.scheduleHealthPolicyBackfill.policy_count,
    receipt.scheduleHealthPolicyBackfill.project_count,
  );
  assert.equal(receipt.scheduleHealthPolicyBackfill.invalid_defaults, 0);
  assert.deepEqual([...receipt.retainedPriorBusinessTables].sort(), oldTables);
  assert.deepEqual(
    Object.keys(receipt.retainedPriorRowCounts).sort(),
    oldTables,
  );
  assert(
    Object.values(receipt.retainedPriorRowCounts).every(
      (count) => Number.isInteger(count) && count > 0,
    ),
  );
  assert.deepEqual(
    [...receipt.emptyAddedTablesAfterUpgrade].sort(),
    addedTables.filter((table) =>
      ![
        "ScheduleHealthPolicyRevision",
        "ProjectUpdatePolicy",
        "ProjectUpdatePolicyRevision",
        "ProjectUpdateIssuanceGate",
      ].includes(table),
    ),
  );
  return true;
}
