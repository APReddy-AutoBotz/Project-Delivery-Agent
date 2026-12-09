-- AC-AUD-001 / FR-AUD-003: attribute administrative ingestion changes.
-- Preserve exact validation and accept earlier records without actorKind.

CREATE OR REPLACE FUNCTION public.guard_ingestion_source() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE cfg public."IngestionConfigurationRevision"%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Ingestion source identity is immutable'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW."currentConfigRevision" IS NOT NULL OR NEW."mappingRevision"<>0 OR NEW."cursorRevision"<>0 OR NEW."syncGeneration"<>1 THEN RAISE EXCEPTION 'Invalid initial ingestion source'; END IF;
    RETURN NEW;
  END IF;
  IF ROW(NEW.id,NEW."customerId",NEW."sourceType",NEW.origin,NEW."createdAt") IS DISTINCT FROM ROW(OLD.id,OLD."customerId",OLD."sourceType",OLD.origin,OLD."createdAt") THEN RAISE EXCEPTION 'Ingestion source identity is immutable'; END IF;
  IF NEW."currentConfigRevision" IS DISTINCT FROM OLD."currentConfigRevision" OR NEW."mappingRevision" IS DISTINCT FROM OLD."mappingRevision" THEN
    IF (OLD."currentConfigRevision" IS NULL AND (NEW."currentConfigRevision"<>1 OR NEW."mappingRevision"<>1)) OR (OLD."currentConfigRevision" IS NOT NULL AND NEW."currentConfigRevision"<>OLD."currentConfigRevision"+1) THEN RAISE EXCEPTION 'Invalid ingestion configuration revision'; END IF;
    SELECT * INTO cfg FROM public."IngestionConfigurationRevision" WHERE "customerId"=NEW."customerId" AND "sourceId"=NEW.id AND revision=NEW."currentConfigRevision" AND sealed;
    IF NOT FOUND OR cfg."mappingRevision"<>NEW."mappingRevision" OR NEW."mappingRevision"<OLD."mappingRevision" OR NEW."mappingRevision">OLD."mappingRevision"+1
      OR NOT EXISTS (
        SELECT 1 FROM public."AuditEvent" a
        WHERE a.id=cfg."auditEventId" AND a."customerId"=cfg."customerId" AND a.actor=cfg."changedBy"
          AND a.event='ingestion.configuration.changed' AND a."occurredAt"=cfg."createdAt"
          AND (a.detail-'actorKind'-'actorSource')=jsonb_build_object('sourceId',NEW.id,'configRevision',cfg.revision,'mappingRevision',cfg."mappingRevision")
          AND ((NOT (a.detail ? 'actorSource') AND coalesce(a.detail->'actorKind','"human"'::jsonb)='"human"'::jsonb)
            OR (a.detail->'actorKind'='"human"'::jsonb AND a.detail->'actorSource'='"operator_manifest"'::jsonb
              AND session_user='pdaa_migrate' AND current_user='pdaa_migrate'))
      ) THEN RAISE EXCEPTION 'Invalid ingestion mapping revision'; END IF;
    IF OLD."currentConfigRevision" IS NOT NULL AND EXISTS (
      SELECT 1 FROM public."IngestionConfigurationRevision" prev
      WHERE prev."customerId"=OLD."customerId" AND prev."sourceId"=OLD.id AND prev.revision=OLD."currentConfigRevision"
        AND ((prev.mapping IS DISTINCT FROM cfg.mapping AND cfg."mappingRevision"<>prev."mappingRevision"+1)
          OR (prev.mapping IS NOT DISTINCT FROM cfg.mapping AND cfg."mappingRevision"<>prev."mappingRevision"))) THEN RAISE EXCEPTION 'Mapping revision does not match mapping semantics'; END IF;
    IF NEW."cursorRevision"<>OLD."cursorRevision" OR NEW."syncGeneration"<>OLD."syncGeneration" OR NEW."cursorEnvelope" IS NOT NULL OR NEW."cursorState"<>'RESET_REQUIRED' THEN RAISE EXCEPTION 'Configuration change must fence the current cursor'; END IF;
  ELSE
    IF NEW."cursorRevision" NOT IN (OLD."cursorRevision",OLD."cursorRevision"+1) OR NEW."syncGeneration" NOT IN (OLD."syncGeneration",OLD."syncGeneration"+1) THEN RAISE EXCEPTION 'Invalid cursor revision'; END IF;
    IF NEW."syncGeneration"=OLD."syncGeneration"+1 AND (NEW."cursorRevision"<>OLD."cursorRevision"+1 OR NEW."cursorEnvelope" IS NOT NULL OR NEW."cursorState"<>'READY') THEN RAISE EXCEPTION 'Invalid cursor reset'; END IF;
    IF NEW."syncGeneration"=OLD."syncGeneration" AND NEW."cursorRevision"=OLD."cursorRevision" AND ROW(NEW."cursorEnvelope",NEW."cursorState") IS DISTINCT FROM ROW(OLD."cursorEnvelope",OLD."cursorState") THEN RAISE EXCEPTION 'Cursor content requires a revision'; END IF;
    IF NEW."cursorRevision"=OLD."cursorRevision"+1 AND NOT EXISTS (
      SELECT 1 FROM public."IngestionCursorTransition" t
      JOIN public."IngestionOperationReceipt" r ON r.id=t."receiptId" AND r."customerId"=t."customerId" AND r."sourceId"=t."sourceId"
      WHERE t."customerId"=NEW."customerId" AND t."sourceId"=NEW.id AND t."generationBefore"=OLD."syncGeneration" AND t."generationAfter"=NEW."syncGeneration" AND t."cursorRevisionBefore"=OLD."cursorRevision" AND t."cursorRevisionAfter"=NEW."cursorRevision" AND t."stateAfter"=NEW."cursorState" AND t."cursorEnvelopeHash" IS NOT DISTINCT FROM CASE WHEN NEW."cursorEnvelope" IS NULL THEN NULL ELSE encode(sha256(convert_to(NEW."cursorEnvelope",'UTF8')),'hex') END
        AND ((r.kind='SYNC_RESET' AND NEW."lastSuccessReceiptId" IS NOT DISTINCT FROM OLD."lastSuccessReceiptId") OR (r.kind='CONNECTOR_PAGE' AND NEW."lastSuccessReceiptId"=r.id))
    ) THEN RAISE EXCEPTION 'Cursor advance requires an exact operation receipt'; END IF;
  END IF;
  IF NEW."healthState" NOT IN ('UNKNOWN','HEALTHY','DEGRADED','FAILED') OR NEW."healthCode" NOT IN ('NONE','INVALID_CREDENTIALS','EXPIRED_CREDENTIALS','PERMISSION_DENIED','RATE_LIMITED','TEMPORARILY_UNAVAILABLE','INVALID_RESPONSE','NOT_FOUND','UNKNOWN_OUTCOME','INTEGRITY_CONFLICT','CURSOR_CONFLICT') THEN RAISE EXCEPTION 'Invalid ingestion health'; END IF;
  IF ROW(NEW."healthState",NEW."healthCode",NEW."healthCheckedAt") IS DISTINCT FROM ROW(OLD."healthState",OLD."healthCode",OLD."healthCheckedAt") AND NOT EXISTS (
    SELECT 1 FROM public."AuditEvent" a WHERE a."customerId"=NEW."customerId" AND a.event='ingestion.health.updated' AND a."occurredAt"=NEW."healthCheckedAt" AND a.detail=jsonb_build_object('sourceId',NEW.id,'state',NEW."healthState",'code',NEW."healthCode")
      AND (
        (a.actor IS NOT NULL AND a.actor<>'connector:jira-runtime' AND NOT EXISTS (SELECT 1 FROM public."IngestionConfigurationProject" cp JOIN public."Project" p ON p."customerId"=cp."customerId" AND p.id=cp."projectId"
          WHERE cp."customerId"=NEW."customerId" AND cp."sourceId"=NEW.id AND cp."configRevision"=NEW."currentConfigRevision"
            AND (NOT EXISTS (SELECT 1 FROM public."IngestionConfigurationReader" cr WHERE cr."customerId"=cp."customerId" AND cr."sourceId"=cp."sourceId" AND cr."configRevision"=cp."configRevision" AND cr."projectId"=cp."projectId" AND cr.subject=a.actor)
              OR NOT EXISTS (SELECT 1 FROM public."AccessGrant" g WHERE g."customerId"=cp."customerId" AND g.subject=a.actor AND g.role IN ('project_manager','portfolio_manager','pmo_admin') AND ((g."scopeType"='project' AND g."scopeId"=p.id) OR (g."scopeType"='portfolio' AND g."scopeId"=p."portfolioId"))))))
        OR (a.actor='connector:jira-runtime' AND EXISTS (SELECT 1 FROM public."ConnectorSyncJob" j WHERE j."customerId"=NEW."customerId" AND j."sourceId"=NEW.id AND j."configRevision"=NEW."currentConfigRevision" AND j."mappingRevision"=NEW."mappingRevision" AND j.state IN ('RUNNING','READY','FAILED','COMPLETED'))
          AND NOT EXISTS (SELECT 1 FROM public."IngestionConfigurationProject" cp WHERE cp."customerId"=NEW."customerId" AND cp."sourceId"=NEW.id AND cp."configRevision"=NEW."currentConfigRevision"
            AND NOT EXISTS (SELECT 1 FROM public."ConnectorSyncGrant" g WHERE g."customerId"=cp."customerId" AND g."sourceId"=cp."sourceId" AND g."projectId"=cp."projectId" AND g."configRevision"=cp."configRevision" AND g.active)))
      )
  ) THEN RAISE EXCEPTION 'Ingestion health update lacks current source and project authorization'; END IF;
  IF NEW."lastSuccessReceiptId" IS DISTINCT FROM OLD."lastSuccessReceiptId" AND NEW."lastSuccessReceiptId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public."IngestionOperationReceipt" r WHERE r.id=NEW."lastSuccessReceiptId" AND r."customerId"=NEW."customerId" AND r."sourceId"=NEW.id AND r.kind IN ('CONNECTOR_PAGE','CONNECTOR_EVENT')) THEN RAISE EXCEPTION 'Invalid last successful ingestion receipt'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.guard_connector_sync_grant() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE project_row public."Project"%ROWTYPE; source_row public."IngestionSource"%ROWTYPE; admin_row public."AccessGrant"%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Connector sync grant history is retained'; END IF;
  SELECT * INTO project_row FROM public."Project" WHERE "customerId"=NEW."customerId" AND id=NEW."projectId" FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Connector sync scope unavailable'; END IF;
  SELECT * INTO source_row FROM public."IngestionSource" WHERE "customerId"=NEW."customerId" AND id=NEW."sourceId" FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Connector sync scope unavailable'; END IF;
  IF NEW.active AND (source_row."currentConfigRevision" IS DISTINCT FROM NEW."configRevision" OR NOT EXISTS (SELECT 1 FROM public."IngestionConfigurationProject" cp WHERE cp."customerId"=NEW."customerId" AND cp."sourceId"=NEW."sourceId" AND cp."configRevision"=NEW."configRevision" AND cp."projectId"=NEW."projectId")) THEN RAISE EXCEPTION 'Connector sync grant is outside current configuration'; END IF;
  SELECT * INTO admin_row FROM public."AccessGrant" g WHERE g."customerId"=NEW."customerId" AND g.subject=NEW."changedBy" AND g.role='pmo_admin' AND ((g."scopeType"='project' AND g."scopeId"=NEW."projectId") OR (g."scopeType"='portfolio' AND g."scopeId"=project_row."portfolioId")) ORDER BY g.id LIMIT 1 FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Connector sync grant requires current administrator scope'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.revision<>1 OR NOT NEW.active THEN RAISE EXCEPTION 'Invalid connector sync grant creation'; END IF;
  ELSE
    IF ROW(NEW.id,NEW."customerId",NEW."sourceId",NEW."projectId") IS DISTINCT FROM ROW(OLD.id,OLD."customerId",OLD."sourceId",OLD."projectId") OR NEW.revision<>OLD.revision+1 OR (OLD.active AND NOT NEW.active AND NEW."configRevision"<>OLD."configRevision") THEN RAISE EXCEPTION 'Invalid connector sync grant transition'; END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public."AuditEvent" a WHERE a.id=NEW."auditEventId" AND a."customerId"=NEW."customerId" AND a.actor=NEW."changedBy" AND a.event=CASE WHEN NEW.active THEN 'ingestion.sync_scope.granted' ELSE 'ingestion.sync_scope.revoked' END AND a."occurredAt"=NEW."changedAt" AND (a.detail-'actorKind')=jsonb_build_object('sourceId',NEW."sourceId",'projectId',NEW."projectId",'configRevision',NEW."configRevision",'revision',NEW.revision,'active',NEW.active)
      AND coalesce(a.detail->'actorKind','"human"'::jsonb)='"human"'::jsonb) THEN RAISE EXCEPTION 'Connector sync grant update lacks audit'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.guard_ingestion_retention() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE admin_grant uuid;
BEGIN
  IF TG_OP='DELETE' OR (TG_OP='UPDATE' AND (to_jsonb(NEW)-'retentionHours'-'revision'-'changedBy'-'changedAt'-'auditEventId') IS DISTINCT FROM (to_jsonb(OLD)-'retentionHours'-'revision'-'changedBy'-'changedAt'-'auditEventId'))
    THEN RAISE EXCEPTION 'Invalid ingestion retention update'; END IF;
  IF TG_OP='UPDATE' AND NEW.revision<>OLD.revision+1 THEN RAISE EXCEPTION 'Ingestion retention revision must advance'; END IF;
  SELECT id INTO admin_grant FROM public."AccessGrant" WHERE "customerId"=NEW."customerId" AND subject=NEW."changedBy" AND role='system_admin' ORDER BY id LIMIT 1 FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Ingestion retention requires a current system administrator grant'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public."AuditEvent" a WHERE a.id=NEW."auditEventId" AND a."customerId"=NEW."customerId" AND a.actor=NEW."changedBy" AND a.event='ingestion.retention.changed' AND a."occurredAt"=NEW."changedAt" AND (a.detail-'actorKind')=jsonb_build_object('retentionHours',NEW."retentionHours",'revision',NEW.revision)
      AND coalesce(a.detail->'actorKind','"human"'::jsonb)='"human"'::jsonb) THEN RAISE EXCEPTION 'Ingestion retention update lacks its audit'; END IF;
  RETURN NEW;
END $$;
