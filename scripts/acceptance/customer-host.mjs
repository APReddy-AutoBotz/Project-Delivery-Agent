// DEP-001/002: run the actual customer deployment with additive test services.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { checkIdentityConfiguration } from "./customer-identity-host.mjs";
import { assertEvidenceWorkflowReceipt } from "./evidence-workflow-receipt.mjs";
import { assertCsvImportWorkflowReceipt } from "./csv-import-workflow-receipt.mjs";
import {assertCsvComparisonWorkflowReceipt} from "./csv-comparison-workflow-receipt.mjs";
import { assertMilestoneReconciliationWorkflowReceipt } from "./milestone-reconciliation-workflow-receipt.mjs";
import { assertScalarWorkflowReceipt } from "./scalar-reconciliation-workflow-receipt.mjs";
import { validateReconciliationCommitReceipt } from "./reconciliation-commit-receipt.mjs";
import { reportRestoreFailure } from "./restore-diagnostic.mjs";
import { assertReconciliationRacesReceipt } from "./reconciliation-races-receipt.mjs";
import { assertScalarRecoveryReceipt } from "./scalar-reconciliation-recovery-receipt.mjs";
import { assertScalarConcurrencyAndLoad } from "./scalar-command-races-receipt.mjs";
import {
  createHostDisclosure,
  scanExecutionLogs,
  rejectLoggedTokens,
} from "./disclosure.mjs";

export async function customerProfiles({
  docker,
  env,
  root,
  output,
  project,
  record,
}) {
  assert.match(project, /^pdaa-acceptance-\d+-[a-f0-9]{8}$/);
  const results = [];
  const previous = { ...env };
  try {
    for (const profile of ["bundled", "external"]) {
      const name = project + "-customer-" + profile;
      const fixture = resolve(root, "tmp", name);
      const evidence = join(output, "customer-" + profile);
      mkdirSync(fixture, { mode: 0o700 });
      // Prepare the disposable migration before the container takes ownership.
      const failureFixture = join(fixture, "failed-upgrade-migration");
      mkdirSync(failureFixture, { mode: 0o755 });
      writeFileSync(join(failureFixture, "migration.sql"),
        "CREATE TABLE pdaa_acceptance_failed_migration (id integer);\n" +
        "SELECT pdaa_acceptance_missing_migration_probe();\n", { mode: 0o644 });
      mkdirSync(evidence);
      const dbHost = profile === "bundled" ? "database" : "external-database";
      const settings = {
        CUSTOMER_ID: "10000000-0000-4000-8000-000000000002",
        CUSTOMER_NAME: "Controlled customer installation",
        APP_ORIGIN: "https://web:8443",
        PDAA_DB_HOST: dbHost,
        PDAA_DB_PORT: "5432",
        PDAA_DB_NAME: "pdaa",
        PDAA_ADMIN_USER: "postgres",
        PDAA_OPS_TARGET: `${dbHost}:5432/pdaa`,
        PDAA_SECRET_DIR: fixture.replaceAll("\\", "/"),
        PDAA_BACKUP_DIR: join(fixture, "backups").replaceAll("\\", "/"),
        PDAA_HTTPS_BIND: "127.0.0.1",
        PDAA_HTTPS_PORT: "0",
        PDAA_AI_AUDIT_RETENTION_HOURS: profile === "bundled" ? "24" : "",
        PDAA_IDENTITY_AUDIT_RETENTION_HOURS: "",
        OIDC_ISSUER: "https://identity-ingress:8443/identity/realms/pdaa",
        OIDC_JWKS_URI:
          "https://identity-ingress:8443/identity/realms/pdaa/protocol/openid-connect/certs",
        OIDC_CLIENT_ID: "pdaa-web",
        OIDC_AUDIENCE: "pdaa-api",
        OIDC_SCOPE: "openid pdaa.read",
        OIDC_GROUP_ROLE_MAP:
          '{"project-managers":["project_manager"],"operators":["system_admin"],"pmo-admins":["pmo_admin"]}',
      };
      if (profile === "bundled")
        settings.PDAA_REPLY_PROVIDER_DIR =
          join(fixture, "reply-providers").replaceAll("\\", "/");
      for (const target of ["api", "worker", "web", "operations", "database"])
        settings[`PDAA_${target.toUpperCase()}_IMAGE`] = record.images[target];
      const envFile = join(evidence, "customer.env");
      // Explicit file uses only generated nonsecret settings. Avoid shell interpolation.
      for (const value of Object.values(settings))
        assert(!/[\r\n']/.test(value));
      writeFileSync(
        envFile,
        Object.entries(settings)
          .map(([key, value]) => `${key}='${value}'`)
          .join("\n") + "\n",
      );
      // Compose gives the process environment precedence over the env file.
      // Remove these keys so this test actually exercises the operator's env file.
      for (const key of Object.keys(settings)) delete env[key];
      env.PDAA_CUSTOMER_PROFILE = profile;
      env.PDAA_ARTIFACT_DIR = `/workspace/artifacts/${project}/customer-${profile}`;
      const base = [
        "compose",
        "--env-file",
        envFile,
        "-p",
        name,
        "-f",
        "deploy/customer/compose.yaml",
      ];
      if (profile === "bundled")
        base.push("-f", "deploy/customer/bundled-database.yaml",
          "-f", "deploy/customer/reply-provider.yaml");
      const compose = (...args) => [
        ...base,
        "-f",
        "deploy/acceptance/customer-fixtures.yaml",
        "--profile",
        "test",
        "--profile",
        "operations",
        ...(profile === "external" ? ["--profile", "external"] : []),
        ...args,
      ];
      const run = (args, step, mode = "log") =>
        docker(args, `customer-${profile}-${step}`, mode);
      const service = (serviceName, command = [], patch = {}, runOptions = []) =>
        compose(
          "run",
          "--rm",
          "--no-deps",
          ...runOptions,
          ...Object.entries(patch).flatMap(([key, value]) => [
            "-e",
            `${key}=${value}`,
          ]),
          serviceName,
          ...command,
        );
      const check = (phase) => {
        const runOptions = profile === "bundled" && phase === "before-upgrade"
          ? ["--use-aliases"] : [];
        run(
          service("verify", ["node", "scripts/acceptance/customer.mjs", phase], {}, runOptions),
          phase,
          "inherit",
        );
        assert.deepEqual(
          JSON.parse(readFileSync(join(evidence, phase + ".json"), "utf8")),
          { runId: project, profile, phase, status: "passed" },
        );
      };
      const container = (serviceName) => {
        const id = run(
          compose("ps", "-a", "-q", serviceName),
          serviceName + "-id",
          "capture",
        );
        assert.match(id, /^[a-f0-9]{64}$/);
        const inspected = JSON.parse(
          run(["inspect", id], serviceName + "-inspect", "capture"),
        )[0];
        assert.equal(
          inspected.Config.Labels["com.docker.compose.project"],
          name,
        );
        assert.equal(
          inspected.Config.Labels["com.docker.compose.service"],
          serviceName,
        );
        return inspected;
      };
      let started = false;
      let failure;
      const productIds = {};
      try {
        console.log(`Testing shipped customer composition: ${profile}`);
        run(
          [
            "run",
            "--rm",
            "--network",
            "none",
            "-e",
            "PDAA_ACCEPTANCE=isolated",
            ...(profile === "bundled" ? ["-e", "PDAA_ACCEPTANCE_REPLY_PROVIDERS=1"] : []),
            "--mount",
            `type=bind,src=${fixture},dst=/fixture`,
            record.images.acceptance,
            "node",
            "scripts/acceptance/prepare-customer.mjs",
          ],
          "prepare",
        );
        const disclosure = createHostDisclosure({
          output: evidence,
          runId: project,
          profile,
          run,
          command: (name) =>
            service("verify", [
              "node",
              "scripts/acceptance/check-disclosure.mjs",
              name,
            ]),
        });
        const captureLogs = () => {
          for (const serviceName of ["api", "worker", "web", dbHost]) {
            const logs = run(
              compose("logs", "--no-color", serviceName),
              "disclosure-" + serviceName,
              "capture-output",
            );
            disclosure.add("service-" + serviceName, logs);
            rejectLoggedTokens(logs);
          }
          scanExecutionLogs(output, disclosure, `customer-${profile}-`);
          return disclosure.verify([
            "configuration",
            "service-api",
            "service-worker",
            "service-web",
            "service-" + dbHost,
            "execution-logs",
          ]);
        };
        const shipped = JSON.parse(
          run(
            [...base, "--profile", "operations", "config", "--format", "json"],
            "shipped-config",
            "capture",
          ),
        );
        const resolved = JSON.parse(
          run(
            compose("config", "--format", "json"),
            "fixture-config",
            "capture",
          ),
        );
        disclosure.add("configuration", readFileSync(envFile, "utf8"));
        disclosure.add("configuration", JSON.stringify(shipped));
        disclosure.add("configuration", JSON.stringify(resolved));
        disclosure.verify(["configuration"]);
        for (const [serviceName, definition] of Object.entries(
          shipped.services,
        ))
          assert.deepEqual(
            resolved.services[serviceName],
            definition,
            "Fixtures must not override shipped service " + serviceName,
          );
        assert.equal(Boolean(shipped.services.database), profile === "bundled");
        for (const target of ["api", "worker", "web", "operations"])
          assert.equal(shipped.services[target].image, record.images[target]);
        assert.equal(shipped.services.api.environment.DATA_MODE, "customer");
        assert.equal(shipped.services.worker.environment.SHADOW_MODE, "true");
        assert.equal(
          shipped.services.backup.environment.PDAA_DB_USER,
          "pdaa_backup",
        );
        started = true;
        run(
          compose(
            "up",
            "-d",
            "--wait",
            "--wait-timeout",
            "120",
            dbHost,
            "identity-ingress",
          ),
          "dependencies",
        );
        assert.deepEqual(
          container(dbHost).HostConfig.PortBindings ?? {},
          {},
          "Database must not publish a host port",
        );
        if (profile === "bundled") {
          const databaseProcess = run(
            compose("exec", "-T", dbHost, "grep", "-E", "^(Uid|NoNewPrivs):", "/proc/1/status"),
            "database-process-security",
            "capture",
          );
          assert.match(databaseProcess, /^Uid:[ \t]+[1-9]\d*(?:[ \t]+[1-9]\d*){3}$/m);
          assert.match(databaseProcess, /^NoNewPrivs:[ \t]+1$/m);
        }
        run(service("operations", ["provision"]), "provision");
        run(service("operations", ["provision"]), "provision-repeat");
        run(
          compose(
            "up",
            "-d",
            "--wait",
            "--wait-timeout",
            "120",
            "api",
            "worker",
            "web",
          ),
          "start",
        );
        for (const target of ["api", "worker", "web"]) {
          const actual = container(target);
          assert.equal(actual.Image, record.images[target]);
          assert.equal(actual.HostConfig.RestartPolicy.Name, "unless-stopped");
          assert.equal(
            actual.Mounts.find((mount) => mount.Destination === "/run/pdaa/reply-providers")?.RW,
            profile === "bundled" && target === "api" ? false : undefined,
          );
          productIds[target] = actual.Id;
        }
        const acceptedDatabase = container(dbHost);
        const databaseId = acceptedDatabase.Id;
        assert.equal(
          acceptedDatabase.Image,
          record.databaseImage,
          "Customer database differs from accepted database image",
        );
        check("installed");
        check("before-upgrade");
        const replyProvider = profile === "bundled"
          ? JSON.parse(readFileSync(join(evidence, "reply-provider-selection.json"), "utf8"))
          : undefined;
        if (replyProvider)
          assert.deepEqual(replyProvider, {
            profile, runId: project, checkedProviders: ["fixture-a", "fixture-b"], off: true,
          });
        const identityConfiguration =
          profile === "bundled"
            ? await checkIdentityConfiguration({
                run,
                compose,
                container,
                settings,
                envFile,
                evidence,
                project,
                name,
                disclosure,
              })
            : undefined;
        const backupOutput = run(service("backup"), "backup", "capture");
        disclosure.add("execution-logs", backupOutput);
        const backupName = JSON.parse(
          backupOutput
            .split("\n")
            .find((line) => line.startsWith('{"operation"')),
        ).result.file;
        assert.match(backupName, /^backup-[a-zA-Z0-9-]+\.pdaa$/);
        // Configuration acceptance already replaced the API. The upgrade must
        // replace the containers that are running immediately before maintenance.
        for (const target of ["api", "worker", "web"])
          productIds[target] = container(target).Id;
        run(compose("stop", "-t", "20", "api", "worker"), "upgrade-stop");
        for (const target of ["api", "worker"])
          assert.equal(container(target).State.Running, false);
        // An operator typo must fail without automatically starting the stopped runtime.
        let denied = false;
        try {
          run(
            service("operations", ["migrate"], {
              PDAA_OPS_TARGET: `${dbHost}:5432/wrong_target`,
            }),
            "upgrade-denied",
          );
        } catch {
          denied = true;
        }
        assert(denied);
        assert(
          readFileSync(
            join(output, `customer-${profile}-upgrade-denied.log`),
            "utf8",
          ).includes('"event":"operations.failed"'),
        );
        for (const target of ["api", "worker"])
          assert.equal(
            container(target).State.Running,
            false,
            "Failed maintenance must leave runtime stopped",
          );
        const migrationCredentials = {
          PDAA_DB_USER: "pdaa_migrate",
          PDAA_DB_PASSWORD_FILE: "/run/secrets/migration-password",
        };
        // Mount the disposable migration only in the failed one-shot container.
        assert.throws(() => run(
          service("operations", ["migrate"], migrationCredentials, [
            "-v", `${failureFixture.replaceAll("\\", "/")}:/app/migrations/20990101010101_acceptance_failure:ro`,
          ]),
          "upgrade-sql-failure",
        ));
        assert(readFileSync(join(output, `customer-${profile}-upgrade-sql-failure.log`), "utf8")
          .includes('"event":"operations.failed"'));
        assert(run(compose("logs", "--no-color", "--tail", "40", dbHost), "upgrade-sql-failure-database", "capture")
          .includes("function pdaa_acceptance_missing_migration_probe() does not exist"));
        check("failed-upgrade");
        check("restore-target");
        try {
          run(
            service("operations", ["restore", backupName], {
              PDAA_DB_NAME: "pdaa_restore",
              PDAA_OPS_TARGET: `${dbHost}:5432/pdaa_restore`,
            }),
            "restore",
          );
        } catch (error) {
          try {
            reportRestoreFailure(
              join(output, `customer-${profile}-restore.log`),
              profile,
            );
          } catch {
            // Preserve the original failed gate even if diagnostic output fails.
          }
          throw error;
        }
        for (const target of ["api", "worker"])
          assert.equal(container(target).State.Running, false, "Recovery must leave runtime stopped");

        run(service("operations", ["migrate"], migrationCredentials), "upgrade-migrate");
        captureLogs();
        run(
          compose(
            "up",
            "-d",
            "--force-recreate",
            "--wait",
            "--wait-timeout",
            "120",
            "api",
            "worker",
            "web",
          ),
          "upgrade-start",
        );
        assert.equal(container(dbHost).Id, databaseId);
        for (const target of ["api", "worker", "web"]) {
          const actual = container(target);
          assert.notEqual(actual.Id, productIds[target]);
          assert.equal(actual.Image, record.images[target]);
        }
        check("after-upgrade");
        check("restored");
        const projectFactPersistence = JSON.parse(
          readFileSync(join(evidence, "project-fact-persistence.json"), "utf8"),
        );
        assert.equal(projectFactPersistence.status, "passed");
        const csvImport = JSON.parse(readFileSync(join(evidence, "csv-import-workflow-fixture.json"), "utf8"));
        assertCsvImportWorkflowReceipt(csvImport, { profile, runId: project });
        const csvComparison=JSON.parse(readFileSync(join(evidence,"csv-comparison-workflow-fixture.json"),"utf8"));
        assertCsvComparisonWorkflowReceipt(csvComparison,{profile,runId:project,originalSourceId:csvImport.sourceId,
          movedProjectId:projectFactPersistence.milestoneReconciliationWorkflow.projectId});
        assertEvidenceWorkflowReceipt(projectFactPersistence.evidenceWorkflow);
        assertMilestoneReconciliationWorkflowReceipt(
          projectFactPersistence.milestoneReconciliationWorkflow,
          { expectedCustomerId: "10000000-0000-4000-8000-000000000002" },
        );
        assertScalarWorkflowReceipt(
          projectFactPersistence.scalarReconciliationWorkflow,
          {
            expectedCustomerId: "10000000-0000-4000-8000-000000000002",
            expectedProfile: profile,
            expectedRunId: project,
            expectedProjectId:
              projectFactPersistence.milestoneReconciliationWorkflow.projectId,
          },
        );
        for (const screenshot of [
          csvImport.screenshot,
          ...csvComparison.screenshots,
          projectFactPersistence.scalarReconciliationWorkflow.screenshot,
          projectFactPersistence.scalarReconciliationWorkflow.recreatedProof
            .screenshot,
          projectFactPersistence.scalarReconciliationWorkflow
            .projectScopeWithdrawal.screenshot,
          projectFactPersistence.milestoneReconciliationWorkflow.screenshot,
          projectFactPersistence.milestoneReconciliationWorkflow.recreatedProof
            .screenshot,
          projectFactPersistence.milestoneReconciliationWorkflow
            .projectScopeWithdrawal.screenshot,
        ]) {
          // The pure reader validates the finite filenames before filesystem use.
          const bytes = readFileSync(join(evidence, screenshot.file));
          assert(bytes.length > 0);
          assert.equal(
            createHash("sha256").update(bytes).digest("hex"),
            screenshot.sha256,
          );
        }
        assert.equal(projectFactPersistence.restore.status, "passed");
        const reconciliation =
          projectFactPersistence.milestoneReconciliationFixture;
        assert.equal(reconciliation.runtimeRole, "pdaa_api");
        assert.equal(
          projectFactPersistence.milestoneReconciliationWorkerDenied,
          true,
        );
        validateReconciliationCommitReceipt(reconciliation.commitGuards, {
          expectedCustomerId: "10000000-0000-4000-8000-000000000002",
          expectedSessionUser: "pdaa_api",
        });
        assertReconciliationRacesReceipt(reconciliation.raceGuards, {
          expectedCustomerId: "10000000-0000-4000-8000-000000000002",
        });
        validateReconciliationCommitReceipt(
          projectFactPersistence.restore.milestoneReconciliationCommitGuards,
          {
            expectedCustomerId: "10000000-0000-4000-8000-000000000002",
            expectedSessionUser: "postgres",
            expectedPositiveProjectId:
              reconciliation.restoreProbes.positiveFixture.projectId,
            expectedNegativeProjectId:
              reconciliation.restoreProbes.negativeFixture.projectId,
          },
        );
        assert.equal(
          projectFactPersistence.restore
            .milestoneReconciliationIntegrityChecked,
          true,
        );
        assert.equal(
          projectFactPersistence.restore
            .milestoneReconciliationImmutableChecked,
          true,
        );
        assert.equal(
          projectFactPersistence.canonicalFixture.runtimeRole,
          "pdaa_api",
        );
        assert.equal(projectFactPersistence.canonicalWorkerDenied, true);
        assertScalarConcurrencyAndLoad(
          projectFactPersistence,
          "10000000-0000-4000-8000-000000000002",
        );
        assertScalarRecoveryReceipt(
          projectFactPersistence,
          "10000000-0000-4000-8000-000000000002",
          "postgres",
        );
        assert.equal(
          projectFactPersistence.restore.canonicalIntegrityChecked,
          true,
        );
        assert.equal(
          projectFactPersistence.restore.canonicalImmutableChecked,
          true,
        );
        assert.equal(
          projectFactPersistence.restore.canonicalCommitGuards.actualCommit,
          true,
        );
        const runtimeDisclosure = captureLogs();
        const browserDisclosure = {};
        for (const phase of ["before-upgrade", "after-upgrade"]) {
          const report = JSON.parse(
            readFileSync(
              join(evidence, "disclosure-" + phase + ".json"),
              "utf8",
            ),
          );
          assert.equal(report.status, "passed");
          browserDisclosure[phase] = report.channels;
        }
        results.push({
          profile,
          project: name,
          status: "passed",
          configurationVariant: JSON.parse(readFileSync(join(evidence, "customer-configuration-variant.json"), "utf8")),
          projectFactPersistence,
          csvImport,
          csvComparison,
          ...(identityConfiguration ? { identityConfiguration } : {}),
          ...(replyProvider ? { replyProvider } : {}),
          disclosure: {
            runtime: runtimeDisclosure,
            browser: browserDisclosure,
          },
          databaseImage: acceptedDatabase.Image,
          images: {
            api: record.images.api,
            worker: record.images.worker,
            web: record.images.web,
            operations: record.images.operations,
          },
          checks: [
            "installed",
            "before-upgrade",
            "failed-upgrade",
            "restore-target",
            "after-upgrade",
            "restored",
          ],
        });
      } catch (error) {
        failure = error;
      } finally {
        if (failure && started) {
          try {
            run(compose("logs", "--no-color"), "diagnostics");
          } catch {
            /* Preserve the failed step. */
          }
        }
        try {
          if (started) {
            assert.equal(name, `${project}-customer-${profile}`);
            run(compose("down", "--remove-orphans", "--volumes"), "stop");
          }
        } catch (error) {
          failure ??= error;
        }
      }
      if (failure) throw failure;
    }
  } finally {
    for (const key of Object.keys(env)) delete env[key];
    Object.assign(env, previous);
  }
  const [bundled, external] = results;
  assert.deepEqual(bundled.images, external.images);
  for (const field of ["sourceSystem", "mappingPrefix", "forecastLabel", "freshnessSeconds", "escalationDays", "overdueDays"])
    assert.notEqual(bundled.configurationVariant[field], external.configurationVariant[field]);
  assert.notDeepEqual(bundled.configurationVariant.cadence, external.configurationVariant.cadence);
  assert.notEqual(bundled.configurationVariant.report.approver, external.configurationVariant.report.approver);
  return results;
}
