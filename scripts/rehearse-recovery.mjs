import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import {
  createDatabase,
  DatabaseProjectRepository,
} from "../packages/data/dist/index.js";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { canonicalTables } from "./acceptance/canonical-projects.mjs";
import { verifyImmutableHistoryMutation, verifyXlsxHistoryGuardInstallation } from "./acceptance/immutable-history.mjs";
import { engagementStorageTables, verifyRestoredEngagementStorage } from "./acceptance/update-engagement-storage.mjs";
import { verifyRestoredCsvContextRows, verifyRestoredProofIntegrity } from "./acceptance/restored-proof-integrity.mjs";
import {
  assertSyntheticDatabaseUrl,
  CredentialVault,
} from "../packages/platform/dist/index.js";
const url = assertSyntheticDatabaseUrl(
  process.env.PDAA_DATABASE_URL ?? "",
  "pdaa",
);
if (
  process.env.NODE_ENV === "production" ||
  process.env.DATA_MODE !== "synthetic" ||
  !["127.0.0.1", "localhost"].includes(url.hostname) ||
  url.pathname !== "/pdaa"
)
  throw new Error("Recovery rehearsal requires the local synthetic workspace");
const target = "pdaa_restore_" + Date.now();
const sourceName = JSON.parse(
  readFileSync("artifacts/database-validation.json", "utf8"),
).databaseName;
if (typeof sourceName !== "string" || !/^pdaa_test_[0-9]+$/.test(sourceName))
  throw new Error("No successful isolated rehearsal database recorded");
url.pathname = "/" + sourceName;
const dump = "/tmp/" + target + ".dump";
const dockerEnvironment = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) =>
      !/^(DOCKER_HOST|DOCKER_CONTEXT|DOCKER_TLS_VERIFY|DOCKER_CERT_PATH|COMPOSE_)/.test(
        key,
      ),
  ),
);
const endpoint =
  process.platform === "win32"
    ? "npipe:////./pipe/dockerDesktopLinuxEngine"
    : "unix:///var/run/docker.sock";
function docker(args, capture = false) {
  const result = spawnSync(
    "docker",
    [
      "--host",
      endpoint,
      "compose",
      "-f",
      fileURLToPath(new URL("../compose.yaml", import.meta.url)),
      "-p",
      "pdaa-foundation",
      "exec",
      "-T",
      "database",
      ...args,
    ],
    {
      env: dockerEnvironment,
      stdio: capture ? "pipe" : "inherit",
      encoding: "utf8",
    },
  );
  if (result.status !== 0) throw new Error("Recovery step failed");
  return result.stdout?.trim();
}
const check = createDatabase(url.toString());
try {
  const rows =
    await check.$queryRaw`SELECT system_identifier::text AS id FROM pg_control_system()`;
  const dockerCluster = docker(
    [
      "psql",
      "-U",
      "pdaa",
      "-d",
      sourceName,
      "-Atc",
      "SELECT system_identifier::text FROM pg_control_system()",
    ],
    true,
  );
  if (rows[0]?.id !== dockerCluster)
    throw new Error(
      "Recovery container does not match the validated local database",
    );
} finally {
  await check.$disconnect();
}
docker(["pg_dump", "-U", "pdaa", "-d", sourceName, "-Fc", "-f", dump]);
docker(["createdb", "-U", "pdaa", target]);
docker(["pg_restore", "-U", "pdaa", "-d", target, "--exit-on-error", dump]);
console.log(
  `Native dump restored into retained isolated database ${target}; checking exact rows.`,
);
url.pathname = "/" + sourceName;
const original = createDatabase(url.toString());
url.pathname = "/" + target;
const restored = createDatabase(url.toString());
try {
  const expected = await original.auditEvent.count();
  const actual = await restored.auditEvent.count();
  if (
    expected < 2 ||
    actual !== expected ||
    (await restored.project.count()) !== (await original.project.count())
  )
    throw new Error("Restored data does not match");
  const tables = [
    "Customer",
    "Portfolio",
    "Project",
    "AccessGrant",
    "AuditEvent",
    "ConnectorCredential",
    "ServiceHeartbeat",
    "_prisma_migrations",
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
    "ConnectorPageDispatch",
    "SourceObservationWitness",
    "SourceAdmissionBindingRevision",
    "SourceAdmissionCommand",
    "IngestionSyncReceiptProjectScope",
    "HealthAssessmentRetentionPolicy",
    "HealthAssessment",
    "HealthAssessmentCommandReceipt",
    "ScheduleHealthPolicyRevision",
    "RaidReopenReceipt",
    "BlockerAgeThresholdPolicy",
    "ProjectUpdatePolicy",
    "ProjectUpdatePolicyRevision",
    "ProjectUpdateAssessment",
    "ProjectUpdateObligation",
    "ProjectUpdatePreview",
    ...engagementStorageTables,
    "ProjectUpdateIssuanceGate", "ProjectUpdateCapturedRequest", "ProjectUpdateInvitation",
    "ProjectUpdateResponse", "ProjectUpdateRequestContent", "ProjectUpdateResponseContent",
    "IngestionProjectReassessment",
    "IngestionCsvHead", "IngestionCsvContext", "IngestionXlsxHead", "IngestionXlsxContext",
    "ProjectReportContent",
  ];
  const actualTables = (await restored.$queryRawUnsafe(
    "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename"
  )).map((row) => row.tablename);
  assert.deepEqual([...tables].sort(),actualTables,"Recovery inventory must cover every public table");
  for (const table of tables) {
    try {
      if (table === "IngestionCsvContext") {
        const checked = await verifyRestoredCsvContextRows(original, restored);
        console.log(`Compared ${checked} restored CSV contexts exactly in bounded pages.`);
      } else {
        const sql = `SELECT to_jsonb(t)::text AS row FROM "${table}" t ORDER BY to_jsonb(t)::text COLLATE "C"`;
        assert.deepEqual(
          await restored.$queryRawUnsafe(sql),
          await original.$queryRawUnsafe(sql),
          "Restored " + table + " rows must match",
        );
      }
    } catch (cause) {
      throw new Error("Recovery row comparison failed for " + table, {cause});
    }
  }
  const engagementEvidence = JSON.parse(readFileSync("artifacts/database-validation.json","utf8")).engagementStorage;
  await verifyRestoredEngagementStorage(restored,engagementEvidence);
  assert((await restored.projectFactVersion.count()) > 0);
  assert((await restored.factAssessment.count()) > 0);
  for (const table of [
    ...canonicalTables,
    "MilestoneReconciliationRequest",
    "MilestoneReconciliationCheck",
    "MilestoneReconciliationAssignment",
    "ScalarReconciliationRequest",
    "ScalarReconciliationCheck",
    "ScalarReconciliationAssignment",
  ])
    assert(
      (
        await restored.$queryRawUnsafe(
          `SELECT count(*)::int AS n FROM "${table}"`,
        )
      )[0].n > 0,
      "Canonical recovery fixture must populate " + table,
    );
  console.log(
    "Exact rows and populated families checked; validating native integrity predicates.",
  );
  const proofCounts = await verifyRestoredProofIntegrity(restored);
  console.log(
    "All native proof families verified: " + JSON.stringify(proofCounts),
  );
  // The standalone fixture may have no XLSX rows. Packaged recovery verifies
  // row mutations on its populated workbook proofs.
  await verifyXlsxHistoryGuardInstallation(restored);
  for (const table of ["IngestionXlsxHead", "IngestionXlsxContext"])
    await verifyImmutableHistoryMutation(restored, table, "TRUNCATE");
  for (const table of [
    "AuditEvent",
    "FactSource",
    "FactEvidence",
    "ProjectFactVersion",
    "FactAppendReceipt",
    "AuthorityPolicyRevision",
    "AuthorityPolicyReceipt",
    "FactAuthorityConflict",
    "FactAssessment",
    "CanonicalStateBinding",
    "CanonicalStateBindingReceipt",
    "MilestoneConsistencyAssessment",
    "MilestoneConsistencyTarget",
    "MilestoneConsistencyContributorVersion",
    "MilestoneReconciliationRequest",
    "MilestoneReconciliationCheck",
    "MilestoneReconciliationAssignment",
    ...canonicalTables,
    "ScalarReconciliationRequest",
    "ScalarReconciliationCheck",
    "ScalarReconciliationAssignment",
    "IngestionConfigurationRevision",
    "IngestionConfigurationProject",
    "IngestionConfigurationReader",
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
    "IngestionCsvHead", "IngestionCsvContext",
    "ConnectorWebhookReceipt",
    "IngestionSyncReceiptProjectScope",
  ]) {
    for (const operation of ["UPDATE", "DELETE", "TRUNCATE"])
      await verifyImmutableHistoryMutation(restored, table, operation);
  }
  for (const operation of ["UPDATE", "DELETE", "TRUNCATE"])
    await verifyImmutableHistoryMutation(restored, "IngestionProjectReassessment", operation);
  for (const table of ["HealthAssessment", "HealthAssessmentCommandReceipt"])
    for (const operation of ["UPDATE", "DELETE"])
      await verifyImmutableHistoryMutation(restored, table, operation);
  const credential = await restored.connectorCredential.findFirstOrThrow({
    where: { customerId: process.env.CUSTOMER_ID, name: "synthetic" },
  });
  if (
    new CredentialVault(process.env.ENCRYPTION_KEY).decrypt(
      credential.envelope,
      process.env.CUSTOMER_ID + ":synthetic",
    ) !== "fixture-token"
  )
    throw new Error("Restored credential cannot be decrypted");
  const visible = await new DatabaseProjectRepository(restored).listProjects({
    subject: "pm-atlas",
    roles: ["project_manager"],
    customerId: process.env.CUSTOMER_ID,
  });
  if (visible.length !== 1 || visible[0].code !== "ATL")
    throw new Error("Restored permissions differ");
  console.log(
    `Recovery passed: all ${tables.length - 1} business tables and the migration ledger match exactly; ingestion receipt, reviewed import, outcome, cursor, revision, projection, configuration and canonical history mutations were rejected. Restored database: ${target}. No application was started against it.`,
  );
} finally {
  await original.$disconnect();
  await restored.$disconnect();
}
