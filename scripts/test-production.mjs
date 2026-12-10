// Synthetic acceptance only. Every run owns its project, images, fixture and evidence.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  unlinkSync,
  renameSync,
  openSync,
  closeSync,
} from "node:fs";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { customerProfiles } from "./acceptance/customer-host.mjs";
import { prepareHistoricalCaptureRecovery, verifyHistoricalCaptureRecovery } from "./acceptance/update-capture-archive-host.mjs";
import { captureDisclosureVerifierCommand, verifyCaptureOperatorOverlay } from "./acceptance/update-capture-operator-host.mjs";
import { assertEvidenceWorkflowReceipt } from "./acceptance/evidence-workflow-receipt.mjs";
import { assertMilestoneReconciliationWorkflowReceipt } from "./acceptance/milestone-reconciliation-workflow-receipt.mjs";
import { assertScalarWorkflowReceipt } from "./acceptance/scalar-reconciliation-workflow-receipt.mjs";
import { validateReconciliationCommitReceipt } from "./acceptance/reconciliation-commit-receipt.mjs";
import { assertReconciliationRacesReceipt } from "./acceptance/reconciliation-races-receipt.mjs";
import { assertUpgradeInventory } from "./acceptance/upgrade-inventory-receipt.mjs";
import { assertScalarRecoveryReceipt } from "./acceptance/scalar-reconciliation-recovery-receipt.mjs";
import { assertScalarConcurrencyAndLoad } from "./acceptance/scalar-command-races-receipt.mjs";
import {
  expiryCheckName,
  validateExpiryReceipt,
} from "./acceptance/expiry-evidence.mjs";
import {
  createHostDisclosure,
  scanExecutionLogs,
  rejectLoggedTokens,
} from "./acceptance/disclosure.mjs";

const reconciliationTables = [
  "MilestoneReconciliationRequest",
  "MilestoneReconciliationCheck",
  "MilestoneReconciliationAssignment",
];
function assertReconciliationPersistence(
  persistence,
  customerId,
  restoreLogin,
) {
  assert.deepEqual(
    persistence.milestoneReconciliationTables,
    reconciliationTables,
  );
  const fixture = persistence.milestoneReconciliationFixture;
  assertReconciliationRacesReceipt(fixture.raceGuards, {
    expectedCustomerId: customerId,
  });
  assert.equal(fixture.runtimeRole, "pdaa_api");
  assert.equal(persistence.milestoneReconciliationWorkerDenied, true);
  validateReconciliationCommitReceipt(fixture.commitGuards, {
    expectedCustomerId: customerId,
    expectedSessionUser: "pdaa_api",
  });
  validateReconciliationCommitReceipt(
    persistence.restore.milestoneReconciliationCommitGuards,
    {
      expectedCustomerId: customerId,
      expectedSessionUser: restoreLogin,
      expectedPositiveProjectId:
        fixture.restoreProbes.positiveFixture.projectId,
      expectedNegativeProjectId:
        fixture.restoreProbes.negativeFixture.projectId,
    },
  );
  assert.equal(
    persistence.restore.milestoneReconciliationIntegrityChecked,
    true,
  );
  assert.equal(
    persistence.restore.milestoneReconciliationImmutableChecked,
    true,
  );
}
function assertMilestoneCommitGuards(receipt, sourceAssessmentId) {
  assert.equal(receipt.executedAs, "pdaa_api");
  assert.equal(receipt.sourceAssessmentId, sourceAssessmentId);
  assert.notEqual(receipt.assessmentId, sourceAssessmentId);
  for (const field of [
    "actualCommit",
    "completeCommitPassed",
    "disabledCommitPassed",
    "incompleteCommitPassed",
    "unsealedCommitDenied",
    "nullMetadataDenied",
    "missingContributorDenied",
    "typedBindingDenied",
    "incompleteScalarDenied",
    "hiddenScalarDenied",
    "postSealInsertDenied",
  ])
    assert.equal(receipt[field], true, field);
  const birth = receipt.bindingBirthGuards;
  assert.equal(birth.executedAs, "pdaa_api");
  for (const field of [
    "completeBirthCommitPassed",
    "unsealedCommitDenied",
    "missingReceiptSealDenied",
    "alteredReceiptSealDenied",
    "noPartialBirthRows",
  ])
    assert.equal(birth[field], true, field);
}

const root = resolve(import.meta.dirname, "..");
function git(args) {
  const result = spawnSync(
    "git",
    ["-c", `safe.directory=${root.replaceAll("\\", "/")}`, ...args],
    { cwd: root, encoding: "utf8" },
  );
  if (result.status !== 0)
    throw new Error("Acceptance source revision unavailable");
  return result.stdout.trim();
}
const sourceRevision = git(["rev-parse", "HEAD"]);
const sourceTree = git(["rev-parse", "HEAD^{tree}"]);
const sourceStatus = git(["status", "--porcelain"]);
assert.equal(
  sourceStatus,
  "",
  `Production acceptance requires a clean checkout:\n${sourceStatus.slice(0, 4000)}`,
);
const project =
  "pdaa-acceptance-" + Date.now() + "-" + randomUUID().slice(0, 8);
const fixture = resolve(root, "tmp", project);
const artifacts = resolve(root, "artifacts");
const output = join(artifacts, project);
mkdirSync(fixture, { recursive: true, mode: 0o700 });
mkdirSync(output, { recursive: true });
const canonical = join(artifacts, "production-acceptance.json");
if (existsSync(canonical)) unlinkSync(canonical);
const record = {
  runId: project,
  sourceRevision,
  sourceTree,
  workingTreeDirty: Boolean(sourceStatus),
  workingTreeStatus: sourceStatus,
  startedAt: new Date().toISOString(),
  status: "running",
  images: {},
};
const save = () =>
  writeFileSync(
    join(output, "run.json"),
    JSON.stringify(record, null, 2) + "\n",
  );
save();
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) =>
      !/^(DOCKER_|COMPOSE_|PDAA_ACCEPTANCE_|PDAA_ARTIFACT_|PDAA_.*_IMAGE$)/.test(
        key,
      ),
  ),
);
env.PDAA_ACCEPTANCE_DIR = fixture;
env.PDAA_ACCEPTANCE_RUN_ID = project;
env.PDAA_ARTIFACT_DIR = "/workspace/artifacts/" + project;
const targets = ["acceptance", "api", "worker", "web", "operations", "database"];
for (const target of targets)
  env[`PDAA_${target.toUpperCase()}_IMAGE`] = `pdaa-${target}:${project}`;
const endpoint =
  process.platform === "win32"
    ? "npipe:////./pipe/dockerDesktopLinuxEngine"
    : "unix:///var/run/docker.sock";
function docker(args, name, mode = "log") {
  const file =
    mode === "log"
      ? openSync(join(output, name + ".log"), "w", 0o600)
      : undefined;
  let result;
  try {
    result = spawnSync("docker", ["--host", endpoint, ...args], {
      cwd: root,
      env,
      encoding: "utf8",
      stdio:
        mode === "inherit"
          ? "inherit"
          : mode === "capture" || mode === "capture-output"
            ? "pipe"
            : ["ignore", file, file],
    });
  } finally {
    if (file !== undefined) closeSync(file);
  }
  if (result.status !== 0)
    throw new Error(
      `Production acceptance step failed: ${name}. Inspect ${project}'s local diagnostic; do not publish raw logs.`,
    );
  // Commands whose stdout is parsed still retain both streams for disclosure
  // validation. These private diagnostics are excluded from published artifacts.
  if (mode === "capture")
    writeFileSync(join(output, name + ".log"), result.stdout + result.stderr, {
      mode: 0o600,
    });
  return mode === "capture-output"
    ? result.stdout + result.stderr
    : result.stdout?.trim();
}
const compose = (...args) => [
  "compose",
  "-f",
  "deploy/acceptance/compose.yaml",
  "-p",
  project,
  ...args,
];
function denied(args, name) {
  let failed = false;
  try {
    docker(args, name);
  } catch {
    failed = true;
  }
  assert(
    failed &&
      readFileSync(join(output, name + ".log"), "utf8").includes(
        '"event":"operations.failed"',
      ),
    "Expected safe operations denial: " + name,
  );
}
const operation = (command, patch = {}, extra = []) =>
  compose(
    "run",
    "--rm",
    "--no-deps",
    ...Object.entries(patch).flatMap(([key, value]) => [
      "-e",
      key + "=" + value,
    ]),
    "operations",
    command,
    ...extra,
  );
const fixtureStep = (mode) =>
  docker(
    compose(
      "run",
      "--rm",
      "verify",
      "node",
      "scripts/acceptance/operations.mjs",
      mode,
    ),
    "operations-" + mode,
    "inherit",
  );
let paused = false;
let started = false;
let failure;
let checks;
try {
  docker(compose("config", "--quiet"), "compose-validate");
  for (const target of targets) {
    console.log("Building isolated " + target + " image");
    const key = `PDAA_${target.toUpperCase()}_IMAGE`;
    docker(
      [
        "build",
        "-f",
        "deploy/Dockerfile",
        "--target",
        target,
        "-t",
        env[key],
        ".",
      ],
      "build-" + target,
    );
    const id = docker(
      ["image", "inspect", env[key], "--format", "{{.Id}}"],
      "image-" + target,
      "capture",
    );
    assert(
      /^sha256:[a-f0-9]{64}$/.test(id),
      "Immutable image identity required",
    );
    env[key] = id;
    record.images[target] = id;
    save();
  }
  docker(
    [
      "run",
      "--rm",
      "--network",
      "none",
      "-e",
      "PDAA_ACCEPTANCE=isolated",
      "--mount",
      `type=bind,src=${fixture},dst=/fixture`,
      record.images.acceptance,
      "node",
      "scripts/acceptance/prepare.mjs",
    ],
    "fixture-prepare",
  );
  console.log(
    "Starting isolated TLS databases, identity provider and application containers",
  );
  started = true;
  docker(
    compose("up", "-d", "--wait", "--wait-timeout", "120", "gateway", "worker"),
    "production-start",
  );
  const acceptedDatabase = docker(
    compose("ps", "-q", "database"),
    "accepted-database-container",
    "capture",
  );
  record.databaseImage = docker(
    ["inspect", acceptedDatabase, "--format", "{{.Image}}"],
    "accepted-database-image",
    "capture",
  );
  assert(
    /^sha256:[a-f0-9]{64}$/.test(record.databaseImage),
    "Accepted database image identity missing",
  );
  assert.equal(record.databaseImage, record.images.database, "Acceptance must run the built database image");
  save();
  docker(
    compose("run", "--rm", "--no-deps", "verify"),
    "production-tests",
    "inherit",
  );
  checks = JSON.parse(readFileSync(join(output, "checks.json"), "utf8"));
  assert.equal(
    checks.runId,
    project,
    "Acceptance report belongs to another run",
  );
  assert(checks.passed?.length > 0, "Acceptance checks missing");
  assert.equal(
    checks.passed.filter((name) => name === expiryCheckName).length,
    1,
  );
  record.identityExpiry = validateExpiryReceipt(checks.identityExpiry, project);
  console.log("Testing release operations and recovery");
  docker(operation("provision"), "repeat-provision");
  docker(
    operation("migrate", {
      PDAA_DB_USER: "pdaa_migrate",
      PDAA_DB_PASSWORD_FILE: "/run/secrets/migration-password",
    }),
    "release-migrate",
  );
  denied(
    operation("provision", {
      PDAA_API_PASSWORD_FILE: "/run/secrets/backup-password",
    }),
    "mismatched-role-secret",
  );
  denied(
    operation("provision", { CUSTOMER_NAME: "Wrong customer" }),
    "mismatched-customer",
  );
  denied(
    operation("migrate", { PDAA_DB_CA_FILE: "/run/secrets/wrong-ca.crt" }),
    "operations-wrong-ca",
  );
  prepareHistoricalCaptureRecovery({docker,compose});
  fixtureStep("prepare");
  const backupResult = docker(
    operation("backup", {
      PDAA_DB_USER: "pdaa_backup",
      PDAA_DB_PASSWORD_FILE: "/run/secrets/backup-password",
    }),
    "encrypted-backup",
    "capture",
  );
  const backupName = JSON.parse(
    backupResult.split("\n").find((line) => line.startsWith('{"operation"')),
  ).result.file;
  assert(/^backup-[a-zA-Z0-9-]+\.pdaa$/.test(backupName));
  const restoreTarget = (name) => ({
    PDAA_DB_NAME: name,
    PDAA_OPS_TARGET: "database:5432/" + name,
  });
  fixtureStep("corrupt");
  denied(
    operation("restore", restoreTarget("restore_wrong"), [
      "backup-corrupt.pdaa",
    ]),
    "corrupt-archive",
  );
  denied(
    operation(
      "restore",
      {
        ...restoreTarget("restore_wrong"),
        PDAA_BACKUP_KEY_FILE: "/run/secrets/wrong-backup-key",
      },
      [backupName],
    ),
    "wrong-backup-key",
  );
  denied(
    operation("restore", restoreTarget("restore_nonempty"), [backupName]),
    "nonempty-restore",
  );
  denied(operation("restore", {}, [backupName]), "source-restore-denied");
  denied(
    operation("restore", restoreTarget("restore_wrong"), ["../" + backupName]),
    "restore-path-denied",
  );
  denied(
    operation("restore", restoreTarget("restore_large"), [backupName]),
    "large-object-restore-denied",
  );
  const heldId = docker(
    compose(
      "run",
      "-d",
      "--rm",
      "--no-deps",
      "verify",
      "node",
      "scripts/acceptance/operations.mjs",
      "hold",
    ),
    "restore-held-client",
    "capture",
  );
  try {
    fixtureStep("held-ready");
    denied(
      operation("restore", restoreTarget("restore_connected"), [backupName]),
      "connected-target-denied",
    );
  } finally {
    docker(["stop", heldId], "restore-held-stop");
  }
  docker(
    operation("restore", restoreTarget("restore_target"), [backupName]),
    "quarantined-restore",
  );
  denied(
    operation("provision", restoreTarget("restore_target")),
    "quarantine-reprovision-denied",
  );
  denied(
    operation("migrate", restoreTarget("restore_target")),
    "quarantine-migrate-denied",
  );
  fixtureStep("verify");
  record.historicalCaptureRecovery = verifyHistoricalCaptureRecovery({docker,compose,operation,denied,output});
  record.captureOperatorOverlay = verifyCaptureOperatorOverlay({docker,compose,denied,output,fixture,env});
  checks.passed.push("NFR-REL-002: encrypted historical capture restore bounds expired-body purge and rolls back failed maintenance while runtime CONNECT stays quarantined");
  record.projectFactPersistence = JSON.parse(
    readFileSync(join(output, "project-fact-persistence.json"), "utf8"),
  );
  assert.equal(record.projectFactPersistence.status, "passed");
  assert.equal(record.projectFactPersistence.upgrade.status, "passed");
  assert.equal(record.projectFactPersistence.restore.status, "passed");
  assert.equal(record.projectFactPersistence.restore.engagementStorageChecked, true);
  assert.equal(record.projectFactPersistence.restore.engagementSourceSatisfactionChecked, true);
  const canonicalPersistence = record.projectFactPersistence;
  assertScalarConcurrencyAndLoad(
    canonicalPersistence,
    "10000000-0000-4000-8000-000000000001",
  );
  assertReconciliationPersistence(
    canonicalPersistence,
    "10000000-0000-4000-8000-000000000001",
    "fixture_admin",
  );
  assertScalarRecoveryReceipt(
    canonicalPersistence,
    "10000000-0000-4000-8000-000000000001",
    "fixture_admin",
  );
  assert.equal(canonicalPersistence.milestonePersistenceTables.length, 5);
  assert.equal(
    canonicalPersistence.milestonePersistenceFixture.runtimeRole,
    "pdaa_api",
  );
  assert.equal(canonicalPersistence.milestonePersistenceWorkerDenied, true);
  assert.equal(
    canonicalPersistence.milestoneConcurrency.executedAs,
    "pdaa_api",
  );
  for (const [kind, flags] of Object.entries({
    append: ["contended", "oneCommitOneReplay", "exactRowsAndAudit"],
    policy: ["contended", "oneCommitOneReplay", "exactRowsAndAudit"],
    binding: ["contended", "oneCommitOneReplay", "exactRowsAndAudit"],
    capture: ["contended", "oneCommitOneReplay", "exactRowsAndAudit"],
    distinctBindingCollision: [
      "contended",
      "skippedOccupiedCandidate",
      "distinctFreshFacts",
      "noAdoptionOrPolicy",
    ],
    appendWinsCapture: ["contended", "winningRevisionPinned", "commonAsOf"],
    policyWinsCapture: [
      "contended",
      "winningRevisionPinned",
      "commonAsOf",
      "exactProofAndAudit",
    ],
    sourceWinsCapture: [
      "contended",
      "winningRevisionPinned",
      "commonAsOf",
      "exactProofAndAudit",
    ],
    grantRevocationWinsCapture: [
      "contended",
      "denied",
      "noProofOrScalarWrites",
      "exactDenialAudit",
    ],
  }))
    for (const flag of flags)
      assert.equal(
        canonicalPersistence.milestoneConcurrency[kind][flag],
        true,
        kind + "/" + flag,
      );
  assertMilestoneCommitGuards(
    canonicalPersistence.milestonePersistenceFixture.commitGuards,
    canonicalPersistence.milestonePersistenceFixture.assessmentId,
  );
  assert.equal(canonicalPersistence.canonicalTables.length, 10);
  assert.equal(canonicalPersistence.canonicalFixture.runtimeRole, "pdaa_api");
  assert.equal(canonicalPersistence.canonicalFixture.revokedReplayDenied, true);
  assert.equal(canonicalPersistence.canonicalWorkerDenied, true);
  for (const [index, upgrade] of [
    canonicalPersistence.upgrade,
    canonicalPersistence.authorityUpgrade,
    canonicalPersistence.canonicalUpgrade,
    canonicalPersistence.milestonePersistenceUpgrade,
    canonicalPersistence.milestoneReconciliationUpgrade,
    canonicalPersistence.scalarReconciliationUpgrade,
  ].entries()) {
    assertUpgradeInventory(upgrade, index + 1);
    assert.equal(upgrade.status, "passed");
    assert.equal(upgrade.priorMigrationCount, index + 1);
    assert.equal(upgrade.retainedPriorLedgerRows.length, index + 1);
    assert.equal(upgrade.migrations.length, 56);
    assert.equal(upgrade.migrations[28].name, "202611180001_csv_comparison_validation_cost");
    assert.equal(upgrade.migrations[26].name, "202611150001_ingestion_retention_audit");
    assert.equal(upgrade.migrations[20].name, "202609290002_project_update_cadence");
    assert.equal(upgrade.migrations[21].name, "202609300001_update_engagement_storage");
    assert.equal(upgrade.migrations[22].name, "202609300002_update_engagement_processing");
    assert(Number.isFinite(upgrade.upgradeMeasurement.elapsedMs));
    assert(upgrade.upgradeMeasurement.elapsedMs > 0);
    assert(
      Number.isInteger(upgrade.upgradeMeasurement.priorProjectFactVersionRows),
    );
    if (upgrade.priorMigrationCount === 1)
      assert.equal(upgrade.upgradeMeasurement.priorProjectFactVersionRows, 0);
    else assert(upgrade.upgradeMeasurement.priorProjectFactVersionRows > 0);
    assert.deepEqual(
      upgrade.upgradeMeasurement.appliedLedgerRows.map((row) => ({
        name: row.migration_name,
        checksum: row.checksum,
      })),
      upgrade.migrations.slice(index + 1),
    );
    for (const row of upgrade.upgradeMeasurement.appliedLedgerRows) {
      assert(Number.isFinite(Date.parse(row.started_at)));
      assert(Number.isFinite(Date.parse(row.finished_at)));
      assert(Date.parse(row.finished_at) >= Date.parse(row.started_at));
      assert.equal(row.rolled_back_at, null);
      assert.equal(row.applied_steps_count, 1);
    }
    assert.equal(upgrade.businessTableCount, 94);
    assert.deepEqual(
      Object.keys(upgrade.retainedPriorRowCounts).sort(),
      [...upgrade.retainedPriorBusinessTables].sort(),
    );
    assert(
      Object.values(upgrade.retainedPriorRowCounts).every(
        (count) => Number.isInteger(count) && count > 0,
      ),
    );
    assert.equal(
      upgrade.milestoneReconciliationFixture.runtimeRole,
      "pdaa_api",
    );
    assert.equal(upgrade.milestoneReconciliationWorkerDenied, true);
    assertReconciliationRacesReceipt(
      upgrade.milestoneReconciliationFixture.raceGuards,
      { expectedCustomerId: "10000000-0000-4000-8000-000000000001" },
    );
    validateReconciliationCommitReceipt(
      upgrade.milestoneReconciliationFixture.commitGuards,
      {
        expectedCustomerId: "10000000-0000-4000-8000-000000000001",
        expectedSessionUser: "pdaa_api",
      },
    );
    assert.deepEqual(
      upgrade.milestoneReconciliationTables,
      reconciliationTables,
    );
    assert.deepEqual(
      Object.keys(upgrade.milestoneReconciliationRows).sort(),
      [...reconciliationTables].sort(),
    );
    assert(
      Object.values(upgrade.milestoneReconciliationRows).every(
        (count) => Number.isInteger(count) && count > 0,
      ),
    );
    assert.equal(upgrade.priorMilestoneRetained, index >= 4);
    assert.equal(upgrade.priorReconciliationRetained, index === 5);
    if (index === 5) {
      assert.equal(upgrade.retainedPriorBusinessTables.length, 39);
      assert.deepEqual(upgrade.emptyAddedTablesAfterUpgrade, [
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
        "HealthAssessment",
        "HealthAssessmentCommandReceipt",
        "HealthAssessmentRetentionPolicy",
        "RaidReopenReceipt",
        "BlockerAgeThresholdPolicy",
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
        "ProjectReportContent",
      ]);
      const retained = upgrade.priorReconciliationRetention;
      for (const field of [
        "originalReplayed",
        "revokedRecipientDenied",
        "regrantDidNotReroute",
        "originalProofDelivered",
      ])
        assert.equal(retained[field], true);
      for (const field of [
        "originalCheckId",
        "originalRequestId",
        "originalAssessmentId",
      ])
        assert.match(
          retained[field],
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
        );
      assert.notEqual(
        retained.originalRequestId,
        upgrade.milestoneReconciliationFixture.requestId,
      );
      assert.notEqual(
        retained.originalAssessmentId,
        upgrade.milestoneReconciliationFixture.originalAssessmentId,
      );
    } else assert.equal(upgrade.priorReconciliationRetention, null);
    assert.equal(upgrade.milestonePersistenceFixture.runtimeRole, "pdaa_api");
    assertMilestoneCommitGuards(
      upgrade.milestonePersistenceFixture.commitGuards,
      upgrade.milestonePersistenceFixture.assessmentId,
    );
    assert.equal(upgrade.canonicalFixture.runtimeRole, "pdaa_api");
    assert.equal(upgrade.canonicalCommitGuards.actualCommit, true);
    assert.equal(Object.keys(upgrade.canonicalRows).length, 10);
    assert(Object.values(upgrade.canonicalRows).every((count) => count > 0));
  }
  assert.equal(
    canonicalPersistence.canonicalUpgrade.priorAuthorityRetained,
    true,
  );
  assert.equal(canonicalPersistence.restore.canonicalIntegrityChecked, true);
  assert.equal(
    canonicalPersistence.restore.milestonePersistenceIntegrityChecked,
    true,
  );
  assertMilestoneCommitGuards(
    canonicalPersistence.restore.milestonePersistenceCommitGuards,
    canonicalPersistence.milestonePersistenceFixture.assessmentId,
  );
  assert.equal(
    canonicalPersistence.milestonePersistenceUpgrade.priorCanonicalRetained,
    true,
  );
  const legacyCollision =
    canonicalPersistence.milestonePersistenceUpgrade
      .legacyOccupiedBindingCollision;
  assert.equal(legacyCollision.executedAs, "pdaa_api");
  assert.equal(legacyCollision.skippedCandidates, 2);
  for (const flag of [
    "snapshotRetained",
    "noAdoptionOrPolicy",
    "replayAllocatedNothing",
  ])
    assert.equal(legacyCollision[flag], true, flag);
  assert.equal(canonicalPersistence.restore.canonicalImmutableChecked, true);
  assert.equal(
    canonicalPersistence.restore.canonicalCommitGuards.actualCommit,
    true,
  );
  checks.passed.push(
    "INT-MOD-001: complete canonical creation through API credentials, scoped references and revoked retry denials, six genuine prior-release upgrades, 56-table encrypted restore and real sealed aggregate COMMIT guards",
  );
  checks.passed.push(
    "INT-EVD-001 partial: immutable-foundation forward upgrade under migration owner, exact retained rows and ledger, finite runtime privileges, human fact history and quarantined encrypted restore",
  );
  checks.passed.push(
    "Release operations: packaged provision/repeat, customer/secret/TLS denial and bidirectional migration interoperability, concurrency, drift and atomic rollback",
  );
  checks.passed.push(
    "Encrypted whole-database backup and fresh quarantined restore: integrity, credential decryption, audit and ownership; corrupt/key/path/nonempty/source denials",
  );
  fixtureStep("heartbeat");
  docker(compose("pause", "database"), "database-pause");
  paused = true;
  fixtureStep("outage");
  docker(compose("unpause", "database"), "database-unpause");
  paused = false;
  fixtureStep("recovered");
  docker(compose("restart", "database"), "database-restart");
  fixtureStep("recovered");
  const workerId = docker(
    compose("ps", "-q", "worker"),
    "worker-id",
    "capture",
  );
  docker(compose("stop", "-t", "20", "worker"), "worker-clean-stop");
  assert.equal(
    docker(
      ["inspect", "--format", "{{.State.ExitCode}}", workerId],
      "worker-clean-exit",
      "capture",
    ),
    "0",
    "Requested shutdown must finish cleanup and exit successfully",
  );
  // Start this verified existing container without restarting one-shot provision/seed dependencies.
  docker(["start", workerId], "worker-clean-start");
  fixtureStep("recovered");
  const beforeRestart = Number(
    docker(
      ["inspect", "--format", "{{.RestartCount}}", workerId],
      "restart-count-before",
      "capture",
    ),
  );
  // PID 1 ignores an in-namespace SIGKILL; docker kill suppresses restart.
  // Hold a real dependency outage until the worker's fatal/progress guard exits.
  docker(compose("pause", "database"), "worker-fault-database-pause");
  paused = true;
  console.log(
    "Waiting for automatic worker restart during a sustained database outage",
  );
  const failureDeadline = Date.now() + 240000;
  let afterRestart = beforeRestart;
  while (afterRestart <= beforeRestart) {
    assert(
      Date.now() < failureDeadline,
      "Worker must exit and restart when dependency failure prevents progress",
    );
    await new Promise((resolve) => setTimeout(resolve, 5000));
    afterRestart = Number(
      docker(
        ["inspect", "--format", "{{.RestartCount}}", workerId],
        "restart-count-after",
        "capture",
      ),
    );
  }
  docker(compose("unpause", "database"), "worker-fault-database-unpause");
  paused = false;
  fixtureStep("recovered");
  assert(
    afterRestart > beforeRestart,
    "Worker restart policy must recover an unexpected process exit",
  );
  checks.passed.push(
    "Database blackhole readiness deadline, persistent database restart and independently supervised worker recovery with advancing heartbeat",
  );
  const disclosure = createHostDisclosure({
    output,
    runId: project,
    run: docker,
    command: (name) => captureDisclosureVerifierCommand(compose, fixture, name),
  });
  for (const service of [
    "api",
    "worker",
    "gateway",
    "database",
    "external-database",
    "provision",
    "provision-external",
  ]) {
    const logs = docker(
      compose("logs", "--no-color", service),
      "disclosure-" + service,
      "capture-output",
    );
    disclosure.add("service-" + service, logs);
    rejectLoggedTokens(logs);
  }
  scanExecutionLogs(output, disclosure);
  record.disclosure = {
    browser: checks.disclosure,
    runtime: disclosure.verify([
      "service-api",
      "service-worker",
      "service-gateway",
      "service-database",
      "service-external-database",
      "service-provision",
      "service-provision-external",
      "execution-logs",
    ]),
  };
  checks.passed.push(
    "SEC-SECRET-001: packaged service stdout/stderr and operation diagnostics exclude generated secrets and signed tokens before teardown",
  );
  // Release the earlier fixture before starting the customer composition profiles.
  docker(compose("down", "--remove-orphans", "--volumes"), "production-stop");
  started = false;
  record.customerProfiles = await customerProfiles({
    docker,
    env,
    root,
    output,
    project,
    record,
  });
  assert.equal(record.customerProfiles.length, 2);
  for (const profile of record.customerProfiles) {
    const persistence = profile.projectFactPersistence;
    assertReconciliationPersistence(
      persistence,
      "10000000-0000-4000-8000-000000000002",
      "postgres",
    );
    assert.equal(persistence.canonicalFixture.runtimeRole, "pdaa_api");
    assertEvidenceWorkflowReceipt(persistence.evidenceWorkflow);
    assertMilestoneReconciliationWorkflowReceipt(
      persistence.milestoneReconciliationWorkflow,
      { expectedCustomerId: "10000000-0000-4000-8000-000000000002" },
    );
    assertScalarWorkflowReceipt(persistence.scalarReconciliationWorkflow, {
      expectedCustomerId: "10000000-0000-4000-8000-000000000002",
      expectedProfile: profile.profile,
      expectedRunId: project,
      expectedProjectId: persistence.milestoneReconciliationWorkflow.projectId,
    });
    assertScalarConcurrencyAndLoad(
      persistence,
      "10000000-0000-4000-8000-000000000002",
    );
    assert.equal(persistence.canonicalFixture.sourceMappingsWithheld, true);
    assert.equal(persistence.canonicalWorkerDenied, true);
    assertScalarRecoveryReceipt(
      persistence,
      "10000000-0000-4000-8000-000000000002",
      "postgres",
    );
    assert.equal(persistence.restore.engagementStorageChecked, true);
    assert.equal(persistence.restore.engagementSourceSatisfactionChecked, true);
    assert.equal(persistence.restore.canonicalIntegrityChecked, true);
    assert.equal(persistence.restore.canonicalImmutableChecked, true);
    assert.equal(persistence.restore.canonicalCommitGuards.actualCommit, true);
    assert.equal(
      persistence.milestonePersistenceFixture.runtimeRole,
      "pdaa_api",
    );
    assertMilestoneCommitGuards(
      persistence.milestonePersistenceFixture.commitGuards,
      persistence.milestonePersistenceFixture.assessmentId,
    );
    assert.equal(persistence.milestonePersistenceWorkerDenied, true);
    assert.equal(
      persistence.restore.milestonePersistenceIntegrityChecked,
      true,
    );
    assertMilestoneCommitGuards(
      persistence.restore.milestonePersistenceCommitGuards,
      persistence.milestonePersistenceFixture.assessmentId,
    );
  }
  assert.equal(
    record.customerProfiles.find((profile) => profile.profile === "bundled")
      ?.identityConfiguration?.status,
    "passed",
  );
  checks.passed.push(
    "DEP-001: unchanged shipped bundled customer composition, empty install, operator OIDC, backup, current-release upgrade and quarantined restore",
    "DEP-002: identical application images with external PostgreSQL configured through the customer env file; install, operator access, upgrade and restore",
    "INT-ADM-001: operator OIDC metadata and group remapping through configuration-only API recreation on the same image; one valid token loses and regains administrative access without database mutation",
  );
} catch (error) {
  failure = error;
} finally {
  try {
    if (paused) {
      docker(compose("unpause", "database"), "cleanup-unpause");
      paused = false;
    }
    if (started && failure)
      docker(
        compose(
          "logs",
          "--no-color",
          "provision",
          "provision-external",
          "database",
          "external-database",
          "initialize",
          "api",
          "worker",
        ),
        "failure-diagnostics",
      );
  } catch {
    /* Preserve the original failed step. */
  }
  try {
    if (started)
      docker(
        compose("down", "--remove-orphans", "--volumes"),
        "production-stop",
      );
  } catch (error) {
    failure ??= error;
  }
  record.status = failure ? "failed" : "passed";
  record.completedAt = new Date().toISOString();
  save();
}
if (failure) throw failure;
const staged = join(artifacts, project + ".json.tmp");
writeFileSync(
  staged,
  JSON.stringify(
    { ...record, passed: checks.passed, distributionAccepted: false },
    null,
    2,
  ) + "\n",
);
renameSync(staged, canonical);
console.log(
  "Production acceptance passed; immutable image IDs and source revision recorded after successful teardown.",
);
