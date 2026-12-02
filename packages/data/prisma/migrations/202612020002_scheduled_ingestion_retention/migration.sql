-- FR-ADM-008 / NFR-PRV-004. Preserve the existing one-way redaction guard.

CREATE OR REPLACE FUNCTION public.guard_ingestion_content() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE admin_grant uuid; purge_actor text;
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.proposals IS NULL OR NEW."redactedAt" IS NOT NULL OR NOT EXISTS (SELECT 1 FROM public."IngestionRetentionPolicy" WHERE "customerId"=NEW."customerId" AND revision=NEW."policyRevision") THEN RAISE EXCEPTION 'Invalid ingestion content birth'; END IF;
    IF EXISTS (SELECT 1 FROM public."IngestionProposalProjection" x
      JOIN public."IngestionSourceRevision" r ON r."customerId"=x."customerId" AND r."sourceId"=x."sourceId" AND r."recordId"=x."recordId" AND r.id=x."sourceRevisionId"
      JOIN public."IngestionRetentionPolicy" p ON p."customerId"=x."customerId"
      WHERE x."customerId"=NEW."customerId" AND x.id=NEW."projectionId"
        AND clock_timestamp()>=r."receivedAt"+make_interval(hours=>p."retentionHours")) THEN RAISE EXCEPTION 'Expired ingestion source revision cannot regain proposal content'; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='DELETE' OR OLD.proposals IS NULL OR NEW.proposals IS NOT NULL OR NEW."redactedAt" IS NULL OR NEW."redactionAuditEventId" IS NULL OR NEW."redactedAt">clock_timestamp() OR ROW(NEW."customerId",NEW."sourceId",NEW."recordId",NEW."projectionId",NEW."policyRevision") IS DISTINCT FROM ROW(OLD."customerId",OLD."sourceId",OLD."recordId",OLD."projectionId",OLD."policyRevision") THEN RAISE EXCEPTION 'Ingestion content permits one-way expiry redaction only'; END IF;
  SELECT a.actor INTO purge_actor FROM public."AuditEvent" a WHERE a.id=NEW."redactionAuditEventId" AND a."customerId"=NEW."customerId" AND a.event='ingestion.content.purged' AND a.detail ? 'redactedCount' AND (a.detail->>'redactedCount') ~ '^[1-9][0-9]*$';
  IF NOT FOUND THEN RAISE EXCEPTION 'Ingestion redaction lacks its audit'; END IF;
  IF purge_actor='restore:quarantine' THEN
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_database d WHERE d.datname=current_database() AND pg_catalog.shobj_description(d.oid,'pg_database') LIKE 'pdaa.restore.quarantine.v1:%') THEN RAISE EXCEPTION 'Restore redaction requires quarantine'; END IF;
  ELSIF purge_actor='system:ingestion-content-retention' THEN
    IF session_user<>'pdaa_worker' OR current_user=session_user THEN
      RAISE EXCEPTION 'Scheduled ingestion redaction requires the retention routine' USING ERRCODE='42501';
    END IF;
  ELSE
    SELECT g.id INTO admin_grant FROM public."AccessGrant" g WHERE g."customerId"=NEW."customerId" AND g.subject=purge_actor AND g.role='system_admin' ORDER BY g.id LIMIT 1 FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Ingestion redaction requires a current system administrator grant'; END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public."IngestionProposalProjection" x JOIN public."IngestionSourceRevision" r ON r.id=x."sourceRevisionId" JOIN public."IngestionRetentionPolicy" p ON p."customerId"=r."customerId" WHERE x.id=OLD."projectionId" AND clock_timestamp()<r."receivedAt"+make_interval(hours=>p."retentionHours")) THEN RAISE EXCEPTION 'Ingestion content is not expired'; END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.purge_expired_ingestion_proposal_content(customer uuid, job_id text)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  retention_hours integer;
  cutoff timestamptz;
  expired_ids uuid[];
  audit_id uuid;
  redacted integer;
BEGIN
  IF session_user<>'pdaa_worker' THEN
    RAISE EXCEPTION 'Ingestion retention worker role required' USING ERRCODE='42501';
  END IF;
  IF customer IS NULL OR job_id IS NULL OR job_id !~ '^[1-9][0-9]{0,18}$' THEN
    RAISE EXCEPTION 'Invalid ingestion retention job' USING ERRCODE='22023';
  END IF;

  SELECT policy."retentionHours" INTO retention_hours
    FROM public."IngestionRetentionPolicy" policy
    WHERE policy."customerId"=customer FOR SHARE;
  IF NOT FOUND THEN RETURN 0; END IF;

  cutoff := date_trunc('milliseconds', clock_timestamp());
  SELECT array_agg(candidate."projectionId") INTO expired_ids
  FROM (
    SELECT content."projectionId"
    FROM public."IngestionProposalContent" content
    JOIN public."IngestionProposalProjection" projection
      ON projection.id=content."projectionId" AND projection."customerId"=content."customerId"
    JOIN public."IngestionSourceRevision" revision
      ON revision.id=projection."sourceRevisionId" AND revision."customerId"=projection."customerId"
    WHERE content."customerId"=customer AND content."redactedAt" IS NULL
      AND revision."receivedAt"<=cutoff-make_interval(hours=>retention_hours)
    ORDER BY revision."receivedAt",content."projectionId"
    LIMIT 1000 FOR UPDATE OF content SKIP LOCKED
  ) candidate;
  IF expired_ids IS NULL THEN RETURN 0; END IF;

  audit_id := gen_random_uuid();
  INSERT INTO public."AuditEvent" (id,"customerId",actor,event,"correlationId",detail,"occurredAt")
    VALUES (audit_id,customer,'system:ingestion-content-retention','ingestion.content.purged',
      'ingestion-retention:' || job_id,
      jsonb_build_object('actorKind','worker','jobId',job_id,'redactedCount',cardinality(expired_ids)),
      cutoff AT TIME ZONE 'UTC');
  UPDATE public."IngestionProposalContent"
    SET proposals=NULL,"redactedAt"=cutoff,"redactionAuditEventId"=audit_id
    WHERE "customerId"=customer AND "projectionId"=ANY(expired_ids) AND "redactedAt" IS NULL;
  GET DIAGNOSTICS redacted = ROW_COUNT;
  IF redacted<>cardinality(expired_ids) THEN RAISE EXCEPTION 'Ingestion redaction count mismatch'; END IF;
  -- Check the batch before returning to the worker role, which cannot read the ledger.
  SET CONSTRAINTS public.ingestion_redaction_commit IMMEDIATE;
  SET CONSTRAINTS public.ingestion_redaction_commit DEFERRED;
  RETURN redacted;
END $$;

REVOKE ALL ON FUNCTION public.purge_expired_ingestion_proposal_content(uuid,text) FROM PUBLIC;
DO $ingestion_retention_acl$
BEGIN
  IF to_regrole('pdaa_migrate') IS NOT NULL THEN
    ALTER FUNCTION public.purge_expired_ingestion_proposal_content(uuid,text) OWNER TO pdaa_migrate;
  END IF;
  IF to_regrole('pdaa_worker') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION public.purge_expired_ingestion_proposal_content(uuid,text) TO pdaa_worker;
  END IF;
END $ingestion_retention_acl$;
