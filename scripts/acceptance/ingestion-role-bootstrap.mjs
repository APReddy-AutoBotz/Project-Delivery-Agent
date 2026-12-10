// EXEC-019 / NFR-REL-001, NFR-SEC-001: dedicated fresh synthetic cluster only.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readMigrations, migrateDatabase } from "../../packages/operations/dist/index.js";
import { applyBusinessTableGrants, xlsxReceiptCodecFunctions, xlsxGenesisFunctions, xlsxContextFunctions, xlsxRetryFunction, xlsxWriterFunctions, xlsxReviewFunctions, xlsxReceiptReadFunctions, xlsxSourceCatalogueApi, xlsxReviewDetailsApi } from "../../packages/operations/dist/business-grants.js";
import { assertBusinessTableInventory } from "./upgrade-inventory-receipt.mjs";
import { verifyReassessmentPrivileges } from "./ingestion-reassessment.mjs";
import { csvComparisonFunctions,csvComparisonApiFunctions,verifyCsvComparisonPrivileges } from "./csv-comparison-privileges.mjs";
import { verifyXlsxReceiptCodec } from "./xlsx-receipt-codec.mjs";
import { proveXlsxSourceGenesis, verifyXlsxGenesisPrivileges, verifyXlsxGenesisRestoreDenials } from "./xlsx-source-genesis.mjs";
import { verifyXlsxContextPrivileges } from "./xlsx-native-preview.mjs";
import { verifyXlsxRetryPrivileges } from "./xlsx-preview-retry.mjs";
import { verifyXlsxWriterPrivileges } from "./xlsx-preview-writer.mjs";
import { verifyXlsxReviewPrivileges } from "./xlsx-reviewed-import.mjs";
import { verifyXlsxCataloguePrivileges } from "./xlsx-source-provision.mjs";
const { Pool } = createRequire(new URL("../../packages/data/package.json", import.meta.url))("pg");
const roles = ["pdaa_api", "pdaa_worker", "pdaa_backup", "pdaa_migrate"];
const retentionFunctions = [
  "public.purge_expired_ingestion_proposal_content(uuid,text)",
  "public.purge_expired_health_retention(uuid,text)",
  "public.purge_expired_project_report_content(uuid,text)",
  "public.purge_expired_fact_evidence_statements(uuid,text)",
  "public.purge_expired_ai_audit_events(uuid,text)",
  "public.purge_expired_identity_audit_events(uuid,text)",
];
const ingestionPolicyHook = "public.shorten_ingestion_proposal_retention()";
const retentionPolicyFunctions = [
  ingestionPolicyHook,
  "public.apply_health_retention_policy_deadlines()",
  "public.shorten_health_retention_deadlines(uuid,timestamptz,integer,integer,integer)",
  "public.set_fact_evidence_statement_deadline()",
  "public.guard_fact_evidence_statement_redaction()",
  "public.set_ai_audit_deadline()",
  "public.set_identity_audit_deadline()",
];
const functions = ['valid_ingestion_reassessment_row(public."IngestionProjectReassessment")',
  "valid_ingestion_project_reassessment(uuid)", "guard_ingestion_project_reassessment()",
  "require_ingestion_reassessment_complete()", "lock_ingestion_reassessment_preview()",
  "reject_ingestion_reassessment_history()", "valid_ingestion_mapping(jsonb)",
  "guard_ingestion_reconfiguration_scope()", "guard_ingestion_retention()",...csvComparisonFunctions];
const apiFunctions = new Set([functions[0], functions[1], functions[6],...csvComparisonApiFunctions]);
const dispatchFunctions = [
  "public.valid_jira_comment_review_page(uuid,uuid,uuid,uuid)",
  "public.bind_connector_task_claim(uuid,uuid,integer,uuid)",
  "public.record_connector_page_dispatch(uuid)",
  "public.valid_connector_page_dispatch(uuid)",
  "public.resolve_source_observation_input(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)",
  "public.admit_source_observation(uuid,uuid,uuid,uuid,integer,text,uuid)",
  "public.valid_source_observation_witness(uuid)",
  "public.guard_source_observation_insert()",
  "public.require_source_observation_witness()",
  "public.approve_source_observation(uuid,uuid,uuid,uuid,uuid,text,jsonb,jsonb,text,integer,text,uuid)",
  "public.valid_source_observation_structure(uuid)",
  "public.valid_source_canonical_birth(uuid)",
  "public.require_canonical_state_binding_sealed()",
  "public.valid_source_admission_binding(uuid)",
  "public.source_admission_selector(jsonb,text,uuid)",
  "public.source_admission_expiry(jsonb,timestamptz,timestamptz)",
  "public.guard_source_admission_binding()",
  "public.require_source_admission_binding()",
  "public.guard_source_authority_activation()",
  "public.require_source_authority_witness()",
  "public.require_authority_published()",
  "public.require_source_admission_command()",
  "public.valid_source_admission_command(uuid)",
  'public.source_admission_outcome(public."SourceAdmissionBindingRevision",uuid,integer)',
  "public.valid_source_authority_publication(uuid)",
  "public.source_observation_read_allowed(uuid,text,timestamptz)",
  "public.guard_mixed_assessment_access()",
  "public.read_source_authority_origins(uuid,uuid,text,text[],uuid[])",
  "public.valid_fact_assessment(uuid)",
  "public.valid_authority_conflict(uuid)",
];
const dispatchApiFunctions = new Set([
  "public.valid_jira_comment_review_page(uuid,uuid,uuid,uuid)",
  "public.bind_connector_task_claim(uuid,uuid,integer,uuid)",
  "public.record_connector_page_dispatch(uuid)",
  "public.read_source_authority_origins(uuid,uuid,text,text[],uuid[])",
  "public.valid_fact_assessment(uuid)",
  "public.valid_authority_conflict(uuid)",
]);
const controls = new Set(["state", "attemptCount", "totalAttempts", "recoveryRevision", "availableAt", "lastReason",
  "claimedGeneration", "assessmentId", "obligationId", "previewId", "completedAt", "auditEventId"]);
async function currentRoles(pool) {
  return (await pool.query("SELECT rolname FROM pg_roles WHERE rolname=ANY($1) ORDER BY rolname", [roles])).rows.map((row) => row.rolname);
}
async function privateBoundary(pool, presentRoles) {
  const retentionDefiners = [...retentionFunctions, ingestionPolicyHook];
  const retention = (await pool.query(`
    SELECT p.prosecdef AS definer,
      p.proowner=CASE WHEN $2 THEN to_regrole('pdaa_migrate') ELSE current_user::regrole END AS owner,
      EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a
        WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS "publicExecute"
    FROM pg_catalog.pg_proc p
    WHERE p.oid=ANY(SELECT to_regprocedure(name) FROM unnest($1::text[]) AS entries(name))`,
  [retentionDefiners, presentRoles.includes("pdaa_worker")])).rows;
  assert.deepEqual(retention, retentionDefiners.map(() => ({ definer: true, owner: true, publicExecute: false })));
  await verifyCsvComparisonPrivileges(pool,presentRoles);
  await verifyXlsxReceiptCodec(pool,{roles:presentRoles});
  assert.equal((await pool.query("SELECT to_regprocedure('public.guard_ingestion_reconfiguration_scope()') IS NOT NULL AS present")).rows[0].present, true);
  assert.equal((await pool.query(`SELECT count(*)::int AS n FROM pg_proc p
    WHERE p.oid=ANY(SELECT to_regprocedure(name) FROM unnest($1::text[]) AS entries(name))
      AND (p.prosecdef OR EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a
        WHERE a.grantee=0 AND a.privilege_type='EXECUTE'))`, [functions.map((name) => "public." + name)])).rows[0].n, 0);
  assert.equal((await pool.query(`SELECT count(*)::int AS n FROM pg_class c,
    LATERAL aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) a
    WHERE c.oid='public."IngestionProjectReassessment"'::regclass AND a.grantee=0`)).rows[0].n, 0);
  const columns = (await pool.query("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='IngestionProjectReassessment'")).rows;
  for (const role of presentRoles) {
    for (const signature of retentionFunctions)
      assert.equal((await pool.query("SELECT has_function_privilege($1,$2,'EXECUTE') AS allowed",
        [role, signature])).rows[0].allowed, role === "pdaa_worker", role + "/" + signature);
    for (const signature of retentionPolicyFunctions)
      assert.equal((await pool.query("SELECT has_function_privilege($1,$2,'EXECUTE') AS allowed",
        [role, signature])).rows[0].allowed, false, role + "/" + signature);
    for (const name of functions)
      assert.equal((await pool.query("SELECT has_function_privilege($1,$2,'EXECUTE') AS allowed", [role, "public." + name])).rows[0].allowed,
        role === "pdaa_api" && apiFunctions.has(name), role + "/" + name);
    for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER", "MAINTAIN"])
      assert.equal((await pool.query("SELECT has_table_privilege($1,'public.\"IngestionProjectReassessment\"',$2) AS allowed", [role, privilege])).rows[0].allowed,
        role === "pdaa_api" && ["SELECT", "INSERT"].includes(privilege) || role === "pdaa_backup" && privilege === "SELECT", role + "/" + privilege);
    for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE"])
      assert.equal((await pool.query("SELECT has_table_privilege($1,'public.\"ProjectReportContent\"',$2) AS allowed", [role, privilege])).rows[0].allowed,
        role === "pdaa_api" && ["SELECT", "INSERT"].includes(privilege) || role === "pdaa_backup" && privilege === "SELECT",
        role + "/ProjectReportContent/" + privilege);
    for (const { column_name } of columns)
      assert.equal((await pool.query("SELECT has_column_privilege($1,'public.\"IngestionProjectReassessment\"',$2,'UPDATE') AS allowed", [role, column_name])).rows[0].allowed,
        role === "pdaa_api" && controls.has(column_name), role + "/UPDATE/" + column_name);
  }
}
async function inventory(pool, migrations) {
  const names = (await pool.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows.map((row) => row.tablename);
  assertBusinessTableInventory(names.filter((name) => name !== "_prisma_migrations"));
  const ledger = (await pool.query('SELECT migration_name,checksum FROM public."_prisma_migrations" ORDER BY migration_name')).rows;
  assert.deepEqual(ledger, migrations.map((migration) => ({ migration_name: migration.name, checksum: migration.checksum })));
  return { names, ledger };
}
async function dispatchBoundary(pool, presentRoles, apiExecute) {
  const acl = (await pool.query(`
    SELECT signature, a.grantee=0 AS public
    FROM unnest($1::text[]) AS entry(signature)
    JOIN pg_catalog.pg_proc p ON p.oid=to_regprocedure(signature)
    CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
  `, [dispatchFunctions])).rows;
  assert.equal(new Set(acl.map(({ signature }) => signature)).size, dispatchFunctions.length);
  assert(acl.every((row) => !row.public));
  for (const role of presentRoles) {
    for (const signature of dispatchFunctions) {
      const { allowed } = (await pool.query(
        "SELECT has_function_privilege($1,$2,'EXECUTE') AS allowed",
        [role, signature],
      )).rows[0];
      assert.equal(allowed, apiExecute && role === "pdaa_api" && dispatchApiFunctions.has(signature));
    }
    for (const table of ['public."ConnectorPageDispatch"', 'public."SourceObservationWitness"',
      'public."SourceAdmissionBindingRevision"', 'public."SourceAdmissionCommand"']) {
      const { canRead, canInsert } = (await pool.query(
        `SELECT has_any_column_privilege($1,$2::text,'SELECT') AS "canRead",
          has_any_column_privilege($1,$2::text,'INSERT') AS "canInsert"`,
        [role, table],
      )).rows[0];
      assert.equal(canRead, apiExecute && role === "pdaa_backup");
      assert.equal(canInsert, false);
    }
  }
}
export async function verifyIngestionRoleBootstrap(sourceUrl) {
  assert.equal(process.env.DATA_MODE, "synthetic"); assert.notEqual(process.env.NODE_ENV, "production");
  const url = new URL(sourceUrl);
  assert(["127.0.0.1", "localhost"].includes(url.hostname)); assert.equal(url.pathname, "/postgres");
  const creator = new Pool({ connectionString: url.toString() });
  const migrations = readMigrations("packages/data/prisma/migrations"); assert.equal(migrations.length, 57);
  try {
    assert.deepEqual((await creator.query("SELECT datname FROM pg_database ORDER BY datname")).rows.map((row) => row.datname), ["postgres", "template0", "template1"]);
    assert.deepEqual(await currentRoles(creator), []);
    const first = "pdaa_test_" + Date.now(), second = "pdaa_test_" + (Date.now() + 1);
    assert.notEqual(first, second);
    const run = async (name, presentRoles) => {
      assert.match(name, /^pdaa_test_\d+$/);
      await creator.query('CREATE DATABASE "' + name + '"');
      const target = new URL(url); target.pathname = "/" + name;
      const config = { host: target.hostname, port: Number(target.port), database: name,
        user: decodeURIComponent(target.username), password: decodeURIComponent(target.password), ssl: false };
      await migrateDatabase(config, migrations);
      const pool = new Pool({ connectionString: target.toString() });
      try {
        assert.deepEqual(await currentRoles(pool), presentRoles);
        const before = await inventory(pool, migrations);
        await privateBoundary(pool, presentRoles);
        await dispatchBoundary(pool, presentRoles, false);
        await verifyXlsxGenesisPrivileges(pool,presentRoles);
        await verifyXlsxContextPrivileges(pool,presentRoles);
        await verifyXlsxRetryPrivileges(pool,presentRoles);
        await verifyXlsxWriterPrivileges(pool,presentRoles);
        await verifyXlsxReviewPrivileges(pool,presentRoles,{owner:config.user,apiExecute:false,reviewDetails:true});
        await verifyXlsxCataloguePrivileges(pool,presentRoles,{owner:config.user,apiExecute:false});
        await migrateDatabase(config, migrations);
        assert.deepEqual(await inventory(pool, migrations), before);
        assert.deepEqual(await currentRoles(pool), presentRoles);
        return { name, url: target.toString() };
      } finally { await pool.end(); }
    };
    const absent = await run(first, []);
    await creator.query("CREATE ROLE pdaa_api NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION");
    const partial = await run(second, ["pdaa_api"]);
    for (const role of ["pdaa_worker", "pdaa_backup", "pdaa_migrate"])
      await creator.query('CREATE ROLE "' + role + '" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION');
    for (const target of [absent, partial]) {
      const pool = new Pool({ connectionString: target.url });
      try {
        await pool.query(`DO $owners$ DECLARE item record; BEGIN
          FOR item IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relowner=(SELECT oid FROM pg_roles WHERE rolname=current_user)
          LOOP EXECUTE format('ALTER TABLE %I.%I OWNER TO pdaa_migrate','public',item.relname); END LOOP;
        END $owners$`);
        for (const name of functions) await pool.query("ALTER FUNCTION public." + name + " OWNER TO pdaa_migrate");
        for (const signature of xlsxReceiptCodecFunctions) await pool.query("ALTER FUNCTION " + signature + " OWNER TO pdaa_migrate");
        for (const signature of xlsxGenesisFunctions) await pool.query("ALTER FUNCTION " + signature + " OWNER TO pdaa_migrate");
        for (const signature of xlsxContextFunctions) await pool.query("ALTER FUNCTION " + signature + " OWNER TO pdaa_migrate");
        await pool.query("ALTER FUNCTION " + xlsxRetryFunction + " OWNER TO pdaa_migrate");
        for (const signature of xlsxWriterFunctions) await pool.query("ALTER FUNCTION " + signature + " OWNER TO pdaa_migrate");
        for (const signature of xlsxReviewFunctions) await pool.query("ALTER FUNCTION " + signature + " OWNER TO pdaa_migrate");
        for (const signature of xlsxReceiptReadFunctions) await pool.query("ALTER FUNCTION " + signature + " OWNER TO pdaa_migrate");
        await pool.query("ALTER FUNCTION " + xlsxSourceCatalogueApi + " OWNER TO pdaa_migrate");
        await pool.query("ALTER FUNCTION " + xlsxReviewDetailsApi + " OWNER TO pdaa_migrate");
        for (const signature of dispatchFunctions) await pool.query("ALTER FUNCTION " + signature + " OWNER TO pdaa_migrate");
        for (const signature of retentionFunctions) await pool.query("ALTER FUNCTION " + signature + " OWNER TO pdaa_migrate");
        for (const signature of retentionPolicyFunctions) await pool.query("ALTER FUNCTION " + signature + " OWNER TO pdaa_migrate");
        await pool.query("ALTER FUNCTION public.valid_canonical_state_binding(uuid) OWNER TO pdaa_migrate");
        await pool.query("GRANT EXECUTE ON FUNCTION " + dispatchFunctions.join(",") + " TO PUBLIC,pdaa_worker,pdaa_backup");
        // Simulate the default function EXECUTE grant introduced by --no-acl
        // restore, plus explicit role grants, before reconstructing the ACL.
        await pool.query("GRANT EXECUTE ON FUNCTION " + retentionFunctions.join(",") + " TO PUBLIC,pdaa_api,pdaa_backup");
        await pool.query("GRANT EXECUTE ON FUNCTION " + retentionPolicyFunctions.join(",") + " TO PUBLIC,pdaa_api,pdaa_worker,pdaa_backup");
        await pool.query("GRANT EXECUTE ON FUNCTION public.guard_ingestion_reconfiguration_scope(),public.guard_ingestion_retention() TO PUBLIC,pdaa_api,pdaa_worker,pdaa_backup");
        await pool.query("GRANT EXECUTE ON FUNCTION "+csvComparisonFunctions.map((name) => "public."+name).join(",")+" TO PUBLIC,pdaa_api,pdaa_worker,pdaa_backup");
        await pool.query("GRANT EXECUTE ON FUNCTION " + xlsxReceiptCodecFunctions.join(",") + " TO PUBLIC,pdaa_api,pdaa_worker,pdaa_backup");
        await pool.query("GRANT EXECUTE ON FUNCTION " + xlsxGenesisFunctions.join(",") + " TO PUBLIC,pdaa_api,pdaa_worker,pdaa_backup");
        await pool.query('GRANT ALL ON public."IngestionXlsxHead" TO PUBLIC,pdaa_api,pdaa_worker,pdaa_backup');
        await pool.query("GRANT EXECUTE ON FUNCTION " + xlsxContextFunctions.join(",") + " TO PUBLIC,pdaa_api,pdaa_worker,pdaa_backup");
        await pool.query("GRANT EXECUTE ON FUNCTION " + xlsxRetryFunction + " TO PUBLIC,pdaa_worker,pdaa_backup");
        await pool.query("GRANT EXECUTE ON FUNCTION " + xlsxWriterFunctions.join(",") + " TO PUBLIC,pdaa_api,pdaa_worker,pdaa_backup");
        await pool.query("GRANT EXECUTE ON FUNCTION " + xlsxReviewFunctions.join(",") + " TO PUBLIC,pdaa_api,pdaa_worker,pdaa_backup");
        await pool.query("GRANT EXECUTE ON FUNCTION " + xlsxReceiptReadFunctions.join(",") + " TO PUBLIC,pdaa_api,pdaa_worker,pdaa_backup");
        await pool.query("GRANT EXECUTE ON FUNCTION " + xlsxSourceCatalogueApi + " TO PUBLIC,pdaa_api,pdaa_worker,pdaa_backup");
        await pool.query("GRANT EXECUTE ON FUNCTION " + xlsxReviewDetailsApi + " TO PUBLIC,pdaa_api,pdaa_worker,pdaa_backup");
        await pool.query('GRANT ALL ON public."IngestionXlsxContext" TO PUBLIC,pdaa_api,pdaa_worker,pdaa_backup');
        await pool.query('GRANT ALL ON public."IngestionCsvHead",public."IngestionCsvContext" TO PUBLIC,pdaa_api,pdaa_worker,pdaa_backup');
        await pool.query('GRANT SELECT (dictionary) ON public."IngestionCsvHead" TO PUBLIC; GRANT INSERT (rows),REFERENCES ("receiptId") ON public."IngestionCsvContext" TO pdaa_worker; GRANT UPDATE ("stateHash") ON public."IngestionCsvHead" TO pdaa_backup WITH GRANT OPTION');
        assert.equal((await pool.query("SELECT has_function_privilege('pdaa_worker','public.guard_ingestion_reconfiguration_scope()','EXECUTE') AS allowed")).rows[0].allowed, true);
        await applyBusinessTableGrants(pool);
        await dispatchBoundary(pool, roles.slice(0, 3), true);
        await verifyReassessmentPrivileges(pool);
        await privateBoundary(pool, roles.slice(0, 3));
        await verifyCsvComparisonPrivileges(pool,roles.slice(0,3),{owner:"pdaa_migrate"});
        await verifyXlsxReceiptCodec(pool,{roles:roles.slice(0,3),owner:"pdaa_migrate"});
        await verifyXlsxGenesisPrivileges(pool,roles.slice(0,3),{owner:"pdaa_migrate",backupRead:true});
        await verifyXlsxContextPrivileges(pool,roles.slice(0,3),{owner:"pdaa_migrate",backupRead:true});
        await verifyXlsxRetryPrivileges(pool,roles.slice(0,3),{owner:"pdaa_migrate",apiExecute:true});
        await verifyXlsxWriterPrivileges(pool,roles.slice(0,3),{owner:"pdaa_migrate",apiExecute:true});
        await verifyXlsxReviewPrivileges(pool, undefined, { reviewDetails: true });
        await verifyXlsxCataloguePrivileges(pool);
        await proveXlsxSourceGenesis(pool,{retain:true});
        await verifyXlsxGenesisRestoreDenials(pool);
        await inventory(pool, migrations);
      } finally { await pool.end(); }
    }
    return { rolesAbsentBeforeAnyBootstrap: true, rolelessDatabase: first, partialRoleDatabase: second,
      partialRoles: ["pdaa_api"], cleanAndRepeatPassed: true, migrationCount: migrations.length, businessTables: 94,
      publicPrivilegesDenied: true, finiteAclAfterLaterBootstrap: true, retainedDatabases: true };
  } finally { await creator.end(); }
}
