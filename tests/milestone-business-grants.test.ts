import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { applyBusinessTableGrants } from "../packages/operations/src/business-grants.js";

// NFR-SEC-001, TR-STACK-005, FR-EVD-012: a no-ACL restore must rebuild the
// reviewed finite function boundary. These contracts complement real role probes.
type GrantClient = Parameters<typeof applyBusinessTableGrants>[0];

it("restores the released blocker-age policy grant when business ACLs are reapplied", async () => {
  const owner = client("pdaa_migrate");
  await applyBusinessTableGrants(owner as unknown as GrantClient);
  const sql = owner.query.mock.calls[2]![0] as string;
  expect(sql).toContain('GRANT SELECT,INSERT,UPDATE ON "BlockerAgeThresholdPolicy" TO pdaa_api;');
  expect(sql).not.toMatch(/GRANT[^;]*DELETE[^;]*"BlockerAgeThresholdPolicy"/);
});
function splitFunctionSignatures(value: string): string[] {
  const signatures: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < value.length; index++) {
    if (value[index] === "(") depth++;
    else if (value[index] === ")") depth--;
    else if (value[index] === "," && depth === 0) {
      signatures.push(value.slice(start, index).trim());
      start = index + 1;
    }
  }
  signatures.push(value.slice(start).trim());
  return signatures;
}
function client(name: string, rolsuper = false, invalid = 0) {
  return {
    query: vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ name, rolsuper }] })
      .mockResolvedValueOnce({ rows: [{ n: invalid }] })
      .mockResolvedValue({ rows: [] }),
  };
}

it("rebuilds finite released and ingestion function boundaries before granting only the approved API validators", async () => {
  const owner = client("pdaa_migrate");
  await applyBusinessTableGrants(owner as unknown as GrantClient);
  const sql = owner.query.mock.calls[2]![0] as string;
  const migration = readFileSync(
    new URL(
      "../packages/data/prisma/migrations/202609120001_milestone_consistency_persistence/migration.sql",
      import.meta.url,
    ),
    "utf8",
  );
  const signatures = [
    ...migration.matchAll(/REVOKE ALL ON FUNCTION ([^;]+) FROM PUBLIC;/g),
  ]
    .flatMap((match) => splitFunctionSignatures(match[1]!))
    .sort();
  expect(signatures).toHaveLength(14);
  const stage3 = readFileSync(
    new URL(
      "../packages/data/prisma/migrations/202609120002_milestone_reconciliation_requests/migration.sql",
      import.meta.url,
    ),
    "utf8",
  );
  const newSignatures = [
    ...stage3.matchAll(/REVOKE ALL ON FUNCTION ([^;]+) FROM PUBLIC;/g),
  ]
    .flatMap((match) => splitFunctionSignatures(match[1]!))
    .sort();
  expect(newSignatures).toHaveLength(7);
  const scalar = readFileSync(
    new URL(
      "../packages/data/prisma/migrations/202609130001_scalar_reconciliation_requests/migration.sql",
      import.meta.url,
    ),
    "utf8",
  );
  const scalarSignatures = [
    ...scalar.matchAll(/REVOKE ALL ON FUNCTION ([^;]+) FROM PUBLIC;/g),
  ]
    .flatMap((match) => splitFunctionSignatures(match[1]!))
    .sort();
  expect(scalarSignatures).toHaveLength(8);
  const revoked = [
    ...sql.matchAll(
      /REVOKE ALL ON FUNCTION ([^;]+) FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;/g,
    ),
  ];
  const connectorGuardSignatures = [
    "public.guard_connector_credential()",
    "public.guard_connector_sync_grant()",
    "public.guard_connector_sync_job()",
    "public.guard_connector_task_receipt()",
    "public.guard_connector_webhook_receipt()",
    "public.guard_ingestion_sync_receipt_scope()",
  ];
  const ingestionSignatures = [
    "public.valid_ingestion_mapping(jsonb)",
    "public.valid_ingestion_proposals(jsonb)",
    "public.valid_ingestion_projection_content(uuid,jsonb)",
    "public.valid_ingestion_receipt(uuid)",
  ];
  const updateValidators = [
    "public.valid_project_update_facts(jsonb)",
    "public.project_update_json_has_values(jsonb)",
    "public.valid_project_update_cadence_offsets(smallint[])",
  ];
  const updateGuards = [
    "public.prevent_project_update_immutable_rewrite()",
    "public.guard_project_update_preview()",
    "public.guard_project_update_obligation()",
    "public.guard_update_engagement_storage()",
    "public.reject_update_engagement_history()",
    "public.guard_update_stage_snapshot()",
    "public.guard_update_outbox()",
    "public.guard_update_attempt_insert()",
    "public.require_update_stage_outbox()",
    "public.record_update_dispatch_attempt()",
  ];
  const captureGuards = [
    "public.guard_update_issuance_gate()", "public.guard_update_capture_birth()",
    "public.guard_update_invitation_birth()", "public.guard_update_response_birth()",
    "public.guard_update_capture_content()", "public.require_update_capture_complete()",
    "public.lock_update_issuance_gate(uuid)", "public.purge_update_capture_content(uuid)",
  ];
  const reassessmentValidators = [
    'public.valid_ingestion_reassessment_row(public."IngestionProjectReassessment")',
    "public.valid_ingestion_project_reassessment(uuid)",
  ];
  const reassessmentGuards = ["public.guard_ingestion_project_reassessment()", "public.require_ingestion_reassessment_complete()",
    "public.lock_ingestion_reassessment_preview()", "public.reject_ingestion_reassessment_history()"];
  const csvValidators = ["public.valid_ingestion_csv_state(uuid,uuid,integer,jsonb,jsonb)",
    "public.ingestion_csv_state_text(uuid,uuid,integer,jsonb,jsonb)","public.valid_ingestion_csv_context(uuid)","public.valid_ingestion_csv_head(uuid,uuid)"];
  const csvGuards = ["public.guard_ingestion_csv_head()","public.initialize_ingestion_csv_head()",
    "public.guard_ingestion_csv_context()","public.require_ingestion_csv_complete()",
    "public.guard_ingestion_receipt()","public.guard_ingestion_reviewed_import()","public.require_ingestion_receipt_complete()"];
  const xlsxCodecFunctions = [
    "public.ingestion_xlsx_v1_uuid(jsonb)",
    "public.ingestion_xlsx_v1_digest(jsonb)",
    "public.ingestion_xlsx_v1_uint(jsonb,integer)",
    "public.ingestion_xlsx_v1_text(jsonb,integer)",
    "public.ingestion_xlsx_v1_scope(jsonb)",
    "public.ingestion_xlsx_v1_request_hash(jsonb)",
    "public.ingestion_xlsx_v1_outcome(jsonb,integer,jsonb)",
    "public.ingestion_xlsx_v1_context_hash(jsonb)",
    "public.ingestion_xlsx_v1_selection_hash(jsonb,jsonb)",
  ];
  const xlsxGenesisFunctions = [
    "public.ingestion_xlsx_v1_state_text(uuid,uuid,integer,jsonb,jsonb,jsonb,jsonb)",
    "public.valid_ingestion_xlsx_mapping(jsonb)",
    "public.guard_ingestion_xlsx_source()",
    "public.guard_ingestion_xlsx_mapping_family()",
    "public.initialize_ingestion_xlsx_head()",
    "public.valid_ingestion_xlsx_genesis(uuid,uuid)",
    "public.require_ingestion_xlsx_genesis()",
    "public.guard_ingestion_xlsx_legacy_write()",
  ];
  const xlsxContextFunctions = [
    "public.ingestion_xlsx_overlay(uuid,jsonb,jsonb)",
    "public.valid_ingestion_xlsx_context(uuid)",
    "public.guard_ingestion_xlsx_head_advance()",
    "public.append_ingestion_xlsx_context()",
    "public.guard_ingestion_xlsx_graph_owner()",
    "public.valid_ingestion_xlsx_head(uuid,uuid)",
  ];
  const xlsxRetryFunction = "public.probe_ingestion_xlsx_retry(uuid,uuid,text,text[],text,integer,integer,text,integer,text)";
  const xlsxWriterApi = [
    "public.read_ingestion_xlsx_preview(uuid,uuid,text,text[],text,integer,integer,text,text)",
    "public.finalize_ingestion_xlsx_preview(uuid,uuid,text,text[],text,integer,integer,text,text,integer,text,text,jsonb,jsonb)",
  ];
  const xlsxReviewApi = "public.commit_ingestion_xlsx_reviewed_import(uuid,uuid,text,text[],text,uuid,text,integer[],text)";
  const xlsxReceiptReader = "public.read_ingestion_xlsx_preview_receipt(uuid,uuid,text,text[],uuid,integer)";
  const xlsxCatalogue = "public.list_ingestion_xlsx_sources(uuid,text,text[],uuid)";
  const xlsxReviewDetails = "public.read_ingestion_xlsx_preview_review_details(uuid,uuid,text,text[],uuid)";
  const sourceObservationApi = [
    "public.bind_connector_task_claim(uuid,uuid,integer,uuid)",
    "public.record_connector_page_dispatch(uuid)",
    "public.read_source_authority_origins(uuid,uuid,text,text[],uuid[])",
    "public.valid_fact_assessment(uuid)",
    "public.valid_authority_conflict(uuid)",
  ];
  const sourceObservationOwner = [
    "public.valid_connector_page_dispatch(uuid)",
    "public.resolve_source_observation_input(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)",
    "public.admit_source_observation(uuid,uuid,uuid,uuid,integer,text,uuid)",
    "public.valid_source_observation_witness(uuid)",
    "public.guard_source_observation_insert()",
    "public.require_source_observation_witness()",
    "public.require_authority_published()",
    "public.require_canonical_state_binding_sealed()",
  ];
  const jiraReviewWitness = "public.valid_jira_comment_review_page(uuid,uuid,uuid,uuid)";
  const reportRetentionFunction = "public.purge_expired_project_report_content(uuid,text)";
  const evidenceRetentionFunction = "public.purge_expired_fact_evidence_statements(uuid,text)";
  const aiAuditRetentionFunction = "public.purge_expired_ai_audit_events(uuid,text)";
  const identityAuditRetentionFunction = "public.purge_expired_identity_audit_events(uuid,text)";
  const ingestionRetentionFunction = "public.purge_expired_ingestion_proposal_content(uuid,text)";
  const healthRetentionFunctions = [
    "public.purge_expired_health_retention(uuid,text)",
    "public.purge_expired_health_assessments()",
    "public.purge_expired_blocker_age_threshold_audit_events()",
  ];
  const healthDeadlineFunctions = [
    "public.apply_health_retention_policy_deadlines()",
    "public.shorten_health_retention_deadlines(uuid,timestamptz,integer,integer,integer)",
  ];
  expect(revoked).toHaveLength(31);
  expect(
    revoked
      .flatMap((match) => splitFunctionSignatures(match[1]!))
      .sort(),
  ).toEqual(
    [
      ...signatures,
      ...newSignatures,
      ...scalarSignatures,
      ...connectorGuardSignatures,
      ...ingestionSignatures,
      "public.guard_ingestion_reconfiguration_scope()",
      "public.guard_ingestion_retention()",
      reportRetentionFunction,
      evidenceRetentionFunction,
      "public.set_fact_evidence_statement_deadline()",
      "public.guard_fact_evidence_statement_redaction()",
      aiAuditRetentionFunction,
      "public.set_ai_audit_deadline()",
      identityAuditRetentionFunction,
      "public.set_identity_audit_deadline()",
      ingestionRetentionFunction,
      "public.shorten_ingestion_proposal_retention()",
      ...healthRetentionFunctions,
      ...healthDeadlineFunctions,
      ...updateValidators,
      ...updateGuards,
      ...captureGuards,
      ...reassessmentValidators, ...reassessmentGuards,
      ...csvValidators,...csvGuards,
      ...xlsxCodecFunctions,
      ...xlsxGenesisFunctions,
      ...xlsxContextFunctions,
      xlsxRetryFunction,
      ...xlsxWriterApi,
      "public.lock_ingestion_xlsx_preview(uuid,uuid,text,text[],text,integer,integer,text,text)",
      "public.materialize_ingestion_xlsx_fields(uuid,uuid,integer,text,jsonb)",
      "public.require_ingestion_xlsx_preview_complete()",
      xlsxReviewApi,
      "public.verified_ingestion_xlsx_context(uuid)",
      "public.valid_ingestion_xlsx_reviewed_import(uuid)",
      "public.require_ingestion_xlsx_reviewed_import_complete()",
      xlsxReceiptReader,
      "public.can_read_ingestion_xlsx_preview(uuid,uuid,text,text[],integer,integer,uuid[],uuid[],uuid[])",
      xlsxCatalogue,
      xlsxReviewDetails,
      "public.guard_ingestion_configuration()",
      ...sourceObservationApi,
      ...sourceObservationOwner,
      jiraReviewWitness,
    ].sort(),
  );
  const granted = [
    ...sql.matchAll(/GRANT EXECUTE ON FUNCTION ([^;]+) TO pdaa_api;/g),
  ];
  expect(granted).toHaveLength(16);
  expect(granted.flatMap((match) => splitFunctionSignatures(match[1]!)).sort()).toEqual(
    [
      "public.valid_canonical_state_binding(uuid)",
      "public.valid_milestone_consistency_assessment(uuid)",
      "public.valid_milestone_reconciliation_assignment(uuid)",
      "public.valid_milestone_reconciliation_check(uuid)",
      "public.valid_milestone_reconciliation_request(uuid)",
      "public.scalar_reconciliation_identity(uuid)",
      "public.valid_scalar_reconciliation_assignment(uuid)",
      "public.valid_scalar_reconciliation_check(uuid)",
      "public.valid_scalar_reconciliation_request(uuid)",
      ...ingestionSignatures,
      ...updateValidators,
      ...reassessmentValidators,
      ...csvValidators,
      xlsxRetryFunction,
      ...xlsxWriterApi,
      xlsxReviewApi,
      xlsxReceiptReader,
      xlsxCatalogue,
      xlsxReviewDetails,
      "public.lock_update_issuance_gate(uuid)",
      "public.purge_update_capture_content(uuid)",
      ...sourceObservationApi,
      jiraReviewWitness,
    ].sort(),
  );
  const workerGrants = [...sql.matchAll(/GRANT EXECUTE ON FUNCTION ([^;]+) TO pdaa_worker;/g)];
  expect(workerGrants.map((match) => match[1])).toEqual([
    reportRetentionFunction,
    evidenceRetentionFunction,
    aiAuditRetentionFunction,
    identityAuditRetentionFunction,
    ingestionRetentionFunction,
    ...healthRetentionFunctions,
  ]);
  for (const grant of [...granted, ...workerGrants])
    for (const signature of splitFunctionSignatures(grant[1]!)) {
      const revoke = revoked.find((match) =>
        splitFunctionSignatures(match[1]!).includes(signature),
      );
      expect(revoke).toBeDefined();
      expect(revoke!.index).toBeLessThan(grant.index!);
    }
  expect([
    ...sql.matchAll(/^\s*(?:GRANT|REVOKE) [^;]*ON FUNCTION [^;]+;/gm),
  ]).toHaveLength(56);
  expect(sql).toContain(
    "REVOKE ALL ON FUNCTION public.admit_source_observation(uuid,uuid,uuid,uuid,integer,text,uuid) FROM pdaa_source_acceptance;",
  );
  expect(sql).toContain(
    "EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup',to_regprocedure(signature));",
  );
});

it("removes independent column ACL drift before the finite least-privilege grants", async () => {
  const owner = client("pdaa_migrate");
  await applyBusinessTableGrants(owner as unknown as GrantClient);
  const sql = owner.query.mock.calls[2]![0] as string;
  // PostgreSQL table REVOKE also removes corresponding column privileges.
  // https://www.postgresql.org/docs/17/sql-revoke.html
  expect(sql).toContain(
    "REVOKE ALL ON ALL TABLES IN SCHEMA public FROM pdaa_api,pdaa_worker,pdaa_backup",
  );
  expect(sql.indexOf("REVOKE ALL ON ALL TABLES")).toBeLessThan(
    sql.indexOf("GRANT SELECT,INSERT,UPDATE,DELETE"),
  );
  expect(sql).toContain(
    'GRANT UPDATE (sealed) ON "MilestoneReconciliationRequest" TO pdaa_api',
  );
  expect(sql).not.toContain('GRANT UPDATE ("reconciliationCheckId")');
  expect(sql).toContain(
    'GRANT UPDATE (sealed) ON "ScalarReconciliationRequest" TO pdaa_api',
  );
  expect(sql).not.toContain('GRANT UPDATE ("scalarReconciliationCheckId")');
});

it("also rebuilds function permissions for the authorized restore superuser", async () => {
  const owner = client("fixture_admin", true);
  await applyBusinessTableGrants(owner as unknown as GrantClient);
  expect(owner.query.mock.calls[2]![0]).toContain(
    "FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;",
  );
});

it("does not report an unauthorized principal's no-op grants as restored ACLs", async () => {
  const denied = client("pdaa_backup");
  await expect(
    applyBusinessTableGrants(denied as unknown as GrantClient),
  ).rejects.toThrow("Migration owner required");
  expect(denied.query).toHaveBeenCalledTimes(1);
});

it("refuses ACL reconstruction while any business table has the wrong owner", async () => {
  const denied = client("fixture_admin", true, 1);
  await expect(
    applyBusinessTableGrants(denied as unknown as GrantClient),
  ).rejects.toThrow("Unexpected business table owner");
  expect(denied.query).toHaveBeenCalledTimes(2);
});
