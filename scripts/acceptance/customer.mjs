// DEP-001/002, TR-DEP-003/004. Only the generated disposable customer-mode fixture.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { chromium } from "@playwright/test";
import { verifyBrowserToolchain } from "./browser-toolchain.mjs";
import { closeCustomerBrowserSession } from "./customer-session.mjs";
import { validateRemappingReceipt } from "./remapping-exchange.mjs";
import { includeSignInAuditInBackup } from "./sign-in-audit.mjs";
import { deliveryConcernStorageHash, exerciseDeliveryConcernWorkflow } from "./delivery-concern-workflow.mjs";
import {
  exerciseScalarReconciliationWorkflow,
  openSavedScalarReconciliation,
  verifyScalarProjectWithdrawal,
} from "./scalar-reconciliation-workflow.mjs";
import { Pool, secret } from "./common.mjs";
import {
  createDatabase,
  DatabaseIngestionRepository,
  DatabaseOutboundShadow,
  DatabaseProjectUpdateRepository,
} from "../../packages/data/dist/index.js";
import { randomUUID } from "node:crypto";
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
import { loadDatabaseConfig, CredentialVault } from "../../packages/platform/dist/index.js";
import { prepareCsvRetention } from "./csv-import-native.mjs";
import { verifyCsvComparisonPrivileges } from "./csv-comparison-privileges.mjs";
import { verifyXlsxReceiptCodec } from "./xlsx-receipt-codec.mjs";
import { verifyXlsxGenesisPrivileges } from "./xlsx-source-genesis.mjs";
import { verifyXlsxRetryPrivileges } from "./xlsx-preview-retry.mjs";
import { verifyXlsxWriterPrivileges } from "./xlsx-preview-writer.mjs";
import { csvCanonicalTables } from "./csv-import-workflow-receipt.mjs";
import { exerciseCsvImportWorkflow, replayCsvImportAfterRecreation, snapshotCsvBeforeBackup, verifyRestoredCsvImport } from "./csv-import-workflow.mjs";
import {exerciseCsvComparisonWorkflow,replayCsvComparisonAfterRecreation,snapshotCsvComparisonBeforeBackup,verifyRestoredCsvComparison} from "./csv-comparison-workflow.mjs";
import { waitForIdentityProvider } from "./identity-readiness.mjs";
import {
  exerciseEvidenceWorkflow,
  openSavedEvidence,
  verifyEvidenceProjectRevocation,
} from "./evidence-workflow.mjs";
import {
  exerciseMilestoneReconciliationWorkflow,
  openSavedMilestoneReconciliation,
  verifyMilestoneReconciliationProjectWithdrawal,
} from "./milestone-reconciliation-workflow.mjs";
import {
  readMigrations,
  validateHistory,
} from "../../packages/operations/dist/migrations.js";
import {
  projectFactTables,
  projectFactProjection,
  seedProjectFactHistory,
  verifyProjectFactPrivileges,
  verifyImmutableProjectFacts,
  verifyWorkerFactDenials,
  workerCheckpoint,
  verifyRestoredWorker,
} from "./project-facts.mjs";
import {
  authorityTables,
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
  verifyMilestonePersistenceCommitGuards,
  verifyMilestonePersistenceWorkerDenials,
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
import {
  createDisclosureCheck,
  readFixtureSecrets,
  observeBrowserDisclosure,
  scanBrowserAssets,
} from "./disclosure.mjs";

import { engagementStorageTables, verifyEngagementStoragePrivileges,
  verifyUpdateEngagementStorage, verifyRestoredEngagementStorage } from "./update-engagement-storage.mjs";
const env = process.env;
import { updateCaptureTables, verifyUpdateCapturePrivileges, assertUpdateCaptureRestoreProjection } from "./update-capture-storage.mjs";
import { seedReassessmentRecovery, verifyRestoredReassessments } from "./ingestion-reassessment.mjs";
import { checkCustomerReplyProviders } from "./customer-reply-provider.mjs";
const projectUpdateTables = [
  "IngestionProjectReassessment",
  "ProjectUpdatePolicy",
  "ProjectUpdatePolicyRevision",
  "ProjectUpdateAssessment",
  "ProjectUpdateObligation",
  "ProjectUpdatePreview",
];
const csvComparisonTables=["IngestionCsvHead","IngestionCsvContext"];
const scheduleHealthPolicyTables = ["ScheduleHealthPolicyRevision"];
const profile = env.PDAA_CUSTOMER_PROFILE;
assert(["bundled", "external"].includes(profile));
const reportApprovers = { bundled: "synthetic-delivery-report-pm", external: "synthetic-programme-report-pm" };
const configurationVariant = {
  ...(profile === "bundled"
    ? { sourceSystem: "Delivery tracker", mappingPrefix: "delivery-", forecastLabel: "Forecast update",
      freshnessSeconds: 1, escalationDays: 0, overdueDays: 1 }
    : { sourceSystem: "Programme tracker", mappingPrefix: "programme-", forecastLabel: "Finish outlook",
      freshnessSeconds: 2, escalationDays: 3, overdueDays: 4 }),
  reportApprover: reportApprovers[profile],
  reportAuthor: "synthetic-configuration-report-leader",
};
assert.equal(env.PDAA_ACCEPTANCE, "customer-composition");
assert.equal(env.NODE_ENV, "production");
assert.equal(env.DEPLOYMENT_MODE, "customer");
assert.equal(env.DATA_MODE, "customer");
assert.equal(env.CUSTOMER_ID, "10000000-0000-4000-8000-000000000002");
assert.equal(env.CUSTOMER_NAME, "Controlled customer installation");
assert.equal(env.PDAA_DB_NAME, "pdaa");
assert.equal(
  env.PDAA_DB_HOST,
  profile === "bundled" ? "database" : "external-database",
);
assert.match(env.PDAA_ACCEPTANCE_RUN_ID, /^pdaa-acceptance-\d+-[a-f0-9]{8}$/);
assert.equal(
  env.PDAA_ARTIFACT_DIR,
  `/workspace/artifacts/${env.PDAA_ACCEPTANCE_RUN_ID}/customer-${profile}`,
);
assert.equal(secret("customer-ready"), "isolated customer composition\n");
const output = env.PDAA_ARTIFACT_DIR;
const phase = process.argv[2];
assert(
  [
    "installed",
    "before-upgrade",
    "failed-upgrade",
    "restore-target",
    "after-upgrade",
    "restored",
  ].includes(phase),
);
const connection = loadDatabaseConfig(env).database;
const db = new Pool({
  ...connection,
  connectionTimeoutMillis: 5000,
  query_timeout: 10000,
});
const base = "https://web:8443";
const projectId = "30000000-0000-4000-8000-000000000003";
const save = (file, value) =>
  writeFileSync(`${output}/${file}.json`, JSON.stringify(value, null, 2));
const read = (file) =>
  JSON.parse(readFileSync(`${output}/${file}.json`, "utf8"));
function expectedBackupState() {
  const baseline = read("backup-state");
  if (profile !== "bundled") return baseline;
  // Remapping verifies one additional sign-in before the actual backup.
  const { identity } = read("identity-input");
  assert.equal(identity.runId, env.PDAA_ACCEPTANCE_RUN_ID);
  assert.equal(identity.profile, profile);
  const { signInAudit } = validateRemappingReceipt(read("identity-remapping"), identity);
  return includeSignInAuditInBackup(baseline, signInAudit);
}
async function projection(pool) {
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
    ...projectUpdateTables,
    ...csvComparisonTables,
    "IngestionXlsxHead",
    "IngestionXlsxContext",
    ...scheduleHealthPolicyTables,
    ...engagementStorageTables,
    ...updateCaptureTables,
  ])
    result[table] = (
      await pool.query(`SELECT * FROM "${table}" t ORDER BY ${csvComparisonTables.includes(table) ? 'to_jsonb(t)::text COLLATE "C"' : '1'}`)
    ).rows;
  const { rows: accessOperationIndexes } = await pool.query(`
    SELECT c.relname AS name, pg_get_indexdef(i.indexrelid) AS definition,
           i.indisvalid AS valid, i.indisready AS ready
    FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
    WHERE i.indrelid='public."AuditEvent"'::regclass
      AND c.relname IN ('AuditEvent_access_operation_page_idx', 'AuditEvent_access_operation_actor_page_idx')
    ORDER BY c.relname COLLATE "C"`);
  assert.equal(accessOperationIndexes.length, 2);
  assert(accessOperationIndexes.every((index) => index.valid && index.ready));
  result.accessOperationIndexes = accessOperationIndexes;
  return JSON.parse(JSON.stringify(result));
}

async function verifyConfiguredReportRouting(projectId) {
  const runtime = createDatabase(loadDatabaseConfig({
    ...env, PDAA_DB_USER: "pdaa_api", PDAA_DB_PASSWORD_FILE: "/run/secrets/api-password",
  }).database);
  try {
    const reports = new DatabaseProjectUpdateRepository(runtime);
    const leader = { customerId: env.CUSTOMER_ID, subject: configurationVariant.reportAuthor, roles: ["leadership"] };
    const manager = { customerId: env.CUSTOMER_ID, subject: configurationVariant.reportApprover, roles: ["project_manager"] };
    const draft = await reports.projectManagementDraft(leader, projectId);
    const saved = await reports.saveProjectManagementSnapshot(leader, projectId, draft, randomUUID());
    const submitted = await reports.requestProjectReportApproval(leader, projectId, saved.snapshotId, randomUUID());
    const review = await reports.projectReportForManager(manager, projectId, saved.snapshotId);
    assert.equal(review.snapshotId, saved.snapshotId);
    assert.equal(review.approval.state, "PENDING");
    assert.equal(review.approval.requestId, submitted.approval.requestId);
    const other = reportApprovers[profile === "bundled" ? "external" : "bundled"];
    await assert.rejects(reports.projectReportForManager({ ...manager, subject: other }, projectId, saved.snapshotId), { code: "DENIED" });
    return { approver: manager.subject, snapshotId: saved.snapshotId, requestId: review.approval.requestId };
  } finally {
    await runtime.$disconnect();
  }
}
// Complete immutable/canonical controls; exclude only unrelated live worker clocks.
async function csvCanonicalSnapshot(pool) {
  const rows = {};
  for (const table of csvCanonicalTables)
    rows[table] = (await pool.query(`SELECT to_jsonb(t) AS row FROM public."${table}" t ORDER BY to_jsonb(t)::text COLLATE "C"`)).rows.map(({ row }) => row);
  return rows;
}
const csvBinding = { customerId: env.CUSTOMER_ID, projectId, profile, runId: env.PDAA_ACCEPTANCE_RUN_ID };
async function ready(after = 0) {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(base + "/api/health/ready", {
        signal: AbortSignal.timeout(4000),
      });
      await response.arrayBuffer();
      assert.equal(response.status, 200);
      const heartbeat = (
        await db.query(
          'SELECT "occurredAt" FROM "ServiceHeartbeat" WHERE id=\'worker\'',
        )
      ).rows[0];
      if (
        heartbeat &&
        heartbeat.occurredAt.getTime() > after &&
        Date.now() - heartbeat.occurredAt.getTime() < 90000
      )
        return;
    } catch {
      /* Retry only within this isolated startup deadline. */
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(
    "Customer composition readiness or fresh worker progress missing",
  );
}
async function browserCheck(afterUpgrade) {
  const disclosure = createDisclosureCheck(readFixtureSecrets("/run/secrets"));
  const nss = env.HOME + "/.pki/nssdb";
  mkdirSync(nss, { recursive: true });
  execFileSync("certutil", ["-N", "-d", "sql:" + nss, "--empty-password"], {
    stdio: "pipe",
  });
  execFileSync(
    "certutil",
    [
      "-A",
      "-d",
      "sql:" + nss,
      "-n",
      "pdaa-customer-fixture",
      "-t",
      "C,,",
      "-i",
      "/run/secrets/ca.crt",
    ],
    { stdio: "pipe" },
  );
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  try {
    console.log("Browser toolchain: " + JSON.stringify(verifyBrowserToolchain(browser)));
    async function login(
      name,
      path = "/",
      readyKind = path === "/" ? "projects" : "assessment",
      responseSuffix = null,
    ) {
      const context = await browser.newContext();
      const capture = await observeBrowserDisclosure(
        context,
        base,
        disclosure,
        "https://identity-ingress:8443",
      );
      const page = await capture.newPage();
      // Observe the original saved-link response before navigation. Never issue
      // a substitute GET to manufacture the browser's proof observation.
      const initialResponse = responseSuffix
        ? page.waitForResponse(
            (response) =>
              response.url().endsWith(responseSuffix) &&
              response.request().method() === "GET",
            { timeout: 90_000 },
          )
        : null;
      // Navigation can fail before the awaited response; preserve that failure
      // without an unhandled rejection while the owning browser is cleaned up.
      initialResponse?.catch(() => {});
      await page.goto(base + path);
      await capture.settle(page);
      await page
        .getByRole("button", { name: "Sign in with your organization" })
        .click();
      await page.locator("#username").waitFor();
      assert.equal(new URL(page.url()).origin, "https://identity-ingress:8443");
      await page.locator("#username").fill(name);
      await page.locator("#password").fill(secret("login-password"));
      await capture.settle(page);
      const tokenResponse = page.waitForResponse(
        (response) =>
          response.url() ===
            "https://identity-ingress:8443/identity/realms/pdaa/protocol/openid-connect/token" &&
          response.request().method() === "POST",
      );
      // Leaving the PMO project list cancels its portfolio query. Observe the
      // original home response before handing the page to a workflow.
      const portfolioResponse = name === "pmo-atlas" && readyKind === "projects"
        ? page.waitForResponse((response) =>
          response.url() === base + "/api/pmo/portfolio-update-freshness" &&
          response.request().method() === "GET")
        : null;
      portfolioResponse?.catch(() => {});
      await page.locator("#kc-login").click();
      const token = (await (await tokenResponse).json()).access_token;
      assert.equal(typeof token, "string");
      if (readyKind === "projects")
        await page.getByRole("heading", { name: "Your projects" }).waitFor();
      else if (readyKind === "assessment")
        await page
          .getByRole("region", { name: "Saved assessment", exact: true })
          .waitFor();
      else if (readyKind === "reconciliation")
        await page
          .getByRole("region", {
            name: "PM reconciliation request",
            exact: true,
          })
          .waitFor();
      else if (readyKind === "scalar-reconciliation")
        await page
          .getByRole("region", {
            name: "PM scalar reconciliation request",
            exact: true,
          })
          .waitFor();
      else throw new Error("Unknown customer browser readiness kind");
      if (portfolioResponse) {
        assert.equal((await portfolioResponse).status(), 200);
        await capture.settle(page);
      }
      return {
        context,
        page,
        capture,
        token,
        disclosure,
        initialResponse: initialResponse ? await initialResponse : null,
      };
    }
    const evidenceFixture = afterUpgrade
      ? read("evidence-workflow-fixture")
      : null;
    const savedViewer = afterUpgrade
      ? await openSavedEvidence({
          login,
          base,
          projectId,
          original: evidenceFixture.original,
        })
      : null;
    let reconciliationFixture = afterUpgrade
      ? read("milestone-reconciliation-workflow-fixture")
      : null;
    const savedReconciliation = afterUpgrade
      ? await openSavedMilestoneReconciliation({
          login,
          base,
          fixture: reconciliationFixture,
          output,
        })
      : null;
    let reconciliationReceipt;
    let scalarFixture = afterUpgrade
      ? read("scalar-reconciliation-workflow-fixture")
      : null;
    const savedScalar = afterUpgrade
      ? await openSavedScalarReconciliation({
          login,
          base,
          fixture: scalarFixture,
          output,
        })
      : null;
    let scalarReceipt;
    let persistence;
    let csvFixture;
    let csvComparison;
    const operator = await login("operator");
    await operator.page
      .getByText("No projects are shared with this account")
      .waitFor();
    await operator.page
      .getByRole("button", { name: /Platform & access/ })
      .click();
    if (profile === "bundled" && !afterUpgrade) {
      const checkedProviders = await checkCustomerReplyProviders(operator.page, base);
      save("reply-provider-selection", {
        profile, runId: env.PDAA_ACCEPTANCE_RUN_ID, checkedProviders, off: true,
      });
    }
    await operator.page.getByLabel("Account subject").fill("pm-atlas");
    await operator.page
      .getByLabel("Role", { exact: true })
      .selectOption("project_manager");
    await operator.page.getByLabel("Scope identifier").fill(projectId);
    await operator.page
      .getByRole("button", {
        name: afterUpgrade ? "Revoke access" : "Grant access",
      })
      .click();
    await operator.page
      .getByRole("status")
      .filter({ hasText: afterUpgrade ? "Revoke operation recorded" : "Grant operation recorded" })
      .waitFor();
    await operator.page.getByRole("button", { name: "Search operation history" }).click();
    const action = afterUpgrade ? "access.revoked" : "access.granted";
    const recordedMinute = (dayOffset) => new Date(Date.now() + dayOffset * 86_400_000).toISOString().slice(0, 16);
    await operator.page.getByLabel("Action", { exact: true }).selectOption(action);
    await operator.page.getByLabel("From (recorded time)").fill(recordedMinute(-1));
    await operator.page.getByLabel("Before (recorded time)").fill(recordedMinute(1));
    const accessSearch = operator.page.waitForResponse((response) =>
      response.request().method() === "POST" && new URL(response.url()).pathname === "/api/access-operations/search");
    await operator.page.getByRole("button", { name: "Search operations" }).click();
    const accessPage = await accessSearch;
    assert.equal(accessPage.status(), 200);
    assert.equal(accessPage.headers()["cache-control"], "no-store");
    assert.equal(new URL(accessPage.url()).search, "");
    const { entries } = await accessPage.json();
    assert(entries.length > 0 && entries.every((entry) => entry.event === action));
    await operator.page.locator(".audit-list").getByText(
      afterUpgrade ? "Revoke operation recorded" : "Grant operation recorded", { exact: true }).first().waitFor();
    await operator.page.getByRole("button", { name: "Show recent operations" }).click();
    if (afterUpgrade) {
      await verifyEvidenceProjectRevocation({
        session: savedViewer,
        base,
        projectId,
        original: evidenceFixture.original,
      });
      persistence = read("project-fact-persistence");
      persistence.evidenceWorkflow = {
        ...evidenceFixture.receipt,
        status: "passed",
        savedLinkAfterRecreation: true,
        projectRevocationDenied: true,
      };
      reconciliationReceipt =
        await verifyMilestoneReconciliationProjectWithdrawal({
          operator,
          saved: savedReconciliation,
          base,
          fixture: reconciliationFixture,
          output,
        });
      scalarReceipt = await verifyScalarProjectWithdrawal({
        saved: savedScalar,
        base,
        fixture: scalarFixture,
        withdrawal: reconciliationReceipt.projectScopeWithdrawal,
        output,
      });
    } else {
      await operator.page.getByLabel("Account subject").fill("pmo-atlas");
      await operator.page
        .getByLabel("Role", { exact: true })
        .selectOption("pmo_admin");
      await operator.page
        .getByRole("button", { name: "Grant access", exact: true })
        .click();
      await operator.page
        .getByRole("status")
        .filter({ hasText: "Grant operation recorded" })
        .waitFor();
    }
    await closeCustomerBrowserSession(operator, base);
    const pm = await login("pm-atlas");
    if (afterUpgrade)
      await pm.page
        .getByText("No projects are shared with this account")
        .waitFor();
    else
      await pm.page
        .getByRole("button", { name: /Customer installation fixture/ })
        .waitFor();
    await closeCustomerBrowserSession(pm, base);
    if (!afterUpgrade) {
      save(
        "evidence-workflow-fixture",
        await exerciseEvidenceWorkflow({ login, base, projectId, output }),
      );
      reconciliationFixture = await exerciseMilestoneReconciliationWorkflow({
        login,
        base,
        portfolioId: "20000000-0000-4000-8000-000000000003",
        customerId: env.CUSTOMER_ID,
        output,
      });
      scalarFixture = await exerciseScalarReconciliationWorkflow({
        login,
        base,
        canonicalFixture: reconciliationFixture,
        output,
        profile,
        runId: env.PDAA_ACCEPTANCE_RUN_ID,
      });
    }
    if (afterUpgrade) {
      csvFixture = read("csv-import-workflow-fixture");
      csvFixture.afterRecreation = await replayCsvImportAfterRecreation({ login, base, pool: db, fixture: csvFixture, canonicalSnapshot: csvCanonicalSnapshot });
      csvComparison=read("csv-comparison-workflow-fixture");
      csvComparison.afterRecreation=await replayCsvComparisonAfterRecreation({login,base,pool:db,fixture:csvComparison,canonicalSnapshot:csvCanonicalSnapshot});
    } else {
      csvFixture = await exerciseCsvImportWorkflow({ login, base, pool: db, binding: csvBinding, output, canonicalSnapshot: csvCanonicalSnapshot });
      csvFixture.retentionSetup = read("csv-retention-setup");
      csvComparison=await exerciseCsvComparisonWorkflow({login,base,pool:db,binding:csvBinding,movedProjectId:reconciliationFixture.projectId,
        canonicalSnapshot:csvCanonicalSnapshot,output});
      const pmo = await login("pmo-atlas");
      let pmoBrowser;
      try {
        const receipt = await exerciseDeliveryConcernWorkflow({
          portfolioId: "20000000-0000-4000-8000-000000000003",
          screenshot: `${output}/golden-002-delivery-concern.png`,
          configurationVariant,
          async api(path, method = "GET", data) {
            const response = await pmo.context.request.fetch(base + "/api" + path, {
              method,
              headers: { Authorization: "Bearer " + pmo.token },
              ...(data === undefined ? {} : { data }),
            });
            pmo.disclosure.add("evidence-api-headers", JSON.stringify(response.headersArray()));
            pmo.disclosure.add("evidence-api-bodies", await response.text());
            return response;
          },
          async openProject(name) {
            pmoBrowser = await login("pmo-atlas");
            await pmoBrowser.page.getByRole("button", { name: new RegExp(name) }).click();
            return pmoBrowser.page;
          },
        });
        save("golden-002-delivery-concern", {
          ...receipt, storageHash: await deliveryConcernStorageHash(db, env.CUSTOMER_ID, receipt),
          status: "passed", restoreVerified: false,
        });
        save("customer-configuration-variant", {
          ...receipt.configuration, report: await verifyConfiguredReportRouting(receipt.projectId),
        });
      } finally {
        if (pmoBrowser) await closeCustomerBrowserSession(pmoBrowser, base);
        await closeCustomerBrowserSession(pmo, base);
      }
    }
    await scanBrowserAssets(base, disclosure);
    save("disclosure-" + phase, {
      status: "passed",
      channels: disclosure.verify([
        "browser-response-headers",
        "browser-response-bodies",
        "browser-dom",
        "browser-storage",
        "assets",
        "asset-headers",
        "evidence-api-headers",
        "evidence-api-bodies",
        "reconciliation-api-headers",
        "reconciliation-api-bodies",
        "csv-api-headers",
        "csv-api-bodies",
      ]),
    });
    save("csv-import-workflow-fixture", csvFixture);
    save("csv-comparison-workflow-fixture",csvComparison);
    // Retain response bytes only after the independent disclosure recorder has
    // drained original browser responses and checked the full fixture secret set.
    if (afterUpgrade) {
      persistence.milestoneReconciliationWorkflow = reconciliationReceipt;
      persistence.scalarReconciliationWorkflow = scalarReceipt;
      save("project-fact-persistence", persistence);
    } else {
      save("milestone-reconciliation-workflow-fixture", reconciliationFixture);
      save("scalar-reconciliation-workflow-fixture", scalarFixture);
    }
  } finally {
    await browser.close();
  }
}
try {
  mkdirSync(output, { recursive: true });
  if (phase === "installed") {
    await ready();
    await waitForIdentityProvider(
      "https://identity-ingress:8443/identity/realms/pdaa",
    );
    assert.equal(
      (await db.query("SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()"))
        .rows[0].ssl,
      true,
    );
    assert.equal(
      (
        await db.query(
          "SELECT extversion FROM pg_extension WHERE extname='vector'",
        )
      ).rowCount,
      1,
    );
    const state = await projection(db);
    assert.equal(state.Customer.length, 1);
    assert.equal(state.Customer[0].id, env.CUSTOMER_ID);
    assert.equal(state.Customer[0].name, env.CUSTOMER_NAME);
    assert.equal(state.ProjectUpdateIssuanceGate.length, 1);
    assert.equal(state.ProjectUpdateIssuanceGate[0].customerId, env.CUSTOMER_ID);
    assert.equal(state.ProjectUpdateIssuanceGate[0].issuanceEnabled, false);
    assert.equal(state.ProjectUpdateIssuanceGate[0].revision, 0);
    for (const table of [
      "Portfolio",
      "Project",
      "AccessGrant",
      "ConnectorCredential",
      "AuditEvent",
      ...projectFactTables,
      ...authorityTables,
      ...canonicalTables,
      ...milestonePersistenceTables,
      ...milestoneReconciliationTables,
      ...scalarReconciliationTables,
      ...projectUpdateTables,
      ...scheduleHealthPolicyTables,
    ...engagementStorageTables,
    ...updateCaptureTables.filter((table) => table !== "ProjectUpdateIssuanceGate"),
    ])
      assert.equal(
        state[table].length,
        0,
        "Customer install must not seed demonstration data",
      );
    const migrations = readMigrations(
      "/workspace/packages/data/prisma/migrations",
    );
    assert.equal(migrations.length, 56);
    assert.equal(migrations[48].name, "202612090002_ingestion_retention_windows");
    assert.equal(migrations[49].name, "202612090003_configuration_audit_actors");
    assert.equal(migrations[47].name, "202612090001_team_lead_escalation");
    assert.equal(migrations[46].name, "202612080002_health_retention_deadlines");
    assert.equal(migrations[45].name, "202612080001_access_operation_search_indexes");
    assert.equal(migrations[44].name, "202612070001_scoped_health_retention");
    assert.equal(migrations[43].name, "202612020002_scheduled_ingestion_retention");
    assert.equal(migrations[39].name, "202611230001_delivery_concern");
    assert.equal(migrations[40].name, "202611280001_scrum_master_role");
    assert.equal(migrations[41].name, "202611280002_canonical_work_item_capacity");
    assert.equal(migrations[42].name, "202612020001_team_lead_role");
    assert.equal(migrations[26].name, "202611150001_ingestion_retention_audit");
    assert.equal(migrations[23].name, "202610010001_update_capture_response");
    assert.equal(state._prisma_migrations.length, migrations.length);
    validateHistory(
      [...state._prisma_migrations].sort((a, b) =>
        a.migration_name.localeCompare(b.migration_name),
      ),
      migrations,
    );
    await verifyEngagementStoragePrivileges(db);
    await verifyProjectFactPrivileges(db);
    await verifyCanonicalPrivileges(db);
    await verifyMilestonePersistencePrivileges(db);
    await verifyMilestoneReconciliationPrivileges(db);
    await verifyScalarReconciliationPrivileges(db);
    const configResponse = await fetch(base + "/api/auth/config");
    assert.equal(configResponse.status, 200);
    const publicConfig = await configResponse.text();
    assert(
      publicConfig.includes(
        "https://identity-ingress:8443/identity/realms/pdaa",
      ),
    );
    for (const file of [
      "admin-password",
      "api-password",
      "worker-password",
      "migration-password",
      "backup-password",
      "backup-key",
      "encryption-key",
      "login-password",
    ])
      assert(
        !publicConfig.includes(secret(file)),
        "Customer configuration must not disclose secrets",
      );
    const identityRoute = await fetch(
      base + "/identity/realms/pdaa/.well-known/openid-configuration",
    );
    assert(
      !(await identityRoute.text()).includes('"issuer"'),
      "Customer ingress must not proxy the fixture identity provider",
    );
    const development = await fetch(base + "/api/auth/development", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"persona":"operator"}',
    });
    await development.arrayBuffer();
    assert.equal(development.status, 404);
    save("installed-state", state);
  } else if (phase === "before-upgrade") {
    const csvComparisonPrivileges=await verifyCsvComparisonPrivileges(db,undefined,{owner:"pdaa_migrate"});
    const xlsxReceiptCodec = await verifyXlsxReceiptCodec(db, { owner: "pdaa_migrate" });
    // Product provisioning was proved empty first. Only this guarded test introduces data.
    assert.deepEqual(await projection(db), read("installed-state"));
    await db.query('INSERT INTO "Portfolio" VALUES ($1,$2,$3)', [
      "20000000-0000-4000-8000-000000000003",
      env.CUSTOMER_ID,
      "Controlled fixture",
    ]);
    await db.query(
      'INSERT INTO "Project" (id,"customerId","portfolioId",code,name,description,"reportedStatus") VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [
        projectId,
        env.CUSTOMER_ID,
        "20000000-0000-4000-8000-000000000003",
        "FIX",
        "Customer installation fixture",
        "Synthetic acceptance only",
        "GREEN",
      ],
    );
    // Explicit fixture prerequisite via the restricted API repository, not a UI onboarding claim.
    const csvRuntime = createDatabase(loadDatabaseConfig({ ...env, PDAA_DB_USER: "pdaa_api", PDAA_DB_PASSWORD_FILE: "/run/secrets/api-password" }).database);
    try {
      const repository = new DatabaseIngestionRepository(csvRuntime, new CredentialVault(Buffer.alloc(32, 52).toString("base64")));
      save("csv-retention-setup", await prepareCsvRetention(db, csvBinding, (actor) => repository.setRetention(actor, { retentionHours: 24 }, randomUUID())));
    } finally { await csvRuntime.$disconnect(); }
    await browserCheck(false);
    const state = await projection(db);
    assert.equal(state.AccessGrant.length, 6);
    assert(state.AuditEvent.length > 0);
    const fixture = await seedProjectFactHistory(
      db,
      loadDatabaseConfig({
        ...env,
        PDAA_DB_USER: "pdaa_api",
        PDAA_DB_PASSWORD_FILE: "/run/secrets/api-password",
      }).database,
      env.CUSTOMER_ID,
      projectId,
      "customer-" + profile,
    );
    await verifyImmutableProjectFacts(db);
    const authorityFixture = await seedAuthorityHistory(
      db,
      loadDatabaseConfig({
        ...env,
        PDAA_DB_USER: "pdaa_api",
        PDAA_DB_PASSWORD_FILE: "/run/secrets/api-password",
      }).database,
      env.CUSTOMER_ID,
      projectId,
      "customer-" + profile,
    );
    await verifyAuthorityPrivileges(db);
    await verifyAuthorityImmutable(db);
    const canonicalFixture = await seedCanonicalHistory(
      db,
      loadDatabaseConfig({
        ...env,
        PDAA_DB_USER: "pdaa_api",
        PDAA_DB_PASSWORD_FILE: "/run/secrets/api-password",
      }).database,
      env.CUSTOMER_ID,
      projectId,
      "customer-" + profile,
    );
    await verifyCanonicalPrivileges(db);
    await verifyCanonicalImmutable(db);
    await verifyCanonicalIntegrity(db);
    const milestonePersistenceFixture = await seedMilestonePersistence(
      db,
      loadDatabaseConfig({
        ...env,
        PDAA_DB_USER: "pdaa_api",
        PDAA_DB_PASSWORD_FILE: "/run/secrets/api-password",
      }).database,
      env.CUSTOMER_ID,
      canonicalFixture.projectId,
      "customer-" + profile,
      { reserveForRestore: true },
    );
    await verifyMilestonePersistencePrivileges(db);
    await verifyMilestonePersistenceImmutable(db);
    await verifyMilestonePersistenceIntegrity(db);
    const milestoneReconciliationFixture = await seedMilestoneReconciliation(
      db,
      loadDatabaseConfig({
        ...env,
        PDAA_DB_USER: "pdaa_api",
        PDAA_DB_PASSWORD_FILE: "/run/secrets/api-password",
      }).database,
      env.CUSTOMER_ID,
      canonicalFixture.projectId,
      "customer-reconciliation-" + profile,
      { reserveForRestore: true },
    );
    await verifyMilestoneReconciliationPrivileges(db);
    await verifyMilestoneReconciliationImmutable(db);
    await verifyMilestoneReconciliationIntegrity(db);
    const scalarReconciliationFixture = await seedScalarReconciliation(
      db,
      loadDatabaseConfig({
        ...env,
        PDAA_DB_USER: "pdaa_api",
        PDAA_DB_PASSWORD_FILE: "/run/secrets/api-password",
      }).database,
      env.CUSTOMER_ID,
      canonicalFixture.projectId,
      "customer-scalar-" + profile,
    );
    await verifyScalarReconciliationPrivileges(db);
    await verifyScalarReconciliationIntegrity(db);
    const scalarRuntime = loadDatabaseConfig({
      ...env,
      PDAA_DB_USER: "pdaa_api",
      PDAA_DB_PASSWORD_FILE: "/run/secrets/api-password",
    }).database;
    const scalarCommandRaces = await verifyScalarCommandRaces(
      db,
      scalarRuntime,
      env.CUSTOMER_ID,
      canonicalFixture.projectId,
    );
    const scalarBoundaries = await verifyScalarBoundaries(
      db,
      scalarRuntime,
      env.CUSTOMER_ID,
      canonicalFixture.projectId,
    );
    const scalarCommitGuards = await verifyScalarCommitGuards(
      db,
      scalarRuntime,
      env.CUSTOMER_ID,
      canonicalFixture.projectId,
    );
    const scalarSeals = await verifyScalarSeals(
      db,
      scalarRuntime,
      env.CUSTOMER_ID,
      canonicalFixture.projectId,
    );
    const scalarAccessRaces = await verifyScalarAccessRaces(
      db,
      scalarRuntime,
      env.CUSTOMER_ID,
      canonicalFixture.projectId,
    );
    const scalarVersionBoundary = await verifyScalarVersionBoundary(
      db,
      scalarRuntime,
      env.CUSTOMER_ID,
      canonicalFixture.projectId,
    );
    const scalarConflictPrefix = await verifyScalarConflictPrefix(
      db,
      scalarRuntime,
      env.CUSTOMER_ID,
      canonicalFixture.projectId,
    );
    const scalarIdentityVectors = await verifyScalarIdentityVectors(
      db,
      scalarRuntime,
      env.CUSTOMER_ID,
      canonicalFixture.projectId,
    );
    const scalarTemporalVectors = await verifyScalarTemporalVectors(
      db,
      scalarRuntime,
      env.CUSTOMER_ID,
      canonicalFixture.projectId,
    );
    const scalarOwner = createDatabase(connection);
    try {
      await verifyScalarReconciliationImmutable(scalarOwner);
    } finally {
      await scalarOwner.$disconnect();
    }
    const engagementStorage = await verifyUpdateEngagementStorage(connection);
    const ingestionReassessment = await seedReassessmentRecovery(db, scalarRuntime, env.CUSTOMER_ID);
    save("project-fact-persistence", {
      engagementStorage,
      ingestionReassessment,
      status: "awaiting-restore",
      workerRuntimeDenied: await verifyWorkerFactDenials(
        loadDatabaseConfig({
          ...env,
          PDAA_DB_USER: "pdaa_worker",
          PDAA_DB_PASSWORD_FILE: "/run/secrets/worker-password",
        }).database,
      ),
      fixture,
      authorityFixture,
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
      evidenceWorkflow: read("evidence-workflow-fixture").receipt,
      scalarReconciliationWorkflow: read(
        "scalar-reconciliation-workflow-fixture",
      ).receipt,
      milestoneReconciliationWorkflow: read(
        "milestone-reconciliation-workflow-fixture",
      ).receipt,
      canonicalTables,
      raidReopenTables: ["RaidReopenReceipt"],
      blockerAgeThresholdTables: ["BlockerAgeThresholdPolicy"],
      scheduleHealthPolicyTables,
      milestonePersistenceTables,
      milestoneReconciliationTables,
      scalarReconciliationTables,
      businessTableCount: 94,
      csvComparisonTables,
      csvComparisonPrivileges,
      xlsxReceiptCodec,
      engagementStorageTables,
      migrationCount: state._prisma_migrations.length,
      scalarReconciliationWorkerDenied:
        await verifyScalarReconciliationWorkerDenials(
          loadDatabaseConfig({
            ...env,
            PDAA_DB_USER: "pdaa_worker",
            PDAA_DB_PASSWORD_FILE: "/run/secrets/worker-password",
          }).database,
        ),
      milestoneReconciliationWorkerDenied:
        await verifyMilestoneReconciliationWorkerDenials(
          loadDatabaseConfig({
            ...env,
            PDAA_DB_USER: "pdaa_worker",
            PDAA_DB_PASSWORD_FILE: "/run/secrets/worker-password",
          }).database,
        ),
      milestonePersistenceWorkerDenied:
        await verifyMilestonePersistenceWorkerDenials(
          loadDatabaseConfig({
            ...env,
            PDAA_DB_USER: "pdaa_worker",
            PDAA_DB_PASSWORD_FILE: "/run/secrets/worker-password",
          }).database,
        ),
      canonicalWorkerDenied: await verifyCanonicalWorkerDenials(
        loadDatabaseConfig({
          ...env,
          PDAA_DB_USER: "pdaa_worker",
          PDAA_DB_PASSWORD_FILE: "/run/secrets/worker-password",
        }).database,
      ),
      authorityWorkerDenied: await verifyAuthorityWorkerDenials(
        loadDatabaseConfig({
          ...env,
          PDAA_DB_USER: "pdaa_worker",
          PDAA_DB_PASSWORD_FILE: "/run/secrets/worker-password",
        }).database,
      ),
      beforeBackupWorker: await workerCheckpoint(db),
    });
    // Retention may legitimately advance during later recovery fixture preparation.
    const csvFixture = read("csv-import-workflow-fixture");
    csvFixture.storageBeforeBackup = await snapshotCsvBeforeBackup(db, csvFixture);
    save("csv-import-workflow-fixture", csvFixture);
    const csvComparison=read("csv-comparison-workflow-fixture");
    csvComparison.storageBeforeBackup=await snapshotCsvComparisonBeforeBackup(db,csvComparison);
    save("csv-comparison-workflow-fixture",csvComparison);
    const backupState = await projection(db);
    if (profile === "bundled") {
      const checks = backupState.AuditEvent.filter((row) =>
        row.event === "ai.reply_provider.check_started" || row.event === "ai.reply_provider.checked");
      assert.equal(checks.length, 4);
      for (const row of checks)
        assert.equal(row.aiExpiresAt, new Date(Date.parse(row.occurredAt) + 86_400_000).toISOString());
    }
    save("backup-state", backupState);
  } else if (phase === "failed-upgrade") {
    const { rows: [probe] } = await db.query(
      "SELECT to_regclass('public.pdaa_acceptance_failed_migration') AS relation",
    );
    assert.equal(probe.relation, null, "Failed migration must roll back its table");
    assert.deepEqual(await projection(db), expectedBackupState(),
      "Failed migration must preserve the original data and migration history");
  } else if (phase === "after-upgrade") {
    // This phase starts after recreation; an old worker heartbeat cannot satisfy it.
    await ready(Date.now());
    const expected = expectedBackupState();
    assert.deepEqual(
      await projection(db),
      expected,
      "Current-release upgrade must preserve data, grants, audit and migration history",
    );
    await verifyCanonicalPrivileges(db);
    await verifyCanonicalIntegrity(db);
    await verifyMilestonePersistencePrivileges(db);
    await verifyMilestonePersistenceIntegrity(db);
    await verifyMilestoneReconciliationPrivileges(db);
    await verifyMilestoneReconciliationIntegrity(db);
    await verifyScalarReconciliationPrivileges(db);
    await verifyScalarReconciliationIntegrity(db);
    await browserCheck(true);
    await verifyEngagementStoragePrivileges(db);
    await verifyProjectFactPrivileges(db);
    const state = await projection(db);
    assert(state.AuditEvent.length > expected.AuditEvent.length);
    save("source-state", state);
  } else if (phase === "restore-target") {
    await db.query("CREATE DATABASE pdaa_restore TEMPLATE template0");
  } else if (phase === "restored") {
    const restored = new Pool({
      ...connection,
      database: "pdaa_restore",
      connectionTimeoutMillis: 5000,
    });
    try {
      assertUpdateCaptureRestoreProjection(await projection(restored), expectedBackupState());
      const deliveryConcern = read("golden-002-delivery-concern");
      assert.equal(await deliveryConcernStorageHash(restored, env.CUSTOMER_ID, deliveryConcern), deliveryConcern.storageHash);
      save("golden-002-delivery-concern", { ...deliveryConcern, restoreVerified: true });
      const csvFixture = read("csv-import-workflow-fixture");
      csvFixture.restored = await verifyRestoredCsvImport(restored, csvFixture);
      const csvComparisonPrivileges=await verifyCsvComparisonPrivileges(restored,undefined,{owner:"pdaa_migrate"});
      const xlsxReceiptCodec = await verifyXlsxReceiptCodec(restored, { owner: "pdaa_migrate" });
      const xlsxGenesisPrivileges = await verifyXlsxGenesisPrivileges(restored,
        ["pdaa_api","pdaa_worker","pdaa_backup"], { owner:"pdaa_migrate", backupRead:true });
      const xlsxRetryPrivileges = await verifyXlsxRetryPrivileges(restored, ["pdaa_api","pdaa_worker","pdaa_backup"],
        {owner:"pdaa_migrate",apiExecute:true});
      const xlsxWriterPrivileges = await verifyXlsxWriterPrivileges(restored, ["pdaa_api","pdaa_worker","pdaa_backup"],
        {owner:"pdaa_migrate",apiExecute:true});
      save("csv-import-workflow-fixture", csvFixture);
      const csvComparison=read("csv-comparison-workflow-fixture");
      csvComparison.restored=await verifyRestoredCsvComparison(restored,csvComparison);
      save("csv-comparison-workflow-fixture",csvComparison);
      await verifyUpdateCapturePrivileges(restored);
      await verifyEngagementStoragePrivileges(restored);
      await verifyProjectFactPrivileges(restored);
      await verifyImmutableProjectFacts(restored);
      await verifyAuthorityPrivileges(restored);
      await verifyAuthorityIntegrity(restored);
      await verifyAuthorityImmutable(restored);
      const authorityCommitGuards =
        await verifyAssessmentCommitGuards(restored);
      await verifyCanonicalPrivileges(restored);
      await verifyCanonicalIntegrity(restored);
      await verifyCanonicalImmutable(restored);
      await verifyMilestonePersistencePrivileges(restored);
      await verifyMilestonePersistenceIntegrity(restored);
      await verifyMilestonePersistenceImmutable(restored);
      const canonicalCommitGuards = await verifyCanonicalCommitGuards(restored);
      const milestonePersistenceCommitGuards =
        await verifyMilestonePersistenceCommitGuards(restored, {
          assessmentId: read("project-fact-persistence")
            .milestonePersistenceFixture.assessmentId,
        });
      milestonePersistenceCommitGuards.bindingBirthGuards =
        await verifyStateBindingBirthGuards(
          restored,
          read("project-fact-persistence").milestonePersistenceFixture
            .restoreBindingBirthProbe,
        );
      assert.equal(
        (
          await restored.query(
            "SELECT has_database_privilege('pdaa_api',current_database(),'CONNECT') AS api,has_database_privilege('pdaa_worker',current_database(),'CONNECT') AS worker",
          )
        ).rows[0].api,
        false,
      );
      assert.equal(
        (
          await restored.query(
            "SELECT has_database_privilege('pdaa_worker',current_database(),'CONNECT') AS allowed",
          )
        ).rows[0].allowed,
        false,
      );
      const receipt = read("project-fact-persistence");
      await verifyMilestoneReconciliationPrivileges(restored);
      await verifyMilestoneReconciliationIntegrity(restored);
      await verifyMilestoneReconciliationImmutable(restored);
      const milestoneReconciliationCommitGuards =
        await runMilestoneReconciliationCommitProbes(
          { ...connection, database: "pdaa_restore" },
          receipt.milestoneReconciliationFixture.restoreProbes,
        );
      await verifyMilestoneReconciliationIntegrity(restored);
      const restoredEngagementDb = createDatabase({ ...connection, database: "pdaa_restore" });
      try {
        await verifyRestoredEngagementStorage(restoredEngagementDb, receipt.engagementStorage);
        const outbound = new DatabaseOutboundShadow(restoredEngagementDb, env.CUSTOMER_ID);
        assert.deepEqual(await outbound.read(), { global: false, connectors: [], actions: [], revision: 0 });
        await restoredEngagementDb.$transaction(async (tx) => {
          for (const action of ["jira-comment", "update-notification"])
            assert.equal(await outbound.blocks(tx, env.CUSTOMER_ID, projectId, action), true);
        });
      } finally { await restoredEngagementDb.$disconnect(); }
      receipt.restore = {
        csvComparisonPrivileges,
        xlsxReceiptCodec,
        xlsxGenesisPrivileges,
        xlsxRetryPrivileges,
        xlsxWriterPrivileges,
        ingestionReassessment: await verifyRestoredReassessments(restored, receipt.ingestionReassessment),
        engagementStorageChecked: true,
        engagementSourceSatisfactionChecked: true,
        scalarReconciliationOriginalProof: await (async () => {
          await verifyScalarReconciliationPrivileges(restored);
          await verifyScalarReconciliationIntegrity(restored);
          const restoredConnection = {
            ...connection,
            database: "pdaa_restore",
          };
          const scalarOwner = createDatabase(restoredConnection);
          try {
            await verifyScalarReconciliationImmutable(scalarOwner);
          } finally {
            await scalarOwner.$disconnect();
          }
          return verifyRestoredScalarReconciliation(
            restored,
            restoredConnection,
            receipt.scalarReconciliationFixture,
            "postgres",
          );
        })(),
        scalarReconciliationIntegrityChecked: true,
        scalarReconciliationImmutableChecked: true,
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
        workerCheckpoint: await verifyRestoredWorker(
          db,
          restored,
          receipt.beforeBackupWorker,
        ),
      };
      receipt.status = "passed";
      for (const role of ["pdaa_api", "pdaa_worker"])
        assert.equal(
          (
            await restored.query(
              "SELECT has_database_privilege($1,current_database(),'CONNECT') AS allowed",
              [role],
            )
          ).rows[0].allowed,
          false,
        );
      save("project-fact-persistence", receipt);
    } finally {
      await restored.end();
    }
    assert.deepEqual(
      await projection(db),
      read("source-state"),
      "Restore must preserve the running source",
    );
    await ready();
  }
  save(phase, {
    runId: env.PDAA_ACCEPTANCE_RUN_ID,
    profile,
    phase,
    status: "passed",
  });
  console.log(`PASS: customer ${profile} ${phase}`);
} finally {
  await db.end();
}
