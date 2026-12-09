// TR-DEP-001/004, NFR-AVL-002: isolated fixtures only, never a customer command.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { Pool, config, migrate, guard } from "./common.mjs";
import {
  readMigrations,
  migrateDatabase,
  history,
} from "../../packages/operations/dist/migrations.js";
import { assertEmptyTarget } from "../../packages/operations/dist/config.js";
import { createDatabase } from "../../packages/data/dist/index.js";
import { verifyFoundationUpgrade } from "./project-fact-upgrade.mjs";
import {
  authorityProjection,
  seedAuthorityHistory,
  verifyAuthorityPrivileges,
  verifyAuthorityImmutable,
  verifyAuthorityIntegrity,
  verifyAssessmentCommitGuards,
  verifyAuthorityWorkerDenials,
} from "./authority-assessments.mjs";
import {
  canonicalTables,
  canonicalProjection,
  seedCanonicalHistory,
  verifyCanonicalPrivileges,
  verifyCanonicalImmutable,
  verifyCanonicalIntegrity,
  verifyCanonicalCommitGuards,
  verifyCanonicalWorkerDenials,
} from "./canonical-projects.mjs";
import {
  milestonePersistenceTables,
  milestonePersistenceProjection,
  seedMilestonePersistence,
  verifyMilestonePersistencePrivileges,
  verifyMilestonePersistenceImmutable,
  verifyMilestonePersistenceIntegrity,
  verifyMilestonePersistenceWorkerDenials,
  verifyMilestonePersistenceCommitGuards,
} from "./milestone-persistence.mjs";
import {
  milestoneReconciliationTables,
  milestoneReconciliationProjection,
  seedMilestoneReconciliation,
  verifyMilestoneReconciliationPrivileges,
  verifyMilestoneReconciliationImmutable,
  verifyMilestoneReconciliationIntegrity,
  verifyMilestoneReconciliationWorkerDenials,
  runMilestoneReconciliationCommitProbes,
} from "./milestone-reconciliation.mjs";
import { verifyStateBindingBirthGuards } from "./state-binding-birth.mjs";
import { verifyScalarCommandRaces } from "./scalar-reconciliation-races.mjs";
import { verifyScalarAccessRaces } from "./scalar-access-races.mjs";
import { verifyScalarCommitGuards } from "./scalar-commit-probes.mjs";
import { verifyScalarBoundaries } from "./scalar-boundary-probes.mjs";
import { verifyScalarSeals } from "./scalar-seal-probes.mjs";
import { verifyScalarIdentityVectors } from "./scalar-identity-vectors.mjs";
import { verifyScalarTemporalVectors } from "./scalar-temporal-vectors.mjs";
import { verifyScalarConflictPrefix } from "./scalar-conflict-prefix.mjs";
import { verifyScalarVersionBoundary } from "./scalar-reconciliation-load.mjs";
import {
  scalarReconciliationTables,
  scalarReconciliationProjection,
  verifyScalarReconciliationPrivileges,
  verifyScalarReconciliationIntegrity,
  verifyScalarReconciliationImmutable,
  verifyScalarReconciliationWorkerDenials,
} from "./scalar-reconciliation.mjs";
import {
  seedScalarReconciliation,
  verifyRestoredScalarReconciliation,
} from "./scalar-reconciliation-fixture.mjs";
import { verifyMilestoneConcurrency } from "./milestone-concurrency.mjs";
import {
  projectFactProjection,
  seedProjectFactHistory,
  verifyProjectFactPrivileges,
  verifyImmutableProjectFacts,
  verifyWorkerFactDenials,
  workerCheckpoint,
  verifyRestoredWorker,
} from "./project-facts.mjs";
import {
  CredentialVault,
  loadConfig,
} from "../../packages/platform/dist/index.js";
import { engagementStorageTables, verifyEngagementStoragePrivileges,
  verifyUpdateEngagementStorage, verifyRestoredEngagementStorage } from "./update-engagement-storage.mjs";
import { updateCaptureTables, verifyUpdateCapturePrivileges, assertUpdateCaptureRestoreProjection } from "./update-capture-storage.mjs";
import { seedReassessmentRecovery, verifyRestoredReassessments } from "./ingestion-reassessment.mjs";
import { verifyCsvComparisonPrivileges } from "./csv-comparison-privileges.mjs";
import { verifyXlsxReceiptCodec } from "./xlsx-receipt-codec.mjs";
import { proveXlsxSourceGenesis, verifyXlsxGenesisPrivileges } from "./xlsx-source-genesis.mjs";
import {
  proveNativeXlsxPreviews, verifyNativeXlsxComparisonRuntime, verifyNativeXlsxPreviewRestore,
  verifyXlsxContextPrivileges, verifyXlsxPreviewSerialization,
} from "./xlsx-native-preview.mjs";
import { proveNativeXlsxPreviewRetry, verifyXlsxRetryPrivileges } from "./xlsx-preview-retry.mjs";
import { proveNativeXlsxPreviewWriter, verifyXlsxWriterPrivileges } from "./xlsx-preview-writer.mjs";
import { proveNativeXlsxReviewedImport, proveRestoredXlsxReviewedImport } from "./xlsx-reviewed-import.mjs";
import { proveXlsxSourceProvisioning, verifyRestoredXlsxSourceProvision } from "./xlsx-source-provision.mjs";
import { verifyImmutableHistoryMutation, verifyXlsxHistoryGuardInstallation } from "./immutable-history.mjs";
guard();
const adminConfig = config(
  "database",
  "fixture_admin",
  "admin-password",
).database;
const admin = new Pool(adminConfig);
const migrations = readMigrations("/workspace/packages/data/prisma/migrations");
const output = process.env.PDAA_ARTIFACT_DIR;
const scheduleHealthPolicyTables = ["ScheduleHealthPolicyRevision"];
const projectUpdateTables = [
  "IngestionProjectReassessment",
  "ProjectUpdatePolicy",
  "ProjectUpdatePolicyRevision",
  "ProjectUpdateAssessment",
  "ProjectUpdateObligation",
  "ProjectUpdatePreview",
];
const csvComparisonTables=["IngestionCsvHead","IngestionCsvContext"];
const target = (database) => ({ ...adminConfig, database });
async function inDatabase(name, fn) {
  const pool = new Pool(target(name));
  try {
    return await fn(pool);
  } finally {
    await pool.end();
  }
}
const projection = async (pool) => {
  const result = {
    ...(await projectFactProjection(pool)),
    ...(await authorityProjection(pool)),
    ...(await canonicalProjection(pool)),
    ...(await milestonePersistenceProjection(pool)),
    ...(await milestoneReconciliationProjection(pool)),
    ...(await scalarReconciliationProjection(pool)),
  };
  for (const table of [
    "Customer",
    "Portfolio",
    "Project",
    "AccessGrant",
    "ConnectorCredential",
    "AuditEvent",
    "_prisma_migrations",
  ])
    result[table] = (
      await pool.query(`SELECT * FROM "${table}" ORDER BY 1`)
    ).rows;
  for (const table of [...projectUpdateTables,...csvComparisonTables, "IngestionXlsxHead", "IngestionXlsxContext", ...scheduleHealthPolicyTables, ...engagementStorageTables, ...updateCaptureTables])
    result[table] = (
      await pool.query(
        `SELECT * FROM "${table}" ORDER BY to_jsonb("${table}")::text COLLATE "C"`,
      )
    ).rows;
  result.graphileVersion = (
    await pool.query("SELECT max(id) AS n FROM graphile_worker.migrations")
  ).rows[0].n;
  result.queuedJob = (
    await pool.query(
      "SELECT j.id,j.task_identifier,p.payload,j.queue_name,j.run_at,j.attempts,j.key FROM graphile_worker.jobs j JOIN graphile_worker._private_jobs p ON p.id=j.id WHERE j.key='restore-fixture'",
    )
  ).rows;
  return result;
};
try {
  const mode = process.argv[2];
  if (mode === "prepare") {
    // Every name is fixed inside the generated, run-owned cluster.
    for (const name of [
      "restore_target",
      "restore_nonempty",
      "restore_large",
      "restore_connected",
      "restore_wrong",
      "migration_prisma",
      "migration_ops",
      "migration_failure",
    ])
      await admin.query(`CREATE DATABASE ${name} TEMPLATE template0`);
    await inDatabase("restore_nonempty", async (pool) => {
      await pool.query(
        "CREATE FUNCTION public.keep_me() RETURNS integer LANGUAGE sql AS 'SELECT 1'",
      );
      await assert.rejects(() => assertEmptyTarget(pool));
    });
    await inDatabase("restore_large", async (pool) => {
      await pool.query("SELECT lo_create(0)");
      await assert.rejects(() => assertEmptyTarget(pool));
    });
    // Both adapters use one history; a release migration must never be replayed.
    assert(
      migrate("database", {
        PDAA_DB_NAME: "migration_prisma",
        PDAA_DB_USER: "fixture_admin",
        PDAA_DB_PASSWORD_FILE: "/run/secrets/admin-password",
      }),
    );
    assert.equal(
      (await migrateDatabase(target("migration_prisma"), migrations)).length,
      migrations.length,
    );
    const concurrent = await Promise.all([
      migrateDatabase(target("migration_ops"), migrations),
      migrateDatabase(target("migration_ops"), migrations),
    ]);
    assert(concurrent.every((result) => result.length === migrations.length));
    assert(
      migrate("database", {
        PDAA_DB_NAME: "migration_ops",
        PDAA_DB_USER: "fixture_admin",
        PDAA_DB_PASSWORD_FILE: "/run/secrets/admin-password",
      }),
    );
    await inDatabase("migration_ops", async (pool) => {
      const fullHistory = async () =>
        (await pool.query('SELECT * FROM "_prisma_migrations" ORDER BY id'))
          .rows;
      const initial = await fullHistory();
      for (const entry of initial) {
        for (const change of [
          "checksum='bad'",
          "finished_at=NULL",
          "migration_name='unknown'",
          "rolled_back_at=now()",
          "applied_steps_count=0",
        ]) {
          await pool.query(
            `UPDATE _prisma_migrations SET ${change} WHERE id=$1`,
            [entry.id],
          );
          try {
            await assert.rejects(() =>
              migrateDatabase(target("migration_ops"), migrations),
            );
          } finally {
            await pool.query(
              "UPDATE _prisma_migrations SET checksum=$1,finished_at=$2,migration_name=$3,rolled_back_at=$4,applied_steps_count=$5 WHERE id=$6",
              [
                entry.checksum,
                entry.finished_at,
                entry.migration_name,
                entry.rolled_back_at,
                entry.applied_steps_count,
                entry.id,
              ],
            );
          }
          assert.deepEqual(await fullHistory(), initial);
        }
      }
    });
    const sql =
      "CREATE TABLE atomic_probe(id int); SELECT definitely_missing_function();";
    const failing = {
      name: "202609100002_failure",
      sql,
      checksum: createHash("sha256").update(sql).digest("hex"),
    };
    await assert.rejects(() =>
      migrateDatabase(target("migration_failure"), [...migrations, failing]),
    );
    await inDatabase("migration_failure", async (pool) => {
      assert.equal(
        (await pool.query("SELECT to_regclass('atomic_probe') AS name")).rows[0]
          .name,
        null,
      );
      assert.equal((await history(pool)).length, migrations.length);
    });
    const upgrade = await verifyFoundationUpgrade(admin, migrations);
    const authorityUpgrade = await verifyFoundationUpgrade(
      admin,
      migrations,
      2,
    );
    const canonicalUpgrade = await verifyFoundationUpgrade(
      admin,
      migrations,
      3,
    );
    const milestonePersistenceUpgrade = await verifyFoundationUpgrade(
      admin,
      migrations,
      4,
    );
    const milestoneReconciliationUpgrade = await verifyFoundationUpgrade(
      admin,
      migrations,
      5,
    );
    const scalarReconciliationUpgrade = await verifyFoundationUpgrade(
      admin,
      migrations,
      6,
    );
    const factFixture = await seedProjectFactHistory(
      admin,
      config("database", "pdaa_api", "api-password").database,
      process.env.CUSTOMER_ID,
      "30000000-0000-4000-8000-000000000001",
      "packaged",
    );
    await verifyProjectFactPrivileges(admin);
    await verifyImmutableProjectFacts(admin);
    const authorityFixture = await seedAuthorityHistory(
      admin,
      config("database", "pdaa_api", "api-password").database,
      process.env.CUSTOMER_ID,
      "30000000-0000-4000-8000-000000000001",
      "packaged",
    );
    await verifyAuthorityPrivileges(admin);
    await verifyAuthorityImmutable(admin);
    await verifyAuthorityIntegrity(admin);
    const canonicalFixture = await seedCanonicalHistory(
      admin,
      config("database", "pdaa_api", "api-password").database,
      process.env.CUSTOMER_ID,
      "30000000-0000-4000-8000-000000000001",
      "packaged",
    );
    await verifyCanonicalPrivileges(admin);
    await verifyCanonicalImmutable(admin);
    await verifyCanonicalIntegrity(admin);
    const milestonePersistenceFixture = await seedMilestonePersistence(
      admin,
      config("database", "pdaa_api", "api-password").database,
      process.env.CUSTOMER_ID,
      canonicalFixture.projectId,
      "packaged",
      { reserveForRestore: true },
    );
    const milestoneConcurrency = await verifyMilestoneConcurrency(
      admin,
      config("database", "pdaa_api", "api-password").database,
      process.env.CUSTOMER_ID,
      canonicalFixture.projectId,
      adminConfig,
    );
    await verifyMilestonePersistencePrivileges(admin);
    await verifyMilestonePersistenceImmutable(admin);
    await verifyMilestonePersistenceIntegrity(admin);
    const milestoneReconciliationFixture = await seedMilestoneReconciliation(
      admin,
      config("database", "pdaa_api", "api-password").database,
      process.env.CUSTOMER_ID,
      canonicalFixture.projectId,
      "packaged-reconciliation",
      { reserveForRestore: true },
    );
    await verifyMilestoneReconciliationPrivileges(admin);
    await verifyMilestoneReconciliationImmutable(admin);
    await verifyMilestoneReconciliationIntegrity(admin);
    const scalarReconciliationFixture = await seedScalarReconciliation(
      admin,
      config("database", "pdaa_api", "api-password").database,
      process.env.CUSTOMER_ID,
      canonicalFixture.projectId,
      "packaged-scalar",
    );
    await verifyScalarReconciliationPrivileges(admin);
    const scalarCommandRaces = await verifyScalarCommandRaces(
      admin,
      config("database", "pdaa_api", "api-password").database,
      process.env.CUSTOMER_ID,
      canonicalFixture.projectId,
    );
    const scalarBoundaries = await verifyScalarBoundaries(
      admin,
      config("database", "pdaa_api", "api-password").database,
      process.env.CUSTOMER_ID,
      canonicalFixture.projectId,
    );
    const scalarCommitGuards = await verifyScalarCommitGuards(
      admin,
      config("database", "pdaa_api", "api-password").database,
      process.env.CUSTOMER_ID,
      canonicalFixture.projectId,
    );
    const scalarSeals = await verifyScalarSeals(
      admin,
      config("database", "pdaa_api", "api-password").database,
      process.env.CUSTOMER_ID,
      canonicalFixture.projectId,
    );
    const scalarAccessRaces = await verifyScalarAccessRaces(
      admin,
      config("database", "pdaa_api", "api-password").database,
      process.env.CUSTOMER_ID,
      canonicalFixture.projectId,
    );
    const scalarVersionBoundary = await verifyScalarVersionBoundary(
      admin,
      config("database", "pdaa_api", "api-password").database,
      process.env.CUSTOMER_ID,
      canonicalFixture.projectId,
    );
    const scalarConflictPrefix = await verifyScalarConflictPrefix(
      admin,
      config("database", "pdaa_api", "api-password").database,
      process.env.CUSTOMER_ID,
      canonicalFixture.projectId,
    );
    const scalarIdentityVectors = await verifyScalarIdentityVectors(
      admin,
      config("database", "pdaa_api", "api-password").database,
      process.env.CUSTOMER_ID,
      canonicalFixture.projectId,
    );
    const scalarTemporalVectors = await verifyScalarTemporalVectors(
      admin,
      config("database", "pdaa_api", "api-password").database,
      process.env.CUSTOMER_ID,
      canonicalFixture.projectId,
    );
    await verifyScalarReconciliationIntegrity(admin);
    const scalarOwner = createDatabase(adminConfig);
    try {
      await verifyScalarReconciliationImmutable(scalarOwner);
    } finally {
      await scalarOwner.$disconnect();
    }
    const workerRuntimeDenied = await verifyWorkerFactDenials(
      config("database", "pdaa_worker", "worker-password").database,
    );
    const engagementStorage = await verifyUpdateEngagementStorage(adminConfig);
    const csvComparisonPrivileges=await verifyCsvComparisonPrivileges(admin,undefined,{owner:"pdaa_migrate"});
    const xlsxReceiptCodec = await verifyXlsxReceiptCodec(admin, { owner: "pdaa_migrate" });
    const xlsxGenesis = await proveXlsxSourceGenesis(admin, {
      existingCustomer: process.env.CUSTOMER_ID, retain: true,
    });
    const xlsxNativePreviews = await proveNativeXlsxPreviews(admin);
    const xlsxComparison = await verifyNativeXlsxComparisonRuntime(admin, adminConfig);
    const xlsxPreviewSerialization = await verifyXlsxPreviewSerialization(admin);
    const xlsxPreviewRetry = await proveNativeXlsxPreviewRetry(admin, config("database", "pdaa_api", "api-password").database);
    const xlsxPreviewWriter = await proveNativeXlsxPreviewWriter(admin, config("database", "pdaa_api", "api-password").database);
    const xlsxReviewedImport = await proveNativeXlsxReviewedImport(admin,
      config("database", "pdaa_api", "api-password").database, process.env.CUSTOMER_ID);
    const xlsxSourceProvision = await proveXlsxSourceProvisioning(admin, {
      database: config().database,
      customerId: process.env.CUSTOMER_ID,
      customerName: process.env.CUSTOMER_NAME,
    }, config("database", "pdaa_api", "api-password").database);
    const ingestionReassessment = await seedReassessmentRecovery(admin,
      config("database", "pdaa_api", "api-password").database, process.env.CUSTOMER_ID);
    writeFileSync(
      output + "/project-fact-persistence.json",
      JSON.stringify(
        {
          status: "awaiting-restore",
          engagementStorage,
          ingestionReassessment,
          upgrade,
          authorityUpgrade,
          canonicalUpgrade,
          milestonePersistenceUpgrade,
          milestoneReconciliationUpgrade,
          scalarReconciliationUpgrade,
          canonicalFixture,
          milestonePersistenceFixture,
          milestoneReconciliationFixture,
          scalarReconciliationFixture,
          scalarCommandRaces,
          scalarAccessRaces,
          scalarCommitGuards,
          scalarBoundaries,
          scalarSeals,
          scalarIdentityVectors,
          scalarTemporalVectors,
          scalarConflictPrefix,
          scalarVersionBoundary,
          milestoneConcurrency,
          canonicalTables,
          raidReopenTables: ["RaidReopenReceipt"],
          blockerAgeThresholdTables: ["BlockerAgeThresholdPolicy"],
          projectUpdateTables,
          scheduleHealthPolicyTables,
          milestonePersistenceTables,
          milestoneReconciliationTables,
          scalarReconciliationTables,
          businessTableCount: 94,
          csvComparisonTables,
          csvComparisonPrivileges,
          xlsxReceiptCodec,
          xlsxGenesis,
          xlsxNativePreviews,
          xlsxComparison,
          xlsxPreviewSerialization,
          xlsxPreviewRetry,
          xlsxPreviewWriter,
          xlsxReviewedImport,
          xlsxSourceProvision,
          engagementStorageTables,
          migrationCount: migrations.length,
          scalarReconciliationWorkerDenied:
            await verifyScalarReconciliationWorkerDenials(
              config("database", "pdaa_worker", "worker-password").database,
            ),
          canonicalWorkerDenied: await verifyCanonicalWorkerDenials(
            config("database", "pdaa_worker", "worker-password").database,
          ),
          milestonePersistenceWorkerDenied:
            await verifyMilestonePersistenceWorkerDenials(
              config("database", "pdaa_worker", "worker-password").database,
            ),
          milestoneReconciliationWorkerDenied:
            await verifyMilestoneReconciliationWorkerDenials(
              config("database", "pdaa_worker", "worker-password").database,
            ),
          authorityFixture,
          authorityWorkerDenied: await verifyAuthorityWorkerDenials(
            config("database", "pdaa_worker", "worker-password").database,
          ),
          factFixture,
          workerRuntimeDenied,
          beforeBackupWorker: await workerCheckpoint(admin),
          migrationDriftRowsChecked: migrations.length,
        },
        null,
        2,
      ),
    );
    // Seed an encrypted credential and immutable audit row via the approved owner.
    const db = createDatabase(adminConfig);
    try {
      const cipher = new CredentialVault(
        loadConfig(process.env).ENCRYPTION_KEY,
      );
      await db.connectorCredential.create({
        data: {
          id: "50000000-0000-4000-8000-000000000001",
          customerId: process.env.CUSTOMER_ID,
          name: "Restore fixture",
          keyId: "primary",
          envelope: cipher.encrypt(
            readFileSync("/run/secrets/connector-secret", "utf8"),
            "restore-fixture",
          ),
        },
      });
    } finally {
      await db.$disconnect();
    }
    await admin.query(
      "SELECT graphile_worker.add_job('foundation_heartbeat', '{\"fixture\":\"retained\"}'::json, queue_name := 'restore-fixture', run_at := '2100-01-01'::timestamptz, job_key := 'restore-fixture')",
    );
    writeFileSync(
      output + "/restore-source.json",
      JSON.stringify(await projection(admin)),
    );
    console.log(
      "PASS: release migrations interoperate, serialize and roll back atomically; drift is denied",
    );
  } else if (mode === "hold") {
    const pool = new Pool({
      ...config("database", "pdaa_api", "api-password").database,
      database: "restore_connected",
    });
    const client = await pool.connect();
    try {
      await client.query("SELECT 1");
      writeFileSync(output + "/restore-connected.json", "ready");
      await new Promise((resolve) => {
        process.once("SIGTERM", resolve);
        process.once("SIGINT", resolve);
      });
    } finally {
      client.release();
      await pool.end();
    }
  } else if (mode === "held-ready") {
    const deadline = Date.now() + 15000;
    while (!existsSync(output + "/restore-connected.json")) {
      assert(Date.now() < deadline, "Restore fixture client did not connect");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  } else if (mode === "corrupt") {
    const names = readdirSync("/backups").filter((name) =>
      /^backup-.*\.pdaa$/.test(name),
    );
    assert.equal(names.length, 1);
    const bytes = readFileSync("/backups/" + names[0]);
    bytes[bytes.length - 20] ^= 1;
    writeFileSync("/backups/backup-corrupt.pdaa", bytes);
  } else if (mode === "verify") {
    const expected = JSON.parse(
      readFileSync(output + "/restore-source.json", "utf8"),
    );
    assert.deepEqual(
      JSON.parse(JSON.stringify(await projection(admin))),
      expected,
      "Backup and restore must preserve source rows",
    );
    await inDatabase("restore_target", async (pool) => {
      assertUpdateCaptureRestoreProjection(
        JSON.parse(JSON.stringify(await projection(pool))),
        expected,
      );
      await verifyUpdateCapturePrivileges(pool);
      await verifyEngagementStoragePrivileges(pool);
      const csvComparisonPrivileges=await verifyCsvComparisonPrivileges(pool,undefined,{owner:"pdaa_migrate"});
      const xlsxReceiptCodec = await verifyXlsxReceiptCodec(pool, { owner: "pdaa_migrate" });
      const xlsxGenesisPrivileges = await verifyXlsxGenesisPrivileges(pool,
        ["pdaa_api","pdaa_worker","pdaa_backup"], { owner:"pdaa_migrate", backupRead:true });
      assert.equal(expected.IngestionXlsxHead.length, 55);
      assert.equal(expected.IngestionXlsxContext.length, 8);
      const xlsxGenesisRestore = await verifyNativeXlsxPreviewRestore(pool, 8);
      const xlsxComparisonSource = expected.IngestionXlsxHead.find((head) => head.revision === 5);
      assert(xlsxComparisonSource);
      const xlsxComparison = await verifyNativeXlsxComparisonRuntime(pool, target("restore_target"), 5, xlsxComparisonSource.sourceId);
      const xlsxReviewedImportRestore = await proveRestoredXlsxReviewedImport(pool);
      const xlsxSourceProvisionRestore = await verifyRestoredXlsxSourceProvision(pool);
      const xlsxRetryPrivileges = await verifyXlsxRetryPrivileges(pool, ["pdaa_api","pdaa_worker","pdaa_backup"],
        {owner:"pdaa_migrate",apiExecute:true});
      const xlsxWriterPrivileges = await verifyXlsxWriterPrivileges(pool, ["pdaa_api","pdaa_worker","pdaa_backup"],
        {owner:"pdaa_migrate",apiExecute:true});
      const xlsxContextPrivileges = await verifyXlsxContextPrivileges(pool,
        ["pdaa_api","pdaa_worker","pdaa_backup"],{owner:"pdaa_migrate",backupRead:true});
      await verifyProjectFactPrivileges(pool);
      await verifyImmutableProjectFacts(pool);
      await verifyAuthorityPrivileges(pool);
      await verifyAuthorityIntegrity(pool);
      await verifyAuthorityImmutable(pool);
      const authorityCommitGuards = await verifyAssessmentCommitGuards(pool);
      await verifyCanonicalPrivileges(pool);
      await verifyCanonicalIntegrity(pool);
      await verifyCanonicalImmutable(pool);
      const canonicalCommitGuards = await verifyCanonicalCommitGuards(pool);
      await verifyMilestonePersistencePrivileges(pool);
      await verifyMilestonePersistenceIntegrity(pool);
      await verifyMilestonePersistenceImmutable(pool);
      const receipt = JSON.parse(
        readFileSync(output + "/project-fact-persistence.json", "utf8"),
      );
      const milestonePersistenceCommitGuards =
        await verifyMilestonePersistenceCommitGuards(pool, {
          assessmentId: receipt.milestonePersistenceFixture.assessmentId,
        });
      milestonePersistenceCommitGuards.bindingBirthGuards =
        await verifyStateBindingBirthGuards(
          pool,
          receipt.milestonePersistenceFixture.restoreBindingBirthProbe,
        );
      await verifyMilestoneReconciliationPrivileges(pool);
      await verifyMilestoneReconciliationIntegrity(pool);
      await verifyMilestoneReconciliationImmutable(pool);
      // Connect only as fixture owner while quarantined; each probe SET LOCAL
      // ROLEs to pdaa_api. Runtime CONNECT remains denied throughout recovery.
      const milestoneReconciliationCommitGuards =
        await runMilestoneReconciliationCommitProbes(
          target("restore_target"),
          receipt.milestoneReconciliationFixture.restoreProbes,
        );
      await verifyMilestoneReconciliationIntegrity(pool);
      await verifyScalarReconciliationPrivileges(pool);
      await verifyScalarReconciliationIntegrity(pool);
      const restoredHistoryOwner = createDatabase(target("restore_target"));
      try {
        await verifyScalarReconciliationImmutable(restoredHistoryOwner);
        await verifyXlsxHistoryGuardInstallation(restoredHistoryOwner);
        for (const table of ["IngestionXlsxHead", "IngestionXlsxContext"])
          for (const operation of ["UPDATE", "DELETE", "TRUNCATE"])
            await verifyImmutableHistoryMutation(restoredHistoryOwner, table, operation);
      } finally {
        await restoredHistoryOwner.$disconnect();
      }
      const scalarReconciliationOriginalProof =
        await verifyRestoredScalarReconciliation(
          pool,
          target("restore_target"),
          receipt.scalarReconciliationFixture,
          "fixture_admin",
        );
      const restoredEngagementDb = createDatabase(target("restore_target"));
      try {
        await verifyRestoredEngagementStorage(restoredEngagementDb, receipt.engagementStorage);
      } finally { await restoredEngagementDb.$disconnect(); }
      receipt.restore = {
        csvComparisonPrivileges,
        xlsxReceiptCodec,
        xlsxGenesisPrivileges,
        xlsxGenesisRestore,
        xlsxHistoryGuardsChecked: true,
        xlsxComparison,
        xlsxContextPrivileges,
        xlsxRetryPrivileges,
        xlsxWriterPrivileges,
        xlsxReviewedImportRestore,
        xlsxSourceProvisionRestore,
        ingestionReassessment: await verifyRestoredReassessments(pool, receipt.ingestionReassessment),
        engagementStorageChecked: true,
        engagementSourceSatisfactionChecked: true,
        status: "passed",
        exactRetainedRows: true,
        runtimeQuarantineChecked: true,
        ownersFunctionsAndPrivilegesChecked: true,
        immutableHistoryChecked: true,
        authorityIntegrityChecked: true,
        authorityCommitGuards,
        canonicalIntegrityChecked: true,
        canonicalImmutableChecked: true,
        canonicalCommitGuards,
        milestonePersistenceIntegrityChecked: true,
        milestonePersistenceImmutableChecked: true,
        milestonePersistenceCommitGuards,
        milestoneReconciliationIntegrityChecked: true,
        milestoneReconciliationImmutableChecked: true,
        milestoneReconciliationCommitGuards,
        scalarReconciliationIntegrityChecked: true,
        scalarReconciliationImmutableChecked: true,
        scalarReconciliationOriginalProof,
        workerCheckpoint: await verifyRestoredWorker(
          admin,
          pool,
          receipt.beforeBackupWorker,
        ),
      };
      assert.equal(expected.queuedJob.length, 1);
      assert.equal(expected.queuedJob[0].queue_name, "restore-fixture");
      const sequenceName = (
        await pool.query(
          "SELECT pg_get_serial_sequence('graphile_worker._private_jobs','id') AS name",
        )
      ).rows[0].name;
      assert(/^graphile_worker\.[a-z_][a-z0-9_]*$/.test(sequenceName));
      const sequence = (
        await pool.query(`SELECT last_value,is_called FROM ${sequenceName}`)
      ).rows[0];
      assert(BigInt(sequence.last_value) >= BigInt(expected.queuedJob[0].id));
      assert.equal(sequence.is_called, true);
      for (const role of ["pdaa_api", "pdaa_worker"])
        assert.equal(
          (
            await pool.query(
              "SELECT has_database_privilege($1,current_database(),'CONNECT') AS allowed",
              [role],
            )
          ).rows[0].allowed,
          false,
        );
      assert.equal(
        (
          await pool.query(
            "SELECT pg_get_userbyid(typowner) AS owner FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='graphile_worker' AND t.typname='job_spec'",
          )
        ).rows[0].owner,
        "pdaa_worker",
      );
      await assert.rejects(() =>
        pool.query("UPDATE \"AuditEvent\" SET event='tamper'"),
      );
      // NFR-AVL-002 / EXEC-019: recovery also retains connector webhook
      // credentials. Decrypt the exact restore fixture with its own context.
      const credentials = await pool.query(
        'SELECT "envelope" FROM "ConnectorCredential" WHERE id=$1::uuid AND "customerId"=$2::uuid AND name=$3 AND "keyId"=$4',
        ["50000000-0000-4000-8000-000000000001", process.env.CUSTOMER_ID, "Restore fixture", "primary"],
      );
      assert.equal(credentials.rows.length, 1);
      const row = credentials.rows[0];
      const cipher = new CredentialVault(
        loadConfig(process.env).ENCRYPTION_KEY,
      );
      assert(
        cipher.decrypt(row.envelope, "restore-fixture") ===
          readFileSync("/run/secrets/connector-secret", "utf8"),
        "Restored credential must match the generated fixture",
      );
      receipt.status = "passed";
      writeFileSync(
        output + "/project-fact-persistence.json",
        JSON.stringify(receipt, null, 2),
      );
    });
    for (const [role, file] of [
      ["pdaa_api", "api-password"],
      ["pdaa_worker", "worker-password"],
    ]) {
      const pool = new Pool({
        ...config("database", role, file).database,
        database: "restore_target",
      });
      try {
        await assert.rejects(() => pool.query("SELECT 1"));
      } finally {
        await pool.end();
      }
    }
    await inDatabase("restore_wrong", (pool) => assertEmptyTarget(pool));
    await inDatabase("restore_nonempty", async (pool) =>
      assert.equal(
        (await pool.query("SELECT keep_me() AS value")).rows[0].value,
        1,
      ),
    );
    await inDatabase("restore_large", async (pool) =>
      assert.equal(
        Number(
          (
            await pool.query(
              "SELECT count(*) AS n FROM pg_largeobject_metadata",
            )
          ).rows[0].n,
        ),
        1,
      ),
    );
    await inDatabase("restore_connected", async (pool) => {
      await assertEmptyTarget(pool);
      assert.equal(
        (
          await pool.query(
            "SELECT has_database_privilege('pdaa_api',current_database(),'CONNECT') AS allowed",
          )
        ).rows[0].allowed,
        false,
      );
    });
    console.log(
      "PASS: authenticated whole-database restore preserves data, encryption, audit and ownership while runtime connections remain denied",
    );
  } else if (mode === "outage") {
    const started = Date.now();
    const response = await fetch("http://api:3001/api/health/ready", {
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, 503);
    assert(Date.now() - started < 5000);
    // Keep established connections blackholed beyond the worker's 10s query limit.
    await new Promise((resolve) => setTimeout(resolve, 12000));
    assert.equal(
      (
        await fetch("http://api:3001/api/health/ready", {
          signal: AbortSignal.timeout(5000),
        })
      ).status,
      503,
    );
    assert((await fetch("http://api:3001/api/health/live")).ok);
    assert((await fetch("https://gateway:8443/")).ok);
    console.log(
      "PASS: database blackhole produces bounded readiness failure while API and web remain live",
    );
  } else if (mode === "heartbeat") {
    const at = (
      await admin.query(
        'SELECT "occurredAt" FROM "ServiceHeartbeat" WHERE id=\'worker\'',
      )
    ).rows[0].occurredAt;
    writeFileSync(output + "/heartbeat-before.json", JSON.stringify(at));
  } else if (mode === "recovered") {
    const before = new Date(
      Math.max(
        Date.now(),
        new Date(
          JSON.parse(readFileSync(output + "/heartbeat-before.json", "utf8")),
        ).getTime(),
      ),
    );
    const deadline = Date.now() + 120000;
    for (;;) {
      let row;
      try {
        row = (
          await admin.query(
            'SELECT "occurredAt" FROM "ServiceHeartbeat" WHERE id=\'worker\'',
          )
        ).rows[0];
      } catch {
        /* The restarted database may still be accepting connections. */
      }
      if (
        row &&
        row.occurredAt > before &&
        (await fetch("http://api:3001/api/health/ready")).ok
      )
        break;
      assert(
        Date.now() < deadline,
        "Worker progress and API readiness must recover",
      );
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    assert.deepEqual(
      JSON.parse(JSON.stringify(await projection(admin))),
      JSON.parse(readFileSync(output + "/restore-source.json", "utf8")),
      "Restart must preserve the complete source projection",
    );
    console.log(
      "PASS: persisted data, API readiness and worker progress recover after database and worker restart",
    );
  } else throw new Error("Unknown fixture mode");
} finally {
  await admin.end();
}
