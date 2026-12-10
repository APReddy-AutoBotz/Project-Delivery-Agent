import type { Client } from "pg";

export const xlsxReceiptCodecFunctions = Object.freeze([
  "public.ingestion_xlsx_v1_uuid(jsonb)",
  "public.ingestion_xlsx_v1_digest(jsonb)",
  "public.ingestion_xlsx_v1_uint(jsonb,integer)",
  "public.ingestion_xlsx_v1_text(jsonb,integer)",
  "public.ingestion_xlsx_v1_scope(jsonb)",
  "public.ingestion_xlsx_v1_request_hash(jsonb)",
  "public.ingestion_xlsx_v1_outcome(jsonb,integer,jsonb)",
  "public.ingestion_xlsx_v1_context_hash(jsonb)",
  "public.ingestion_xlsx_v1_selection_hash(jsonb,jsonb)",
]);

export const xlsxGenesisFunctions = Object.freeze([
  "public.ingestion_xlsx_v1_state_text(uuid,uuid,integer,jsonb,jsonb,jsonb,jsonb)",
  "public.valid_ingestion_xlsx_mapping(jsonb)",
  "public.guard_ingestion_xlsx_source()",
  "public.guard_ingestion_xlsx_mapping_family()",
  "public.initialize_ingestion_xlsx_head()",
  "public.valid_ingestion_xlsx_genesis(uuid,uuid)",
  "public.require_ingestion_xlsx_genesis()",
  "public.guard_ingestion_xlsx_legacy_write()",
]);

export const xlsxContextFunctions = Object.freeze([
  "public.ingestion_xlsx_overlay(uuid,jsonb,jsonb)",
  "public.valid_ingestion_xlsx_context(uuid)",
  "public.guard_ingestion_xlsx_head_advance()",
  "public.append_ingestion_xlsx_context()",
  "public.guard_ingestion_xlsx_graph_owner()",
  "public.valid_ingestion_xlsx_head(uuid,uuid)",
]);

export const xlsxRetryFunction = "public.probe_ingestion_xlsx_retry(uuid,uuid,text,text[],text,integer,integer,text,integer,text)";
export const xlsxWriterApiFunctions = Object.freeze([
  "public.read_ingestion_xlsx_preview(uuid,uuid,text,text[],text,integer,integer,text,text)",
  "public.finalize_ingestion_xlsx_preview(uuid,uuid,text,text[],text,integer,integer,text,text,integer,text,text,jsonb,jsonb)",
]);
export const xlsxWriterCommitFunction = "public.require_ingestion_xlsx_preview_complete()";
export const xlsxWriterFunctions = Object.freeze([
  ...xlsxWriterApiFunctions,
  xlsxWriterCommitFunction,
  "public.lock_ingestion_xlsx_preview(uuid,uuid,text,text[],text,integer,integer,text,text)",
  "public.materialize_ingestion_xlsx_fields(uuid,uuid,integer,text,jsonb)",
]);

export const xlsxReviewApiFunction = "public.commit_ingestion_xlsx_reviewed_import(uuid,uuid,text,text[],text,uuid,text,integer[],text)";
export const xlsxReviewFunctions = Object.freeze([
  xlsxReviewApiFunction,
  "public.verified_ingestion_xlsx_context(uuid)",
  "public.valid_ingestion_xlsx_reviewed_import(uuid)",
  "public.require_ingestion_xlsx_reviewed_import_complete()",
]);
export const xlsxReceiptReadApi = "public.read_ingestion_xlsx_preview_receipt(uuid,uuid,text,text[],uuid,integer)";
export const xlsxReceiptReadFunctions = Object.freeze([
  xlsxReceiptReadApi,
  "public.can_read_ingestion_xlsx_preview(uuid,uuid,text,text[],integer,integer,uuid[],uuid[],uuid[])",
]);
export const xlsxSourceCatalogueApi = "public.list_ingestion_xlsx_sources(uuid,text,text[],uuid)";
export const xlsxReviewDetailsApi = "public.read_ingestion_xlsx_preview_review_details(uuid,uuid,text,text[],uuid)";

export async function assertBusinessTableOwner(client: Pick<Client, "query">) {
  const principals = (
    await client.query(
      "SELECT current_user AS name,rolsuper FROM pg_roles WHERE rolname=current_user",
    )
  ).rows;
  if (
    principals.length !== 1 ||
    (principals[0].name !== "pdaa_migrate" && !principals[0].rolsuper)
  )
    throw new Error("Migration owner required");
  const invalid = (
    await client.query(`
    SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p')
      AND pg_get_userbyid(c.relowner) <> 'pdaa_migrate'
  `)
  ).rows[0].n;
  if (invalid !== 0) throw new Error("Unexpected business table owner");
}
// NFR-SEC-001, TR-STACK-005: public-table ownership only; also used by upgrades.
export async function applyBusinessTableGrants(client: Pick<Client, "query">) {
  // A read-only principal can receive GRANT/REVOKE warnings without a SQL error.
  // Check authority explicitly so a no-op is never reported as an applied ACL.
  await assertBusinessTableOwner(client);
  await client.query(`
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM pdaa_api,pdaa_worker,pdaa_backup;
    GRANT SELECT,INSERT,UPDATE,DELETE ON "Customer","Portfolio","Project","AccessGrant" TO pdaa_api;
    GRANT SELECT,INSERT ON "ConnectorCredential" TO pdaa_api;
    GRANT UPDATE (envelope,"keyId",revision,state,"rotationOperationId","rotationDeadline","auditEventId","changedBy") ON "ConnectorCredential" TO pdaa_api;
    GRANT SELECT,INSERT ON "AuditEvent" TO pdaa_api;
    DO $report_retention_acl$
    DECLARE
      purge regprocedure := to_regprocedure('public.purge_expired_project_report_content(uuid,text)');
    BEGIN
      IF to_regclass('public."ProjectReportContent"') IS NOT NULL THEN
        IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=purge AND p.prosecdef
          AND p.proowner=to_regrole('pdaa_migrate')
          AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp','TimeZone=UTC']) THEN
          RAISE EXCEPTION 'Invalid report retention function boundary';
        END IF;
        GRANT SELECT,INSERT ON public."ProjectReportContent" TO pdaa_api;
        REVOKE ALL ON FUNCTION public.purge_expired_project_report_content(uuid,text) FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
        GRANT EXECUTE ON FUNCTION public.purge_expired_project_report_content(uuid,text) TO pdaa_worker;
      ELSIF purge IS NOT NULL THEN
        RAISE EXCEPTION 'Missing report content table';
      END IF;
    END $report_retention_acl$;
    DO $evidence_retention_acl$
    DECLARE
      purge regprocedure := to_regprocedure('public.purge_expired_fact_evidence_statements(uuid,text)');
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_catalog.pg_attribute
        WHERE attrelid=to_regclass('public."FactEvidence"') AND attname='statementExpiresAt' AND NOT attisdropped) THEN
        IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=purge AND p.prosecdef
          AND p.proowner=to_regrole('pdaa_migrate')
          AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp','TimeZone=UTC']) THEN
          RAISE EXCEPTION 'Invalid evidence retention function boundary';
        END IF;
        REVOKE ALL ON FUNCTION public.set_fact_evidence_statement_deadline(), public.guard_fact_evidence_statement_redaction(),
          public.purge_expired_fact_evidence_statements(uuid,text) FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
        GRANT EXECUTE ON FUNCTION public.purge_expired_fact_evidence_statements(uuid,text) TO pdaa_worker;
      ELSIF purge IS NOT NULL THEN
        RAISE EXCEPTION 'Missing evidence statement deadline';
      END IF;
    END $evidence_retention_acl$;
    DO $ai_audit_retention_acl$
    DECLARE
      purge regprocedure := to_regprocedure('public.purge_expired_ai_audit_events(uuid,text)');
    BEGIN
      IF to_regclass('public."AuditEvent_ai_expiry_idx"') IS NOT NULL THEN
        IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=purge AND p.prosecdef
          AND p.proowner=to_regrole('pdaa_migrate')
          AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp','TimeZone=UTC']) THEN
          RAISE EXCEPTION 'Invalid AI audit retention function boundary';
        END IF;
        REVOKE ALL ON FUNCTION public.set_ai_audit_deadline(), public.purge_expired_ai_audit_events(uuid,text)
          FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
        GRANT EXECUTE ON FUNCTION public.purge_expired_ai_audit_events(uuid,text) TO pdaa_worker;
      ELSIF purge IS NOT NULL THEN
        RAISE EXCEPTION 'Missing AI audit deadline index';
      END IF;
    END $ai_audit_retention_acl$;
    DO $identity_audit_retention_acl$
    DECLARE
      purge regprocedure := to_regprocedure('public.purge_expired_identity_audit_events(uuid,text)');
    BEGIN
      IF to_regclass('public."AuditEvent_identity_expiry_idx"') IS NOT NULL THEN
        IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=purge AND p.prosecdef
          AND p.proowner=to_regrole('pdaa_migrate')
          AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp','TimeZone=UTC']) THEN
          RAISE EXCEPTION 'Invalid identity audit retention function boundary';
        END IF;
        REVOKE ALL ON FUNCTION public.set_identity_audit_deadline(), public.purge_expired_identity_audit_events(uuid,text)
          FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
        GRANT EXECUTE ON FUNCTION public.purge_expired_identity_audit_events(uuid,text) TO pdaa_worker;
      ELSIF purge IS NOT NULL THEN
        RAISE EXCEPTION 'Missing identity audit deadline index';
      END IF;
    END $identity_audit_retention_acl$;
    GRANT SELECT ON "ServiceHeartbeat" TO pdaa_api;
    GRANT SELECT,INSERT,UPDATE ON "ServiceHeartbeat" TO pdaa_worker;
    GRANT SELECT,INSERT ON "ProjectFact","FactSource","FactSourceAccess","FactEvidence","ProjectFactVersion","FactAppendReceipt" TO pdaa_api;
    GRANT UPDATE (revision) ON "ProjectFact" TO pdaa_api;
    GRANT UPDATE (state,revision) ON "FactSourceAccess" TO pdaa_api;
    GRANT SELECT,INSERT,DELETE ON "FactSourceReader" TO pdaa_api;
    GRANT SELECT,INSERT ON "AuthorityPolicy","AuthorityPolicyRevision","AuthorityPolicyReceipt","FactAuthorityConflict","FactAssessment","FactAssessmentVersion","FactAssessmentConflict" TO pdaa_api;
    GRANT UPDATE (revision) ON "AuthorityPolicy" TO pdaa_api;
    GRANT UPDATE (sealed) ON "FactAssessment" TO pdaa_api;
    GRANT SELECT,INSERT ON "Programme","CanonicalProject","ProjectResponsibility","Sprint","Milestone","WorkItem","RequiredWorkItem","RaidItem","CanonicalSourceMapping","CanonicalCreationReceipt" TO pdaa_api;
    GRANT UPDATE (sealed) ON "CanonicalProject" TO pdaa_api;
    GRANT SELECT,INSERT ON "CanonicalStateBinding","CanonicalStateBindingReceipt","MilestoneConsistencyAssessment","MilestoneConsistencyTarget","MilestoneConsistencyContributorVersion" TO pdaa_api;
    GRANT UPDATE (sealed) ON "CanonicalStateBinding","MilestoneConsistencyAssessment" TO pdaa_api;
    GRANT SELECT,INSERT ON "MilestoneReconciliationRequest","MilestoneReconciliationCheck","MilestoneReconciliationAssignment" TO pdaa_api;
    GRANT UPDATE (sealed) ON "MilestoneReconciliationRequest" TO pdaa_api;
    GRANT SELECT,INSERT ON "ScalarReconciliationRequest","ScalarReconciliationCheck","ScalarReconciliationAssignment" TO pdaa_api;
    GRANT UPDATE (sealed) ON "ScalarReconciliationRequest" TO pdaa_api;
    GRANT SELECT,INSERT ON "IngestionSource","IngestionConfigurationRevision","IngestionConfigurationProject","IngestionConfigurationReader","IngestionRetentionPolicy","IngestionExternalRecord","IngestionFactStream","IngestionSourceRevision","IngestionProposalProjection","IngestionProposalContent","IngestionOperationReceipt","IngestionReceiptProjectScope","IngestionCursorTransition","IngestionRowOutcome","IngestionReviewedImport","IngestionReviewedImportRow" TO pdaa_api;
    REVOKE ALL ON "IngestionCsvHead","IngestionCsvContext" FROM PUBLIC;
    REVOKE ALL ("customerId","sourceId","activationConfigRevision","mappingRevision",dictionary,readiness,revision,"currentReceiptId","stateHash","canonicalHistoryBytes") ON "IngestionCsvHead" FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
    REVOKE ALL ("customerId","sourceId","receiptId","configRevision","mappingRevision",revision,"predecessorReceiptId","predecessorRevision","predecessorHash",rows,"canonicalBytes","stateHash") ON "IngestionCsvContext" FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
    GRANT SELECT,INSERT ON "IngestionCsvHead","IngestionCsvContext" TO pdaa_api;
    GRANT UPDATE (revision,"currentReceiptId","stateHash","canonicalHistoryBytes") ON "IngestionCsvHead" TO pdaa_api;
    REVOKE ALL ON FUNCTION public.valid_ingestion_csv_state(uuid,uuid,integer,jsonb,jsonb),public.ingestion_csv_state_text(uuid,uuid,integer,jsonb,jsonb),public.valid_ingestion_csv_context(uuid),public.valid_ingestion_csv_head(uuid,uuid),public.guard_ingestion_csv_head(),public.initialize_ingestion_csv_head(),public.guard_ingestion_csv_context(),public.require_ingestion_csv_complete(),public.guard_ingestion_receipt(),public.guard_ingestion_reviewed_import(),public.require_ingestion_receipt_complete() FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
    GRANT EXECUTE ON FUNCTION public.valid_ingestion_csv_state(uuid,uuid,integer,jsonb,jsonb),public.ingestion_csv_state_text(uuid,uuid,integer,jsonb,jsonb),public.valid_ingestion_csv_context(uuid),public.valid_ingestion_csv_head(uuid,uuid) TO pdaa_api;
    GRANT SELECT,INSERT ON "ConnectorSyncGrant" TO pdaa_api;
    GRANT UPDATE ("configRevision",revision,active,"changedBy","auditEventId","changedAt") ON "ConnectorSyncGrant" TO pdaa_api;
    GRANT SELECT,INSERT ON "ConnectorSyncJob" TO pdaa_api;
    GRANT UPDATE (state,"resetRequested","resetCompleted",attempts,"availableAt","leaseUntil","completedAt") ON "ConnectorSyncJob" TO pdaa_api;
    GRANT SELECT,INSERT ON "ConnectorWebhookReceipt","IngestionSyncReceiptProjectScope" TO pdaa_api;
    GRANT SELECT,INSERT ON "IngestionProjectReassessment" TO pdaa_api;
    GRANT UPDATE (state,"attemptCount","totalAttempts","recoveryRevision","availableAt","lastReason","claimedGeneration","assessmentId","obligationId","previewId","completedAt","auditEventId") ON "IngestionProjectReassessment" TO pdaa_api;
    REVOKE ALL ON FUNCTION public.valid_ingestion_reassessment_row(public."IngestionProjectReassessment"),public.valid_ingestion_project_reassessment(uuid),public.guard_ingestion_project_reassessment(),public.require_ingestion_reassessment_complete(),public.lock_ingestion_reassessment_preview(),public.reject_ingestion_reassessment_history() FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
    GRANT EXECUTE ON FUNCTION public.valid_ingestion_reassessment_row(public."IngestionProjectReassessment"),public.valid_ingestion_project_reassessment(uuid) TO pdaa_api;
    GRANT SELECT,INSERT ON "HealthAssessment","HealthAssessmentCommandReceipt" TO pdaa_api;
    GRANT SELECT,INSERT,UPDATE ON "HealthAssessmentRetentionPolicy" TO pdaa_api;
    GRANT SELECT,INSERT,UPDATE ON "BlockerAgeThresholdPolicy" TO pdaa_api;
    GRANT SELECT,INSERT,DELETE ON "ConnectorTaskReceipt" TO pdaa_api;
    GRANT UPDATE ("currentConfigRevision","mappingRevision","cursorRevision","syncGeneration","cursorEnvelope","cursorState","healthState","healthCode","healthCheckedAt","lastSuccessReceiptId") ON "IngestionSource" TO pdaa_api;
    GRANT UPDATE (sealed) ON "IngestionConfigurationRevision" TO pdaa_api;
    GRANT UPDATE ("retentionHours",revision,"changedBy","auditEventId","changedAt") ON "IngestionRetentionPolicy" TO pdaa_api;
    GRANT UPDATE (proposals,"redactedAt","redactionAuditEventId") ON "IngestionProposalContent" TO pdaa_api;
    REVOKE ALL ON FUNCTION public.scalar_reconciliation_identity(uuid),public.valid_scalar_reconciliation_assignment(uuid),public.valid_scalar_reconciliation_request(uuid),public.valid_scalar_reconciliation_check(uuid),public.guard_scalar_reconciliation_request(),public.guard_scalar_reconciliation_check(),public.guard_scalar_reconciliation_assignment(),public.require_scalar_reconciliation_complete() FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
    GRANT EXECUTE ON FUNCTION public.scalar_reconciliation_identity(uuid),public.valid_scalar_reconciliation_assignment(uuid),public.valid_scalar_reconciliation_request(uuid),public.valid_scalar_reconciliation_check(uuid) TO pdaa_api;
    REVOKE ALL ON FUNCTION public.valid_ingestion_mapping(jsonb),public.valid_ingestion_receipt(uuid),public.valid_ingestion_proposals(jsonb),public.valid_ingestion_projection_content(uuid,jsonb),public.guard_connector_credential(),public.guard_connector_sync_grant(),public.guard_connector_sync_job(),public.guard_connector_webhook_receipt(),public.guard_ingestion_sync_receipt_scope(),public.guard_connector_task_receipt() FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
    REVOKE ALL ON FUNCTION public.guard_ingestion_reconfiguration_scope(),public.guard_ingestion_retention() FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
    GRANT EXECUTE ON FUNCTION public.valid_ingestion_mapping(jsonb),public.valid_ingestion_receipt(uuid),public.valid_ingestion_proposals(jsonb),public.valid_ingestion_projection_content(uuid,jsonb) TO pdaa_api;
    REVOKE ALL ON FUNCTION public.valid_milestone_reconciliation_assignment(uuid),public.valid_milestone_reconciliation_request(uuid),public.valid_milestone_reconciliation_check(uuid),public.guard_milestone_reconciliation_request(),public.guard_milestone_reconciliation_check(),public.guard_milestone_reconciliation_assignment(),public.require_milestone_reconciliation_complete() FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
    GRANT EXECUTE ON FUNCTION public.valid_milestone_reconciliation_assignment(uuid),public.valid_milestone_reconciliation_request(uuid),public.valid_milestone_reconciliation_check(uuid) TO pdaa_api;
    -- pg_restore --no-acl recreates the default PUBLIC function EXECUTE grant.
    -- Rebuild migration 5's finite function boundary before its two API grants.
    REVOKE ALL ON FUNCTION public.guard_project_fact_revision(),public.guard_fact_version_append(),public.guard_authority_policy(),public.valid_canonical_state_binding(uuid),public.guard_canonical_state_binding(),public.guard_canonical_state_binding_receipt(),public.require_canonical_state_binding_sealed(),public.valid_milestone_consistency_assessment(uuid),public.guard_assessment_header(),public.guard_milestone_consistency_header(),public.guard_milestone_consistency_child(),public.require_milestone_consistency_sealed(),public.reject_direct_fact_revision(),public.guard_fact_source_birth() FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
    GRANT EXECUTE ON FUNCTION public.valid_canonical_state_binding(uuid),public.valid_milestone_consistency_assessment(uuid) TO pdaa_api;
    -- EXEC-015: rebuild the existing update boundary after upgrade/restore.
    GRANT SELECT,INSERT,UPDATE ON "ProjectUpdatePolicy" TO pdaa_api;
    GRANT SELECT,INSERT ON "ProjectUpdatePolicyRevision","ProjectUpdateAssessment","ProjectUpdateObligation","ProjectUpdatePreview","ScheduleHealthPolicyRevision" TO pdaa_api;
    GRANT UPDATE (state,"supersededAt") ON "ProjectUpdateObligation" TO pdaa_api;
    GRANT UPDATE (state) ON "ProjectUpdatePreview" TO pdaa_api;
    REVOKE ALL ON FUNCTION public.valid_project_update_facts(jsonb),public.project_update_json_has_values(jsonb),public.valid_project_update_cadence_offsets(smallint[]),public.prevent_project_update_immutable_rewrite(),public.guard_project_update_preview(),public.guard_project_update_obligation() FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
    GRANT EXECUTE ON FUNCTION public.valid_project_update_facts(jsonb),public.project_update_json_has_values(jsonb),public.valid_project_update_cadence_offsets(smallint[]) TO pdaa_api;
    GRANT SELECT,INSERT ON "ProjectUpdateEngagement","ProjectUpdateStage","ProjectUpdateOutbox","ProjectUpdateDispatchAttempt" TO pdaa_api;
    GRANT UPDATE ("ownerSubject",generation,state,"auditEventId","changedAt","sourceSatisfiedFactTypes","sourceAssessmentId","sourceAssessedAt") ON "ProjectUpdateEngagement" TO pdaa_api;
    GRANT UPDATE (state,"claimGeneration","availableAt","leaseUntil","handoffAt","completedAt",reason,"auditEventId") ON "ProjectUpdateOutbox" TO pdaa_api;
    -- Trigger guards remain private; the worker has no business-table access.
    REVOKE ALL ON FUNCTION public.guard_update_engagement_storage(),public.reject_update_engagement_history(),public.guard_update_stage_snapshot(),public.guard_update_outbox(),public.guard_update_attempt_insert(),public.require_update_stage_outbox(),public.record_update_dispatch_attempt() FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
    GRANT SELECT ON "ProjectUpdateIssuanceGate" TO pdaa_api;
    GRANT SELECT,INSERT ON "ProjectUpdateCapturedRequest","ProjectUpdateInvitation","ProjectUpdateResponse","ProjectUpdateRequestContent","ProjectUpdateResponseContent" TO pdaa_api;
    REVOKE ALL ON FUNCTION public.guard_update_issuance_gate(),public.guard_update_capture_birth(),public.guard_update_invitation_birth(),public.guard_update_response_birth(),public.guard_update_capture_content(),public.require_update_capture_complete(),public.lock_update_issuance_gate(uuid),public.purge_update_capture_content(uuid) FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
    GRANT EXECUTE ON FUNCTION public.lock_update_issuance_gate(uuid),public.purge_update_capture_content(uuid) TO pdaa_api;
    GRANT SELECT ON ALL TABLES IN SCHEMA public TO pdaa_backup;
    -- Restore discards function ACLs. Recreate the worker-only entry point when installed.
    DO $ingestion_retention_acl$
    DECLARE
      target regprocedure := to_regprocedure('public.purge_expired_ingestion_proposal_content(uuid,text)');
      policy_hook regprocedure := to_regprocedure('public.shorten_ingestion_proposal_retention()');
    BEGIN
      IF target IS NOT NULL THEN
        IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=target
          AND p.proowner=to_regrole('pdaa_migrate') AND p.prosecdef
          AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']) THEN
          RAISE EXCEPTION 'Unexpected ingestion retention function boundary';
        END IF;
        REVOKE ALL ON FUNCTION public.purge_expired_ingestion_proposal_content(uuid,text) FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
        GRANT EXECUTE ON FUNCTION public.purge_expired_ingestion_proposal_content(uuid,text) TO pdaa_worker;
      END IF;
      IF policy_hook IS NOT NULL THEN
        IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=policy_hook
          AND p.proowner=to_regrole('pdaa_migrate') AND p.prosecdef
          AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']) THEN
          RAISE EXCEPTION 'Unexpected ingestion retention policy trigger boundary';
        END IF;
        REVOKE ALL ON FUNCTION public.shorten_ingestion_proposal_retention() FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
      END IF;
    END $ingestion_retention_acl$;
    DO $health_retention_acl$
    DECLARE
      target regprocedure := to_regprocedure('public.purge_expired_health_retention(uuid,text)');
      legacy_assessment regprocedure := to_regprocedure('public.purge_expired_health_assessments()');
      legacy_threshold regprocedure := to_regprocedure('public.purge_expired_blocker_age_threshold_audit_events()');
      deadline_hook regprocedure := to_regprocedure('public.apply_health_retention_policy_deadlines()');
      deadline_writer regprocedure := to_regprocedure('public.shorten_health_retention_deadlines(uuid,timestamptz,integer,integer,integer)');
      recorded boolean := false;
      deadlines_recorded boolean := false;
    BEGIN
      IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
        SELECT EXISTS (SELECT 1 FROM public."_prisma_migrations"
          WHERE migration_name='202612070001_scoped_health_retention') INTO recorded;
        SELECT EXISTS (SELECT 1 FROM public."_prisma_migrations"
          WHERE migration_name='202612080002_health_retention_deadlines') INTO deadlines_recorded;
      END IF;
      IF target IS NOT NULL THEN
        IF legacy_assessment IS NOT NULL OR legacy_threshold IS NOT NULL
          OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=target
            AND p.proowner=to_regrole('pdaa_migrate') AND p.prosecdef
            AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp','TimeZone=UTC']) THEN
          RAISE EXCEPTION 'Unexpected health retention function boundary';
        END IF;
        REVOKE ALL ON FUNCTION public.purge_expired_health_retention(uuid,text) FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
        GRANT EXECUTE ON FUNCTION public.purge_expired_health_retention(uuid,text) TO pdaa_worker;
      ELSIF recorded THEN
        RAISE EXCEPTION 'Missing scoped health retention function';
      ELSE
        -- Historical restores retain only the grants their worker version needs.
        IF legacy_assessment IS NOT NULL THEN
          REVOKE ALL ON FUNCTION public.purge_expired_health_assessments() FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
          GRANT EXECUTE ON FUNCTION public.purge_expired_health_assessments() TO pdaa_worker;
        END IF;
        IF legacy_threshold IS NOT NULL THEN
          REVOKE ALL ON FUNCTION public.purge_expired_blocker_age_threshold_audit_events() FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
          GRANT EXECUTE ON FUNCTION public.purge_expired_blocker_age_threshold_audit_events() TO pdaa_worker;
        END IF;
      END IF;
      IF deadline_hook IS NOT NULL OR deadline_writer IS NOT NULL OR deadlines_recorded THEN
        IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=deadline_hook
            AND p.proowner=to_regrole('pdaa_migrate') AND p.prosecdef
            AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp'])
          OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=deadline_writer
            AND p.proowner=to_regrole('pdaa_migrate') AND NOT p.prosecdef
            AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp','TimeZone=UTC'])
          OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
            WHERE t.tgfoid=deadline_hook AND t.tgrelid='public."HealthAssessmentRetentionPolicy"'::regclass
              AND t.tgname='HealthAssessmentRetentionPolicy_deadlines' AND t.tgenabled='O') THEN
          RAISE EXCEPTION 'Unexpected health retention deadline boundary';
        END IF;
        REVOKE ALL ON FUNCTION public.apply_health_retention_policy_deadlines(),
          public.shorten_health_retention_deadlines(uuid,timestamptz,integer,integer,integer)
          FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
      END IF;
    END $health_retention_acl$;
    -- pg_restore --no-acl recreates PUBLIC EXECUTE. Historical rehearsal
    -- prefixes can omit this family only before the recorded migration.
    DO $xlsx_acl$
    DECLARE present integer; owned boolean; recorded boolean := false;
    BEGIN
      SELECT count(p.oid), bool_and(p.proowner=current_user::regrole) INTO present, owned
        FROM unnest(ARRAY[${xlsxReceiptCodecFunctions.map((name) => `'${name}'`).join(",")}]) AS functions(signature)
        JOIN pg_catalog.pg_proc p ON p.oid=to_regprocedure(signature);
      IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
        SELECT EXISTS (SELECT 1 FROM public."_prisma_migrations"
          WHERE migration_name='202611190001_xlsx_receipt_codec') INTO recorded;
      END IF;
      IF present = ${xlsxReceiptCodecFunctions.length} THEN
        IF current_user = 'pdaa_migrate' AND owned IS NOT TRUE THEN
          RAISE EXCEPTION 'Unexpected XLSX receipt codec owner';
        END IF;
        REVOKE ALL ON FUNCTION ${xlsxReceiptCodecFunctions.join(",")} FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
      ELSIF present <> 0 OR recorded THEN
        RAISE EXCEPTION 'Incomplete XLSX receipt codec family';
      END IF;
    END $xlsx_acl$;
    DO $xlsx_genesis_acl$
    DECLARE present integer; owned boolean; has_head boolean; recorded boolean := false;
    BEGIN
      SELECT count(p.oid), bool_and(p.proowner=current_user::regrole) INTO present, owned
        FROM unnest(ARRAY[${xlsxGenesisFunctions.map((name) => `'${name}'`).join(",")}]) AS functions(signature)
        JOIN pg_catalog.pg_proc p ON p.oid=to_regprocedure(signature);
      has_head := to_regclass('public."IngestionXlsxHead"') IS NOT NULL;
      IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
        SELECT EXISTS (SELECT 1 FROM public."_prisma_migrations"
          WHERE migration_name='202611190002_xlsx_source_genesis') INTO recorded;
      END IF;
      IF present = ${xlsxGenesisFunctions.length} AND has_head THEN
        IF current_user = 'pdaa_migrate' AND owned IS NOT TRUE THEN
          RAISE EXCEPTION 'Unexpected XLSX genesis function owner';
        END IF;
        REVOKE ALL ON FUNCTION ${xlsxGenesisFunctions.join(",")},public.guard_ingestion_configuration() FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
        REVOKE ALL ON TABLE public."IngestionXlsxHead" FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
        REVOKE ALL ("customerId","sourceId","activationConfigRevision","mappingRevision",dictionary,"genesisSha256")
          ON public."IngestionXlsxHead" FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
        GRANT SELECT ON public."IngestionXlsxHead" TO pdaa_backup;
      ELSIF present <> 0 OR has_head OR recorded THEN
        RAISE EXCEPTION 'Incomplete XLSX source genesis family';
      END IF;
    END $xlsx_genesis_acl$;
    DO $xlsx_context_acl$
    DECLARE present integer; owned boolean; has_context boolean; recorded boolean := false;
    BEGIN
      SELECT count(p.oid), bool_and(p.proowner=current_user::regrole) INTO present, owned
        FROM unnest(ARRAY[${xlsxContextFunctions.map((name) => `'${name}'`).join(",")}]) AS functions(signature)
        JOIN pg_catalog.pg_proc p ON p.oid=to_regprocedure(signature);
      has_context := to_regclass('public."IngestionXlsxContext"') IS NOT NULL;
      IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
        SELECT EXISTS (SELECT 1 FROM public."_prisma_migrations"
          WHERE migration_name='202611190003_xlsx_preview_context') INTO recorded;
      END IF;
      IF present = ${xlsxContextFunctions.length} AND has_context THEN
        IF current_user = 'pdaa_migrate' AND owned IS NOT TRUE THEN
          RAISE EXCEPTION 'Unexpected XLSX context function owner';
        END IF;
        REVOKE ALL ON FUNCTION ${xlsxContextFunctions.join(",")} FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
        REVOKE ALL ON TABLE public."IngestionXlsxContext" FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
        REVOKE ALL ("customerId","sourceId","receiptId",revision,"predecessorReceiptId","predecessorRevision","predecessorSha256",
          "workbookBytes","workbookSha256","contextSha256",rows,"canonicalBytes","stateSha256")
          ON public."IngestionXlsxContext" FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
        REVOKE ALL (revision,"currentReceiptId","stateSha256","canonicalHistoryBytes")
          ON public."IngestionXlsxHead" FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
        GRANT SELECT ON public."IngestionXlsxContext" TO pdaa_backup;
      ELSIF present <> 0 OR has_context OR recorded THEN
        RAISE EXCEPTION 'Incomplete XLSX context family';
      END IF;
    END $xlsx_context_acl$;
    DO $xlsx_retry_acl$
    DECLARE target oid; correct boolean; recorded boolean := false;
    BEGIN
      target := to_regprocedure('${xlsxRetryFunction}');
      IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
        SELECT EXISTS (SELECT 1 FROM public."_prisma_migrations"
          WHERE migration_name='202611190004_xlsx_preview_retry') INTO recorded;
      END IF;
      IF target IS NULL THEN
        IF recorded THEN RAISE EXCEPTION 'Missing XLSX retry function'; END IF;
      ELSE
        SELECT p.prosecdef AND p.provolatile='v' AND p.proretset
          AND p.proowner=to_regrole('pdaa_migrate') AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
          INTO correct FROM pg_catalog.pg_proc p WHERE p.oid=target;
        IF correct IS NOT TRUE THEN RAISE EXCEPTION 'Unexpected XLSX retry function boundary'; END IF;
        REVOKE ALL ON FUNCTION ${xlsxRetryFunction} FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
        GRANT EXECUTE ON FUNCTION ${xlsxRetryFunction} TO pdaa_api;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc p,
          LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
          WHERE p.oid=target AND acl.grantee<>p.proowner
            AND (acl.grantee<>to_regrole('pdaa_api') OR acl.is_grantable)) THEN
          RAISE EXCEPTION 'Unexpected XLSX retry function privileges';
        END IF;
      END IF;
    END $xlsx_retry_acl$;
    DO $xlsx_writer_acl$
    DECLARE present integer; correct boolean; recorded boolean := false;
    BEGIN
      SELECT count(*),bool_and(p.prosecdef=(entries.signature=ANY(ARRAY[${[...xlsxWriterApiFunctions, xlsxWriterCommitFunction].map((name) => `'${name}'`).join(",")}]))
        AND p.provolatile='v' AND NOT p.proretset AND p.prorettype=
          CASE WHEN entries.signature='${xlsxWriterCommitFunction}' THEN 'trigger'::regtype ELSE 'jsonb'::regtype END
        AND p.proowner=to_regrole('pdaa_migrate') AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp'])
        INTO present,correct
        FROM unnest(ARRAY[${xlsxWriterFunctions.map((name) => `'${name}'`).join(",")}]) entries(signature)
        JOIN pg_catalog.pg_proc p ON p.oid=to_regprocedure(entries.signature);
      IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
        SELECT EXISTS (SELECT 1 FROM public."_prisma_migrations"
          WHERE migration_name='202611190005_xlsx_preview_writer') INTO recorded;
      END IF;
      IF present=0 AND NOT recorded THEN RETURN; END IF;
      IF present<>${xlsxWriterFunctions.length} OR correct IS NOT TRUE THEN
        RAISE EXCEPTION 'Unexpected XLSX writer function boundary';
      END IF;
      REVOKE ALL ON FUNCTION ${xlsxWriterFunctions.join(",")} FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
      GRANT EXECUTE ON FUNCTION ${xlsxWriterApiFunctions.join(",")} TO pdaa_api;
      IF EXISTS (SELECT 1 FROM unnest(ARRAY[${xlsxWriterFunctions.map((name) => `'${name}'`).join(",")}]) entries(signature)
        JOIN pg_catalog.pg_proc p ON p.oid=to_regprocedure(entries.signature)
        CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
        WHERE acl.grantee<>p.proowner
          AND (entries.signature<>ALL(ARRAY[${xlsxWriterApiFunctions.map((name) => `'${name}'`).join(",")}])
            OR acl.grantee<>to_regrole('pdaa_api') OR acl.is_grantable)) THEN
        RAISE EXCEPTION 'Unexpected XLSX writer function privileges';
      END IF;
    END $xlsx_writer_acl$;
    DO $xlsx_review_acl$
    DECLARE
      present integer;
      correct boolean;
      recorded boolean := false;
    BEGIN
      SELECT count(*),bool_and(p.prosecdef=entry.definer AND p.provolatile=entry.volatility::"char"
        AND NOT p.proretset AND p.prorettype=entry.return_type::regtype
        AND p.proowner=to_regrole('pdaa_migrate') AND p.proconfig=entry.settings)
        INTO present,correct
      FROM (VALUES
        ('${xlsxReviewApiFunction}',true,'v','jsonb',ARRAY['search_path=pg_catalog, pg_temp']),
        ('public.verified_ingestion_xlsx_context(uuid)',false,'s','jsonb',ARRAY['search_path=pg_catalog']),
        ('public.valid_ingestion_xlsx_reviewed_import(uuid)',false,'s','boolean',ARRAY['search_path=pg_catalog, pg_temp']),
        ('public.require_ingestion_xlsx_reviewed_import_complete()',true,'v','trigger',ARRAY['search_path=pg_catalog, pg_temp'])
      ) entry(signature,definer,volatility,return_type,settings)
      JOIN pg_catalog.pg_proc p ON p.oid=to_regprocedure(entry.signature);
      IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
        SELECT EXISTS (SELECT 1 FROM public."_prisma_migrations"
          WHERE migration_name='202611190006_xlsx_reviewed_import') INTO recorded;
      END IF;
      IF present=0 AND NOT recorded THEN RETURN; END IF;
      IF present<>${xlsxReviewFunctions.length} OR correct IS NOT TRUE THEN
        RAISE EXCEPTION 'Unexpected XLSX review function boundary';
      END IF;
      REVOKE ALL ON FUNCTION ${xlsxReviewFunctions.join(",")} FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
      GRANT EXECUTE ON FUNCTION ${xlsxReviewApiFunction} TO pdaa_api;
      IF EXISTS (
        SELECT 1 FROM unnest(ARRAY[${xlsxReviewFunctions.map((name) => "'" + name + "'").join(",")}]) entries(signature)
        JOIN pg_catalog.pg_proc p ON p.oid=to_regprocedure(entries.signature)
        CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
        WHERE acl.grantee<>p.proowner AND (entries.signature<>'${xlsxReviewApiFunction}'
          OR acl.grantee<>to_regrole('pdaa_api') OR acl.is_grantable)
      ) THEN RAISE EXCEPTION 'Unexpected XLSX review function privileges'; END IF;
    END $xlsx_review_acl$;
    DO $xlsx_receipt_read_acl$
    DECLARE
      present integer;
      correct boolean;
      recorded boolean := false;
    BEGIN
      SELECT count(*),bool_and(p.prosecdef=entry.definer AND p.provolatile=entry.volatility::"char"
        AND NOT p.proretset AND p.prorettype=entry.return_type::regtype
        AND p.proowner=to_regrole('pdaa_migrate') AND p.proconfig=entry.settings)
        INTO present,correct
      FROM (VALUES
        ('${xlsxReceiptReadApi}',true,'v','jsonb',ARRAY['search_path=pg_catalog, pg_temp','DateStyle=ISO, YMD','TimeZone=UTC']),
        ('${xlsxReceiptReadFunctions[1]}',false,'s','boolean',ARRAY['search_path=pg_catalog'])
      ) entry(signature,definer,volatility,return_type,settings)
      JOIN pg_catalog.pg_proc p ON p.oid=to_regprocedure(entry.signature);
      IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
        SELECT EXISTS (SELECT 1 FROM public."_prisma_migrations"
          WHERE migration_name='202611190007_xlsx_preview_receipt_read') INTO recorded;
      END IF;
      IF present=0 AND NOT recorded THEN RETURN; END IF;
      IF present<>${xlsxReceiptReadFunctions.length} OR correct IS NOT TRUE THEN
        RAISE EXCEPTION 'Unexpected XLSX receipt read function boundary';
      END IF;
      REVOKE ALL ON FUNCTION ${xlsxReceiptReadFunctions.join(",")} FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
      GRANT EXECUTE ON FUNCTION ${xlsxReceiptReadApi} TO pdaa_api;
      IF EXISTS (
        SELECT 1 FROM unnest(ARRAY[${xlsxReceiptReadFunctions.map((name) => "'" + name + "'").join(",")}]) entries(signature)
        JOIN pg_catalog.pg_proc p ON p.oid=to_regprocedure(entries.signature)
        CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
        WHERE acl.grantee<>p.proowner AND (entries.signature<>'${xlsxReceiptReadApi}'
          OR acl.grantee<>to_regrole('pdaa_api') OR acl.is_grantable)
      ) THEN RAISE EXCEPTION 'Unexpected XLSX receipt read function privileges'; END IF;
    END $xlsx_receipt_read_acl$;
    DO $xlsx_catalogue_acl$
    DECLARE
      catalogue regprocedure := to_regprocedure('${xlsxSourceCatalogueApi}');
      recorded boolean := false;
    BEGIN
      IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
        SELECT EXISTS (SELECT 1 FROM public."_prisma_migrations"
          WHERE migration_name='202611190008_xlsx_source_catalogue') INTO recorded;
      END IF;
      IF catalogue IS NULL AND NOT recorded THEN RETURN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=catalogue
        AND p.prosecdef AND p.provolatile='s' AND NOT p.proretset AND p.prorettype='jsonb'::regtype
        AND p.proowner=to_regrole('pdaa_migrate') AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp'])
      THEN RAISE EXCEPTION 'Unexpected XLSX source catalogue function boundary'; END IF;
      REVOKE ALL ON FUNCTION ${xlsxSourceCatalogueApi} FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
      GRANT EXECUTE ON FUNCTION ${xlsxSourceCatalogueApi} TO pdaa_api;
      IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
        CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
        WHERE p.oid=catalogue AND acl.grantee<>p.proowner
          AND (acl.grantee<>to_regrole('pdaa_api') OR acl.is_grantable))
      THEN RAISE EXCEPTION 'Unexpected XLSX source catalogue function privileges'; END IF;
    END $xlsx_catalogue_acl$;
    DO $xlsx_review_details_acl$
    DECLARE
      review_details regprocedure := to_regprocedure('${xlsxReviewDetailsApi}');
      recorded boolean := false;
    BEGIN
      IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
        SELECT EXISTS (SELECT 1 FROM public."_prisma_migrations"
          WHERE migration_name='202611200001_xlsx_preview_review_details') INTO recorded;
      END IF;
      IF review_details IS NULL AND NOT recorded THEN RETURN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=review_details
        AND p.prosecdef AND p.provolatile='v' AND NOT p.proretset AND p.prorettype='jsonb'::regtype
        AND p.proowner=to_regrole('pdaa_migrate')
        AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp','DateStyle=ISO, YMD','TimeZone=UTC'])
      THEN RAISE EXCEPTION 'Unexpected XLSX review details function boundary'; END IF;
      REVOKE ALL ON FUNCTION ${xlsxReviewDetailsApi} FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
      GRANT EXECUTE ON FUNCTION ${xlsxReviewDetailsApi} TO pdaa_api;
      IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
        CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
        WHERE p.oid=review_details AND acl.grantee<>p.proowner
          AND (acl.grantee<>to_regrole('pdaa_api') OR acl.is_grantable))
      THEN RAISE EXCEPTION 'Unexpected XLSX review details function privileges'; END IF;
    END $xlsx_review_details_acl$;
    DO $connector_page_dispatch_acl$
    DECLARE
      bind_claim regprocedure := to_regprocedure('public.bind_connector_task_claim(uuid,uuid,integer,uuid)');
      record_page regprocedure := to_regprocedure('public.record_connector_page_dispatch(uuid)');
      validate_page regprocedure := to_regprocedure('public.valid_connector_page_dispatch(uuid)');
      source_input regprocedure := to_regprocedure('public.resolve_source_observation_input(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)');
      admit_observation regprocedure := to_regprocedure('public.admit_source_observation(uuid,uuid,uuid,uuid,integer,text,uuid)');
      authority_commit regprocedure := to_regprocedure('public.require_authority_published()');
      canonical_commit regprocedure := to_regprocedure('public.require_canonical_state_binding_sealed()');
      canonical_validator regprocedure := to_regprocedure('public.valid_canonical_state_binding(uuid)');
      validate_witness regprocedure := to_regprocedure('public.valid_source_observation_witness(uuid)');
      guard_observation regprocedure := to_regprocedure('public.guard_source_observation_insert()');
      require_witness regprocedure := to_regprocedure('public.require_source_observation_witness()');
      read_origins regprocedure := to_regprocedure('public.read_source_authority_origins(uuid,uuid,text,text[],uuid[])');
      assessment_validator regprocedure := to_regprocedure('public.valid_fact_assessment(uuid)');
      conflict_validator regprocedure := to_regprocedure('public.valid_authority_conflict(uuid)');
      admission_functions text[] := ARRAY[
        'public.approve_source_observation(uuid,uuid,uuid,uuid,uuid,text,jsonb,jsonb,text,integer,text,uuid)',
        'public.valid_source_observation_structure(uuid)',
        'public.valid_source_canonical_birth(uuid)',
        'public.valid_source_admission_binding(uuid)',
        'public.source_admission_selector(jsonb,text,uuid)',
        'public.source_admission_expiry(jsonb,timestamptz,timestamptz)',
        'public.guard_source_admission_binding()',
        'public.require_source_admission_binding()',
        'public.guard_source_authority_activation()',
        'public.require_source_authority_witness()',
        'public.require_source_admission_command()',
        'public.valid_source_admission_command(uuid)',
        'public.source_admission_outcome(public."SourceAdmissionBindingRevision",uuid,integer)',
        'public.valid_source_authority_publication(uuid)',
        'public.source_observation_read_allowed(uuid,text,timestamptz)',
        'public.guard_mixed_assessment_access()'
      ];
      signature text;
      recorded boolean := false;
    BEGIN
      IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
        SELECT EXISTS (SELECT 1 FROM public."_prisma_migrations"
          WHERE migration_name='202611210001_connector_page_dispatch') INTO recorded;
      END IF;
      IF bind_claim IS NULL AND record_page IS NULL AND validate_page IS NULL AND source_input IS NULL
         AND admit_observation IS NULL AND validate_witness IS NULL AND guard_observation IS NULL AND require_witness IS NULL
         AND read_origins IS NULL
         AND to_regclass('public."ConnectorPageDispatch"') IS NULL AND to_regclass('public."SourceObservationWitness"') IS NULL
         AND to_regclass('public."SourceAdmissionBindingRevision"') IS NULL AND to_regclass('public."SourceAdmissionCommand"') IS NULL
         AND NOT EXISTS (SELECT 1 FROM unnest(admission_functions) f WHERE to_regprocedure(f) IS NOT NULL)
         AND NOT recorded THEN RETURN; END IF;
      IF to_regclass('public."ConnectorPageDispatch"') IS NULL OR to_regclass('public."SourceObservationWitness"') IS NULL
         OR to_regclass('public."SourceAdmissionBindingRevision"') IS NULL OR to_regclass('public."SourceAdmissionCommand"') IS NULL OR 2<>(
        SELECT count(*) FROM pg_catalog.pg_proc p WHERE p.oid IN (bind_claim,record_page)
          AND p.prosecdef AND p.provolatile='v' AND NOT p.proretset AND p.prorettype='void'::regtype
          AND p.proowner=to_regrole('pdaa_migrate') AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
      ) OR NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=validate_page
          AND NOT p.prosecdef AND p.provolatile='s' AND NOT p.proretset AND p.prorettype='boolean'::regtype
          AND p.proowner=to_regrole('pdaa_migrate')
      ) OR NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=source_input
          AND NOT p.prosecdef AND p.provolatile='v' AND NOT p.proretset AND p.prorettype='jsonb'::regtype
          AND p.proowner=to_regrole('pdaa_migrate')
          AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp','TimeZone=UTC','DateStyle=ISO, YMD']
      ) OR NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=read_origins AND p.prosecdef AND p.provolatile='v'
          AND p.proretset AND p.prorettype='record'::regtype AND p.proowner=to_regrole('pdaa_migrate')
          AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
      ) OR 9<>(
        SELECT count(*) FROM pg_catalog.pg_proc p WHERE p.proowner=to_regrole('pdaa_migrate')
          AND NOT p.proretset AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
          AND ((p.oid=admit_observation AND p.prosecdef AND p.provolatile='v' AND p.prorettype='jsonb'::regtype)
            OR (p.oid=validate_witness AND NOT p.prosecdef AND p.provolatile='s' AND p.prorettype='boolean'::regtype)
            OR (p.oid=canonical_validator AND p.prosecdef AND p.provolatile='s' AND p.prorettype='boolean'::regtype)
            OR (p.oid IN (assessment_validator,conflict_validator) AND p.prosecdef AND p.provolatile='s' AND p.prorettype='boolean'::regtype)
            OR (p.oid IN (guard_observation,require_witness,authority_commit,canonical_commit) AND p.prorettype='trigger'::regtype
              AND p.prosecdef=(p.oid<>guard_observation)))
      ) THEN RAISE EXCEPTION 'Unexpected connector dispatch or source observation boundary'; END IF;
      REVOKE ALL ON "ConnectorPageDispatch" FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
      REVOKE ALL ("receiptId","customerId","sourceId","jobId","claimGeneration","taskDigest")
        ON "ConnectorPageDispatch" FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
      GRANT SELECT ON "ConnectorPageDispatch" TO pdaa_backup;
      REVOKE ALL ON "SourceObservationWitness" FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
      REVOKE ALL ("versionId","customerId","projectId","bindingId","admissionRevisionId","factId","sourceId","evidenceId",
        "ingestionStreamId","sourceRevisionId","auditEventId","rootCommandId","admittedAt","admittedBy",input)
        ON "SourceObservationWitness" FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
      GRANT SELECT ON "SourceObservationWitness" TO pdaa_backup;
      REVOKE ALL ON "SourceAdmissionBindingRevision" FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
      REVOKE ALL (id,"customerId","projectId","bindingId","factId","factType","ingestionSourceId","recordId",
        "streamId","sourceKind","configRevision","mappingRevision",revision,"snapshotField","stateMapping",
        "factSourceId","reservationId","previousPolicyRevision","policyRevisionId",definition,"approvedBy","approvedAt","approvalAuditId",
        "existingBindingId","targetKind","targetMilestoneId","targetWorkItemId")
        ON "SourceAdmissionBindingRevision" FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
      GRANT SELECT ON "SourceAdmissionBindingRevision" TO pdaa_backup;
      REVOKE ALL ON "SourceAdmissionCommand" FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
      REVOKE ALL (id,"customerId","projectId","ingestionSourceId","admissionRevisionId","versionId","inputReceiptId",ordinal,"commandKey","correlationId")
        ON "SourceAdmissionCommand" FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
      GRANT SELECT ON "SourceAdmissionCommand" TO pdaa_backup;
      FOREACH signature IN ARRAY admission_functions LOOP
        IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=to_regprocedure(signature)
          AND p.proowner=to_regrole('pdaa_migrate')
          AND p.prosecdef=(signature IN ('public.require_source_admission_command()','public.require_source_authority_witness()',
            'public.guard_mixed_assessment_access()'))
          AND p.proretset=(signature='public.source_admission_outcome(public."SourceAdmissionBindingRevision",uuid,integer)')
          AND p.proconfig[1]='search_path=pg_catalog, pg_temp')
        THEN RAISE EXCEPTION 'Unexpected source admission helper boundary'; END IF;
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup',to_regprocedure(signature));
      END LOOP;
      REVOKE ALL ON FUNCTION public.bind_connector_task_claim(uuid,uuid,integer,uuid),
        public.record_connector_page_dispatch(uuid),public.valid_connector_page_dispatch(uuid),
        public.resolve_source_observation_input(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb),
        public.admit_source_observation(uuid,uuid,uuid,uuid,integer,text,uuid),
        public.valid_source_observation_witness(uuid),public.guard_source_observation_insert(),
        public.require_source_observation_witness(),public.require_authority_published(),public.require_canonical_state_binding_sealed(),
        public.read_source_authority_origins(uuid,uuid,text,text[],uuid[]),public.valid_fact_assessment(uuid),
        public.valid_authority_conflict(uuid)
        FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
      IF to_regrole('pdaa_source_acceptance') IS NOT NULL THEN
        REVOKE ALL ON FUNCTION public.admit_source_observation(uuid,uuid,uuid,uuid,integer,text,uuid) FROM pdaa_source_acceptance;
      END IF;
      GRANT EXECUTE ON FUNCTION public.bind_connector_task_claim(uuid,uuid,integer,uuid),
        public.record_connector_page_dispatch(uuid),public.read_source_authority_origins(uuid,uuid,text,text[],uuid[]),
        public.valid_fact_assessment(uuid),public.valid_authority_conflict(uuid) TO pdaa_api;
    END $connector_page_dispatch_acl$;
    DO $jira_comment_review_acl$
    DECLARE witness regprocedure := to_regprocedure('public.valid_jira_comment_review_page(uuid,uuid,uuid,uuid)');
    BEGIN
      IF witness IS NULL THEN RETURN; END IF;
      IF NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=witness AND p.proowner=to_regrole('pdaa_migrate')
          AND p.prosecdef AND p.provolatile='s' AND p.proconfig[1]='search_path=pg_catalog, pg_temp'
      ) THEN RAISE EXCEPTION 'Unexpected Jira review witness boundary'; END IF;
      REVOKE ALL ON FUNCTION public.valid_jira_comment_review_page(uuid,uuid,uuid,uuid)
        FROM PUBLIC,pdaa_api,pdaa_worker,pdaa_backup;
      GRANT EXECUTE ON FUNCTION public.valid_jira_comment_review_page(uuid,uuid,uuid,uuid) TO pdaa_api;
    END $jira_comment_review_acl$
  `);
}
