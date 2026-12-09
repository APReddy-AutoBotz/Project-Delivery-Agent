import { expect, it } from "vitest";
import { assertUpgradeInventory, assertBusinessTableInventory } from "../scripts/acceptance/upgrade-inventory-receipt.mjs";
const old = [
  "Customer",
  "Portfolio",
  "Project",
  "AccessGrant",
  "AuditEvent",
  "ConnectorCredential",
  "ServiceHeartbeat",
];
const added = [
  "ProjectFact",
  "FactSource",
  "FactSourceAccess",
  "FactSourceReader",
  "FactEvidence",
  "ProjectFactVersion",
  "FactAppendReceipt",
  "AuthorityPolicy",
  "AuthorityPolicyRevision",
  "AuthorityPolicyReceipt",
  "FactAuthorityConflict",
  "FactAssessment",
  "FactAssessmentVersion",
  "FactAssessmentConflict",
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
  "CanonicalStateBinding",
  "CanonicalStateBindingReceipt",
  "MilestoneConsistencyAssessment",
  "MilestoneConsistencyTarget",
  "MilestoneConsistencyContributorVersion",
  "MilestoneReconciliationRequest",
  "MilestoneReconciliationCheck",
  "MilestoneReconciliationAssignment",
  "ScalarReconciliationRequest",
  "ScalarReconciliationCheck",
  "ScalarReconciliationAssignment",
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
  "ProjectUpdatePolicy",
  "ProjectUpdatePolicyRevision",
  "ProjectUpdateAssessment",
  "ProjectUpdateObligation",
  "ProjectUpdatePreview",
  "ScheduleHealthPolicyRevision",
  "ProjectUpdateEngagement",
  "ProjectUpdateStage",
  "ProjectUpdateOutbox",
  "ProjectUpdateDispatchAttempt",
  "ProjectUpdateIssuanceGate", "ProjectUpdateCapturedRequest", "ProjectUpdateInvitation",
  "ProjectUpdateResponse", "ProjectUpdateRequestContent", "ProjectUpdateResponseContent",
  "IngestionProjectReassessment",
  "IngestionCsvHead", "IngestionCsvContext", "IngestionXlsxHead", "IngestionXlsxContext",
  "ConnectorPageDispatch",
  "SourceObservationWitness",
  "SourceAdmissionBindingRevision",
  "SourceAdmissionCommand",
  "ProjectReportContent",
];
const receipt = () => ({
  priorMigrationCount: 1,
  businessTableCount: 94,
  scheduleHealthPolicyTables: ["ScheduleHealthPolicyRevision"],
  scheduleHealthPolicyBackfill: {
    project_count: 1,
    policy_count: 1,
    invalid_defaults: 0,
  },
  retainedPriorBusinessTables: [...old],
  retainedPriorRowCounts: Object.fromEntries(old.map((table) => [table, 1])),
  emptyAddedTablesAfterUpgrade: added.filter(
    (table) =>
      ![
        "ScheduleHealthPolicyRevision",
        "ProjectUpdatePolicy",
        "ProjectUpdatePolicyRevision",
        "ProjectUpdateIssuanceGate",
      ].includes(table),
  ),
});
it("NFR-REL-001: validates all 94 bootstrap tables independently and rejects omissions, duplicates and substitutions", () => {
  const tables = [...old, ...added];
  expect(tables).toHaveLength(94);
  expect(assertBusinessTableInventory(tables)).toBe(true);
  expect(() => assertBusinessTableInventory(tables.slice(1))).toThrow();
  expect(() => assertBusinessTableInventory([...tables, tables[0]!])).toThrow();
  expect(() => assertBusinessTableInventory(["UnexpectedTable", ...tables.slice(1)])).toThrow();
});
it("NFR-REL-001: accepts the exact independent prior and added table inventories", () => {
  expect(assertUpgradeInventory(receipt(), 1)).toBe(true);
});
it("NFR-REL-001: keeps feature-added RAID receipts out of retained prefix-four history", () => {
  const retainedPriorTables = [
    ...old,
    "ProjectFact",
    "FactSource",
    "FactSourceAccess",
    "FactSourceReader",
    "FactEvidence",
    "ProjectFactVersion",
    "FactAppendReceipt",
    "AuthorityPolicy",
    "AuthorityPolicyRevision",
    "AuthorityPolicyReceipt",
    "FactAuthorityConflict",
    "FactAssessment",
    "FactAssessmentVersion",
    "FactAssessmentConflict",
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
  ];
  const value = receipt();
  value.priorMigrationCount = 4;
  value.retainedPriorBusinessTables = retainedPriorTables;
  value.retainedPriorRowCounts = Object.fromEntries(
    retainedPriorTables.map((table) => [table, 1]),
  );
  value.emptyAddedTablesAfterUpgrade = added.filter(
    (table) =>
      ![
        "ScheduleHealthPolicyRevision",
        "ProjectUpdatePolicy",
        "ProjectUpdatePolicyRevision",
        "ProjectUpdateIssuanceGate",
      ].includes(table) && !retainedPriorTables.includes(table),
  );
  expect(value.emptyAddedTablesAfterUpgrade).toContain("RaidReopenReceipt");
  expect(assertUpgradeInventory(value, 4)).toBe(true);
});
it("NFR-REL-001: accepts project update and seeded schedule policy release additions", () => {
  const prior = [...old, ...added.slice(0, added.indexOf("ProjectUpdatePolicy"))];
  const value = receipt();
  value.priorMigrationCount = 8;
  value.retainedPriorBusinessTables = prior;
  value.retainedPriorRowCounts = Object.fromEntries(prior.map((table) => [table, 1]));
  value.emptyAddedTablesAfterUpgrade = added.filter(
    (table) =>
      ![
        "ScheduleHealthPolicyRevision",
        "ProjectUpdatePolicy",
        "ProjectUpdatePolicyRevision",
        "ProjectUpdateIssuanceGate",
      ].includes(table) && !prior.includes(table),
  );
  expect(value.emptyAddedTablesAfterUpgrade).toEqual([
    "ProjectUpdateAssessment",
    "ProjectUpdateObligation",
    "ProjectUpdatePreview",
    "ProjectUpdateEngagement",
    "ProjectUpdateStage",
    "ProjectUpdateOutbox",
    "ProjectUpdateDispatchAttempt",
    "ProjectUpdateCapturedRequest", "ProjectUpdateInvitation", "ProjectUpdateResponse",
    "ProjectUpdateRequestContent", "ProjectUpdateResponseContent",
    "IngestionProjectReassessment",
    "IngestionCsvHead", "IngestionCsvContext", "IngestionXlsxHead", "IngestionXlsxContext",
    "ConnectorPageDispatch",
    "SourceObservationWitness",
    "SourceAdmissionBindingRevision",
    "SourceAdmissionCommand",
    "ProjectReportContent",
  ]);
  expect(assertUpgradeInventory(value, 8)).toBe(true);
});

it("NFR-REL-001: rejects a self-consistent renamed original table", () => {
  const value = receipt();
  value.retainedPriorBusinessTables[0] = "FakeCustomer";
  delete value.retainedPriorRowCounts.Customer;
  value.retainedPriorRowCounts.FakeCustomer = 1;
  expect(() => assertUpgradeInventory(value, 1)).toThrow();
});
it("NFR-REL-001: rejects empty retained tables, missing new tables and wrong prefixes", () => {
  const empty = receipt();
  empty.retainedPriorRowCounts.Project = 0;
  expect(() => assertUpgradeInventory(empty, 1)).toThrow();
  const missing = receipt();
  missing.emptyAddedTablesAfterUpgrade.pop();
  expect(() => assertUpgradeInventory(missing, 1)).toThrow();
  expect(() => assertUpgradeInventory(receipt(), 9)).toThrow();
});
