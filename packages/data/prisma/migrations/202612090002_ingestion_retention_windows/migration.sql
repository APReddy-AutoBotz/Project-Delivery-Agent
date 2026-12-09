-- FR-ADM-008 / FR-AUD-007 / NFR-PRV-004. Keep the shortest installed
-- proposal window on the source revision shared by its projections.
ALTER TABLE public."IngestionSourceRevision" ADD COLUMN "proposalRetentionHours" integer;

CREATE OR REPLACE FUNCTION public.guard_ingestion_revision() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    SELECT p."retentionHours" INTO NEW."proposalRetentionHours"
    FROM public."IngestionRetentionPolicy" p
    WHERE p."customerId"=NEW."customerId" FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Ingestion content retention is not configured'; END IF;
    RETURN NEW;
  END IF;
  -- During backfill the migration connection may have the owner's privileges
  -- without being the owner itself. Installed revisions always have a window.
  IF TG_OP='UPDATE' AND NEW."proposalRetentionHours">0
    AND EXISTS (SELECT 1 FROM pg_class WHERE oid=TG_RELID AND (
      (OLD."proposalRetentionHours" IS NULL AND pg_has_role(current_user::regrole::oid,relowner,'USAGE'))
      OR (NEW."proposalRetentionHours"<OLD."proposalRetentionHours" AND current_user::regrole::oid=relowner)
    ))
    AND (to_jsonb(NEW)-'proposalRetentionHours')=(to_jsonb(OLD)-'proposalRetentionHours')
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Ingestion source revision is immutable';
END $$;

-- A revision and its first proposal are created in the same transaction.
-- The oldest projection's recorded policy revision anchors legacy history.
WITH birth AS MATERIALIZED (
  SELECT p."customerId",p."sourceRevisionId",min(c."policyRevision") AS revision
  FROM public."IngestionProposalProjection" p
  JOIN public."IngestionProposalContent" c ON c."customerId"=p."customerId" AND c."projectionId"=p.id
  GROUP BY p."customerId",p."sourceRevisionId"
), audited AS MATERIALIZED (
  SELECT a."customerId",(a.detail->>'revision')::numeric AS revision,
    (a.detail->>'retentionHours')::numeric AS hours
  FROM public."AuditEvent" a
  WHERE a.event='ingestion.retention.changed'
    AND jsonb_typeof(a.detail->'revision')='number'
    AND jsonb_typeof(a.detail->'retentionHours')='number'
    AND a.detail->>'revision' ~ '^[1-9][0-9]{0,9}$'
    AND a.detail->>'retentionHours' ~ '^[1-9][0-9]{0,9}$'
), bounds AS (
  SELECT b."customerId",b."sourceRevisionId",least(p."retentionHours",min(a.hours)::integer) AS hours
  FROM birth b JOIN public."IngestionRetentionPolicy" p USING ("customerId")
  JOIN audited a ON a."customerId"=b."customerId" AND a.revision BETWEEN b.revision AND p.revision
    AND a.hours<=2147483647
  GROUP BY b."customerId",b."sourceRevisionId",p."retentionHours",p.revision,b.revision
  HAVING count(DISTINCT a.revision)=p.revision::bigint-b.revision+1
)
UPDATE public."IngestionSourceRevision" r SET "proposalRetentionHours"=b.hours
FROM bounds b WHERE r."customerId"=b."customerId" AND r.id=b."sourceRevisionId";

ALTER TABLE public."IngestionSourceRevision"
  ALTER COLUMN "proposalRetentionHours" SET NOT NULL,
  ALTER COLUMN "proposalRetentionHours" SET DEFAULT 0,
  ADD CONSTRAINT "IngestionSourceRevision_proposal_retention_check" CHECK ("proposalRetentionHours">0);

CREATE FUNCTION public.shorten_ingestion_proposal_retention() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  UPDATE public."IngestionSourceRevision" r
  SET "proposalRetentionHours"=NEW."retentionHours"
  WHERE r."customerId"=NEW."customerId" AND r."proposalRetentionHours">NEW."retentionHours";
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public.shorten_ingestion_proposal_retention() FROM PUBLIC;
CREATE TRIGGER ingestion_policy_shorten_proposal_retention
  AFTER UPDATE OF "retentionHours" ON public."IngestionRetentionPolicy"
  FOR EACH ROW WHEN (NEW."retentionHours"<OLD."retentionHours")
  EXECUTE FUNCTION public.shorten_ingestion_proposal_retention();

-- Route proposal reads and redaction through the saved source revision bound.

CREATE OR REPLACE FUNCTION public.guard_ingestion_content() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE admin_grant uuid; purge_actor text;
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.proposals IS NULL OR NEW."redactedAt" IS NOT NULL OR NOT EXISTS (SELECT 1 FROM public."IngestionRetentionPolicy" WHERE "customerId"=NEW."customerId" AND revision=NEW."policyRevision") THEN RAISE EXCEPTION 'Invalid ingestion content birth'; END IF;
    IF EXISTS (SELECT 1 FROM public."IngestionProposalProjection" x
      JOIN public."IngestionSourceRevision" r ON r."customerId"=x."customerId" AND r."sourceId"=x."sourceId" AND r."recordId"=x."recordId" AND r.id=x."sourceRevisionId"
      WHERE x."customerId"=NEW."customerId" AND x.id=NEW."projectionId"
        AND clock_timestamp()>=r."receivedAt"+make_interval(hours=>r."proposalRetentionHours")) THEN RAISE EXCEPTION 'Expired ingestion source revision cannot regain proposal content'; END IF;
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
  IF EXISTS (SELECT 1 FROM public."IngestionProposalProjection" x JOIN public."IngestionSourceRevision" r ON r.id=x."sourceRevisionId" WHERE x.id=OLD."projectionId" AND clock_timestamp()<r."receivedAt"+make_interval(hours=>r."proposalRetentionHours")) THEN RAISE EXCEPTION 'Ingestion content is not expired'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.purge_expired_ingestion_proposal_content(customer uuid, job_id text)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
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

  PERFORM 1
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
      AND revision."receivedAt"+make_interval(hours=>revision."proposalRetentionHours")<=cutoff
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

CREATE OR REPLACE FUNCTION public.guard_ingestion_csv_context() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE
  r public."IngestionOperationReceipt"%ROWTYPE;
  h public."IngestionCsvHead"%ROWTYPE;
  planned_head public."IngestionCsvHead"%ROWTYPE;
  s public."IngestionSource"%ROWTYPE;
  policy public."IngestionRetentionPolicy"%ROWTYPE;
  cfg public."IngestionConfigurationRevision"%ROWTYPE;
  activation_mapping jsonb;
  parent public."IngestionCsvContext"%ROWTYPE;
  prior_rows jsonb := '[]'::jsonb;
  project_ids uuid[];
  projection_ids uuid[];
  item record;
  projection_row record;
  outcome_row record;
  locked_projects integer := 0;
  locked_content integer := 0;
  actual_outcomes integer;
  first_ordinal integer;
  last_ordinal integer;
  content_bytes bigint;
  content_valid boolean;
  encoded bytea;
  encoded_hash text;
  prior_hash text;
  expected_rows jsonb;
  proposal jsonb;
  field_type text;
  field_types jsonb;
  identity_uncertain boolean;
  missing_previous boolean;
  prior_identity jsonb;
  expected_operation text;
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'CSV comparison history is immutable'; END IF;
  SELECT * INTO r FROM public."IngestionOperationReceipt" WHERE id=NEW."receiptId" AND "customerId"=NEW."customerId" AND "sourceId"=NEW."sourceId";
  IF NOT FOUND OR r.kind<>'CSV_PREVIEW' OR r."executionMode"<>'HUMAN' OR r."syncJobId" IS NOT NULL
    OR ROW(r."configRevision",r."mappingRevision") IS DISTINCT FROM ROW(NEW."configRevision",NEW."mappingRevision") THEN
    RAISE EXCEPTION 'Invalid CSV comparison context';
  END IF;
  SELECT * INTO planned_head FROM public."IngestionCsvHead" WHERE "customerId"=NEW."customerId" AND "sourceId"=NEW."sourceId";
  IF NOT FOUND OR planned_head.readiness<>'READY' OR planned_head."mappingRevision"<>NEW."mappingRevision"
    OR NEW.revision<>planned_head.revision+1 OR NEW."predecessorRevision"<>planned_head.revision
    OR NEW."predecessorReceiptId" IS DISTINCT FROM planned_head."currentReceiptId"
    OR NEW."predecessorHash" IS DISTINCT FROM planned_head."stateHash" THEN RAISE EXCEPTION 'Invalid CSV comparison context'; END IF;
  encoded:=convert_to(public.ingestion_csv_state_text(NEW."customerId",NEW."sourceId",NEW."mappingRevision",planned_head.dictionary,NEW.rows),'UTF8');
  encoded_hash:=encode(sha256(encoded),'hex');
  IF encoded IS NULL OR NEW."canonicalBytes" IS DISTINCT FROM octet_length(encoded)
    OR NEW."stateHash"::text IS DISTINCT FROM encoded_hash THEN RAISE EXCEPTION 'Invalid CSV comparison context'; END IF;
  IF planned_head.revision>0 THEN
    SELECT * INTO parent FROM public."IngestionCsvContext" WHERE "customerId"=NEW."customerId" AND "sourceId"=NEW."sourceId"
      AND "receiptId"=planned_head."currentReceiptId" AND revision=planned_head.revision AND "stateHash"=planned_head."stateHash";
    IF NOT FOUND THEN RAISE EXCEPTION 'Invalid CSV comparison context'; END IF;
    prior_rows:=parent.rows;
  END IF;
  prior_hash:=CASE WHEN prior_rows=NEW.rows THEN encoded_hash
    ELSE encode(sha256(convert_to(public.ingestion_csv_state_text(NEW."customerId",NEW."sourceId",NEW."mappingRevision",planned_head.dictionary,prior_rows),'UTF8')),'hex') END;
  IF prior_hash IS NULL OR prior_hash<>planned_head."stateHash" THEN
    RAISE EXCEPTION 'Invalid CSV comparison context';
  END IF;
  SELECT COALESCE(array_agg(project_id ORDER BY project_id),'{}'::uuid[]) INTO project_ids FROM (
    SELECT "projectId" AS project_id FROM public."IngestionConfigurationProject"
      WHERE "customerId"=NEW."customerId" AND "sourceId"=NEW."sourceId" AND "configRevision"=NEW."configRevision"
    UNION SELECT "projectId" FROM public."IngestionConfigurationProject"
      WHERE "customerId"=NEW."customerId" AND "sourceId"=NEW."sourceId"
        AND "configRevision"=CASE WHEN planned_head.revision=0 THEN planned_head."activationConfigRevision" ELSE parent."configRevision" END
    UNION SELECT (value->>2)::uuid FROM jsonb_array_elements(prior_rows)
  ) planned;
  IF cardinality(project_ids) NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'Invalid CSV comparison context'; END IF;
  -- All projects, then all applicable grants, then policy/source/head/content.
  -- Direct callers cannot assert that the repository already owns these fences.
  FOR item IN SELECT p.id FROM public."Project" p WHERE p."customerId"=NEW."customerId" AND p.id=ANY(project_ids) ORDER BY p.id FOR UPDATE LOOP
    locked_projects:=locked_projects+1;
  END LOOP;
  IF locked_projects<>cardinality(project_ids) THEN RAISE EXCEPTION 'Invalid CSV comparison context'; END IF;
  FOR item IN SELECT g.id FROM public."AccessGrant" g
    WHERE g."customerId"=NEW."customerId" AND g.subject=r.subject AND g.role IN ('project_manager','portfolio_manager','pmo_admin')
      AND EXISTS (SELECT 1 FROM public."Project" p WHERE p."customerId"=NEW."customerId" AND p.id=ANY(project_ids)
        AND ((g."scopeType"='project' AND g."scopeId"=p.id) OR (g."scopeType"='portfolio' AND g."scopeId"=p."portfolioId")))
    ORDER BY g.id FOR SHARE LOOP
    NULL;
  END LOOP;
  SELECT * INTO policy FROM public."IngestionRetentionPolicy" WHERE "customerId"=NEW."customerId" FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PDC01',MESSAGE='CSV comparison unavailable'; END IF;
  SELECT * INTO s FROM public."IngestionSource" WHERE "customerId"=NEW."customerId" AND id=NEW."sourceId" FOR UPDATE;
  IF NOT FOUND OR ROW(s."currentConfigRevision",s."mappingRevision") IS DISTINCT FROM ROW(NEW."configRevision",NEW."mappingRevision") THEN
    RAISE EXCEPTION USING ERRCODE='PDC02',MESSAGE='CSV comparison conflict';
  END IF;
  SELECT * INTO h FROM public."IngestionCsvHead" WHERE "customerId"=NEW."customerId" AND "sourceId"=NEW."sourceId" FOR UPDATE;
  IF NOT FOUND OR to_jsonb(h) IS DISTINCT FROM to_jsonb(planned_head) OR public.valid_ingestion_csv_head(h."customerId",h."sourceId") IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='PDC02',MESSAGE='CSV comparison conflict';
  END IF;
  IF h.revision>=4096 OR h."canonicalHistoryBytes"+NEW."canonicalBytes">268435456 THEN RAISE EXCEPTION USING ERRCODE='PDC01',MESSAGE='CSV comparison unavailable'; END IF;
  SELECT * INTO cfg FROM public."IngestionConfigurationRevision" WHERE "customerId"=NEW."customerId" AND "sourceId"=NEW."sourceId"
    AND revision=NEW."configRevision" AND "mappingRevision"=NEW."mappingRevision" AND sealed;
  SELECT mapping INTO activation_mapping FROM public."IngestionConfigurationRevision"
    WHERE "customerId"=h."customerId" AND "sourceId"=h."sourceId" AND revision=h."activationConfigRevision" AND "mappingRevision"=h."mappingRevision" AND sealed;
  IF cfg.revision IS NULL OR cfg.mapping->>'kind' IS DISTINCT FROM 'CSV' OR cfg.mapping IS DISTINCT FROM activation_mapping THEN
    RAISE EXCEPTION USING ERRCODE='PDC01',MESSAGE='CSV comparison unavailable';
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(project_ids) scope(project_id) JOIN public."Project" project ON project."customerId"=NEW."customerId" AND project.id=scope.project_id
    WHERE NOT EXISTS (SELECT 1 FROM public."IngestionConfigurationProject" cp WHERE cp."customerId"=NEW."customerId" AND cp."sourceId"=NEW."sourceId"
        AND cp."configRevision"=NEW."configRevision" AND cp."projectId"=scope.project_id)
      OR NOT EXISTS (SELECT 1 FROM public."IngestionConfigurationReader" reader WHERE reader."customerId"=NEW."customerId" AND reader."sourceId"=NEW."sourceId"
        AND reader."configRevision"=NEW."configRevision" AND reader."projectId"=scope.project_id AND reader.subject=r.subject)
      OR NOT EXISTS (
        SELECT 1 FROM public."IngestionReceiptProjectScope" snap JOIN public."AccessGrant" g ON g.id=snap."grantId"
        WHERE snap."receiptId"=r.id AND snap."customerId"=NEW."customerId" AND snap."sourceId"=NEW."sourceId" AND snap."projectId"=scope.project_id
          AND g."customerId"=NEW."customerId" AND g.subject=r.subject AND g.role=snap."grantRole" AND g.role IN ('project_manager','portfolio_manager','pmo_admin')
          AND g."scopeType"=snap."grantScopeType" AND g."scopeId"=snap."grantScopeId"
          AND ((g."scopeType"='project' AND g."scopeId"=project.id) OR (g."scopeType"='portfolio' AND g."scopeId"=project."portfolioId"))
      )
  ) THEN RAISE EXCEPTION USING ERRCODE='PDC03',MESSAGE='CSV comparison denied'; END IF;
  SELECT count(*)::integer,min(ordinal),max(ordinal) INTO actual_outcomes,first_ordinal,last_ordinal
    FROM public."IngestionRowOutcome" WHERE "receiptId"=r.id;
  IF actual_outcomes<>r."outcomeCount" OR (actual_outcomes>0 AND (first_ordinal<>1 OR last_ordinal<>actual_outcomes))
    OR EXISTS (SELECT 1 FROM public."IngestionRowOutcome" o WHERE o."receiptId"=r.id AND ROW(o."customerId",o."sourceId") IS DISTINCT FROM ROW(NEW."customerId",NEW."sourceId")) THEN
    RAISE EXCEPTION 'Invalid CSV comparison context';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."IngestionRowOutcome" o WHERE o."receiptId"=r.id AND o.state='ACCEPTED' AND (
      cardinality(o."errorCodes")<>0 OR NOT EXISTS (
        SELECT 1 FROM public."IngestionProposalProjection" p JOIN public."IngestionExternalRecord" e
          ON e."customerId"=p."customerId" AND e."sourceId"=p."sourceId" AND e.id=p."recordId"
        WHERE p.id=o."projectionId" AND p."customerId"=NEW."customerId" AND p."sourceId"=NEW."sourceId" AND p."recordId"=o."recordId"
          AND p."sourceRevisionId"=o."sourceRevisionId" AND p."mappingRevision"=NEW."mappingRevision" AND e."projectId"=o."projectId"
          AND e."projectId"=ANY(project_ids) AND e."recordKey" COLLATE "C"=o."recordKey" COLLATE "C"
          AND e."recordType" COLLATE "C"=('spreadsheet:'||(cfg.mapping->>'sheet')) COLLATE "C"
      )
    )
  ) OR EXISTS (SELECT 1 FROM public."IngestionRowOutcome" WHERE "receiptId"=r.id
    GROUP BY "recordKey" COLLATE "C" HAVING count(*)>1 AND bool_or(state='ACCEPTED')) THEN RAISE EXCEPTION 'Invalid CSV comparison context'; END IF;
  IF EXISTS (
    SELECT 1 FROM public."IngestionRowOutcome" o JOIN public."IngestionProposalProjection" p ON p.id=o."projectionId"
    WHERE o."receiptId"=r.id AND o.state='ACCEPTED' AND (
      EXISTS (SELECT 1 FROM unnest(p."factTypes") ft(value) WHERE NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(h.dictionary) entry WHERE (entry->>0) COLLATE "C"=ft.value COLLATE "C"))
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(cfg.mapping->'fields') field WHERE field->>'required'='true'
        AND NOT ((field->>'factType') COLLATE "C"=ANY(p."factTypes")))
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(prior_rows) prior WHERE (prior->>0) COLLATE "C"=o."recordKey" COLLATE "C"
        AND ROW((prior->>1)::uuid,(prior->>2)::uuid) IS DISTINCT FROM ROW(o."recordId",o."projectId"))
    )
  ) THEN RAISE EXCEPTION 'Invalid CSV comparison context'; END IF;

  -- Exact metadata overlay, before dereferencing any supplied state references.
  -- An overlay with no accepted rows is exactly the validated predecessor.
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM public."IngestionRowOutcome" WHERE "receiptId"=r.id AND state='ACCEPTED'
  ) THEN (
    WITH dictionary AS (
      SELECT (ordinal-1)::integer AS field_index,entry->>0 AS fact_type FROM jsonb_array_elements(h.dictionary) WITH ORDINALITY d(entry,ordinal)
    ), prior AS (
      SELECT (entry->>0) COLLATE "C" AS key,(entry->>1)::uuid AS record_id,(entry->>2)::uuid AS project_id,entry->3 AS refs FROM jsonb_array_elements(prior_rows) entry
    ), observed AS (
      SELECT o."recordKey" COLLATE "C" AS key,o."recordId" AS record_id,o."projectId" AS project_id,p.id AS projection_id,p."factTypes" AS fact_types
      FROM public."IngestionRowOutcome" o JOIN public."IngestionProposalProjection" p ON p.id=o."projectionId" WHERE o."receiptId"=r.id AND o.state='ACCEPTED'
    ), identities AS (
      SELECT key,record_id,project_id FROM prior UNION SELECT key,record_id,project_id FROM observed
    ), supplied AS (
      SELECT o.key,d.field_index,o.projection_id FROM observed o CROSS JOIN LATERAL unnest(o.fact_types) ft(value)
      JOIN dictionary d ON d.fact_type COLLATE "C"=ft.value COLLATE "C"
    ), carried AS (
      SELECT p.key,(ref->>0)::integer AS field_index,(ref->>1)::uuid AS projection_id FROM prior p CROSS JOIN LATERAL jsonb_array_elements(p.refs) ref
      WHERE NOT EXISTS (SELECT 1 FROM supplied v WHERE v.key=p.key AND v.field_index=(ref->>0)::integer)
    ), refs AS (
      SELECT * FROM supplied UNION ALL SELECT * FROM carried
    ), grouped_refs AS (
      SELECT key,jsonb_agg(jsonb_build_array(field_index::text,projection_id::text) ORDER BY field_index) AS refs
      FROM refs GROUP BY key
    ), merged AS (
      SELECT i.key,jsonb_build_array(i.key,i.record_id::text,i.project_id::text,COALESCE(g.refs,'[]'::jsonb)) AS entry
      FROM identities i LEFT JOIN grouped_refs g ON g.key=i.key
    ) SELECT COALESCE(jsonb_agg(entry ORDER BY key COLLATE "C"),'[]'::jsonb) FROM merged
  ) ELSE prior_rows END INTO expected_rows;
  IF NEW.rows IS DISTINCT FROM expected_rows THEN RAISE EXCEPTION 'Invalid CSV comparison context'; END IF;
  SELECT COALESCE(array_agg(id ORDER BY id),'{}'::uuid[]) INTO projection_ids FROM (
    SELECT (ref->>1)::uuid AS id FROM jsonb_array_elements(prior_rows) identity_row CROSS JOIN LATERAL jsonb_array_elements(identity_row->3) ref
    UNION SELECT "projectionId" FROM public."IngestionRowOutcome" WHERE "receiptId"=r.id AND state='ACCEPTED'
  ) required;
  IF cardinality(projection_ids)>33000 THEN RAISE EXCEPTION USING ERRCODE='PDC01',MESSAGE='CSV comparison unavailable'; END IF;
  FOR item IN SELECT content."projectionId" FROM public."IngestionProposalContent" content
    WHERE content."customerId"=NEW."customerId" AND content."sourceId"=NEW."sourceId" AND content."projectionId"=ANY(projection_ids)
    ORDER BY content."projectionId" FOR SHARE LOOP
    locked_content:=locked_content+1;
  END LOOP;
  IF locked_content<>cardinality(projection_ids) THEN RAISE EXCEPTION USING ERRCODE='PDC01',MESSAGE='CSV comparison unavailable'; END IF;
  -- Only count/byte/availability metadata is returned until the entire bound passes.
  SELECT count(*)::integer,COALESCE(sum(octet_length(content.proposals::text)),0),
    COALESCE(bool_and(content.proposals IS NOT NULL AND content."redactedAt" IS NULL
      AND revision."receivedAt"+make_interval(hours=>revision."proposalRetentionHours")>clock_timestamp()),true)
    INTO locked_content,content_bytes,content_valid
    FROM public."IngestionProposalContent" content
    JOIN public."IngestionProposalProjection" p ON p.id=content."projectionId" AND p."customerId"=content."customerId"
      AND p."sourceId"=content."sourceId" AND p."recordId"=content."recordId" AND p."mappingRevision"=NEW."mappingRevision"
    JOIN public."IngestionSourceRevision" revision ON revision.id=p."sourceRevisionId" AND revision."customerId"=p."customerId"
      AND revision."sourceId"=p."sourceId" AND revision."recordId"=p."recordId"
    WHERE content."customerId"=NEW."customerId" AND content."sourceId"=NEW."sourceId" AND content."projectionId"=ANY(projection_ids);
  IF locked_content<>cardinality(projection_ids) OR content_valid IS NOT TRUE OR content_bytes>4194304 THEN RAISE EXCEPTION USING ERRCODE='PDC01',MESSAGE='CSV comparison unavailable'; END IF;
  SELECT jsonb_object_agg(entry->>0,entry->1) INTO field_types
    FROM jsonb_array_elements(h.dictionary) AS d(entry);
  FOR projection_row IN SELECT p.id,content.proposals FROM public."IngestionProposalProjection" p
    JOIN public."IngestionProposalContent" content ON content."projectionId"=p.id AND content."customerId"=p."customerId"
      AND content."sourceId"=p."sourceId" AND content."recordId"=p."recordId"
    WHERE p."customerId"=NEW."customerId" AND p."sourceId"=NEW."sourceId" AND p.id=ANY(projection_ids) ORDER BY p.id
  LOOP
    IF public.valid_ingestion_projection_content(projection_row.id,projection_row.proposals) IS NOT TRUE THEN RAISE EXCEPTION USING ERRCODE='PDC01',MESSAGE='CSV comparison unavailable'; END IF;
    FOR proposal IN SELECT value FROM jsonb_array_elements(projection_row.proposals) LOOP
      field_type:=field_types->>(proposal->>'factType');
      IF field_type IS NULL OR (proposal->'value'->>'type') IS DISTINCT FROM field_type THEN RAISE EXCEPTION 'Invalid CSV comparison value'; END IF;
      IF field_type='number' AND abs((proposal->'value'->>'value')::numeric)>9007199254740991 THEN RAISE EXCEPTION 'Invalid CSV comparison value'; END IF;
      IF field_type='text' AND proposal->'value'->>'value'='' THEN RAISE EXCEPTION 'Invalid CSV comparison value'; END IF;
      IF field_type='text' AND left(ltrim(proposal->'value'->>'value',E'\t\n\f\r '||U&'\000b\00a0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200a\2028\2029\202f\205f\3000\feff'),1) IN ('=','+','-','@') THEN
        RAISE EXCEPTION 'Invalid CSV comparison value';
      END IF;
    END LOOP;
  END LOOP;
  SELECT EXISTS (SELECT 1 FROM public."IngestionRowOutcome" o WHERE o."receiptId"=r.id
    AND (o."recordKey" IS NULL OR o."errorCodes" && ARRAY['INVALID_KEY','DUPLICATE_KEY','INVALID_PROJECT','PROJECT_CHANGED','ROW_IDENTITY_REVIEW']::text[]))
    OR EXISTS (SELECT 1 FROM public."IngestionRowOutcome" WHERE "receiptId"=r.id AND "recordKey" IS NOT NULL GROUP BY "recordKey" COLLATE "C" HAVING count(*)>1)
    INTO identity_uncertain;
  SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(prior_rows) prior WHERE NOT EXISTS (
    SELECT 1 FROM public."IngestionRowOutcome" o WHERE o."receiptId"=r.id AND o."recordKey" COLLATE "C"=(prior->>0) COLLATE "C")) INTO missing_previous;
  FOR outcome_row IN SELECT o.*,content.proposals FROM public."IngestionRowOutcome" o
    JOIN public."IngestionProposalContent" content ON content."projectionId"=o."projectionId" AND content."customerId"=o."customerId"
      AND content."sourceId"=o."sourceId" AND content."recordId"=o."recordId"
    WHERE o."receiptId"=r.id AND o.state='ACCEPTED' ORDER BY o.ordinal
  LOOP
    SELECT value INTO prior_identity FROM jsonb_array_elements(prior_rows) WHERE (value->>0) COLLATE "C"=outcome_row."recordKey" COLLATE "C";
    IF prior_identity IS NULL AND (identity_uncertain OR missing_previous) THEN RAISE EXCEPTION 'Invalid CSV comparison identity'; END IF;
    IF jsonb_array_length(outcome_row.proposals)=0 THEN
      expected_operation:=CASE WHEN prior_identity IS NULL THEN 'NONE' ELSE 'UNCHANGED' END;
    ELSIF prior_identity IS NULL THEN expected_operation:='CREATE';
    ELSIF EXISTS (
      SELECT 1 FROM jsonb_array_elements(outcome_row.proposals) supplied WHERE NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(prior_identity->3) ref
        JOIN public."IngestionProposalContent" previous ON previous."projectionId"=(ref->>1)::uuid
          AND previous."customerId"=NEW."customerId" AND previous."sourceId"=NEW."sourceId" AND previous."recordId"=outcome_row."recordId"
        CROSS JOIN LATERAL jsonb_array_elements(previous.proposals) prior_value
        WHERE (h.dictionary->((ref->>0)::integer)->>0) COLLATE "C"=(supplied->>'factType') COLLATE "C"
          AND (prior_value->>'factType') COLLATE "C"=(supplied->>'factType') COLLATE "C" AND prior_value->'value'=supplied->'value'
      )
    ) THEN expected_operation:='UPDATE';
    ELSE expected_operation:='UNCHANGED'; END IF;
    IF outcome_row.operation IS DISTINCT FROM expected_operation THEN RAISE EXCEPTION 'Invalid CSV comparison operation'; END IF;
  END LOOP;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.materialize_ingestion_xlsx_fields(
  customer uuid, source uuid, mapping_revision integer, sheet text, snapshot jsonb
) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  ids uuid[];
  actual integer;
  bytes bigint;
  live boolean;
  resolved integer;
  expected integer;
  value_rows jsonb;
BEGIN
  SELECT coalesce(array_agg(DISTINCT (ref->>1)::uuid ORDER BY (ref->>1)::uuid),'{}'),count(*)::integer
    INTO ids,expected FROM jsonb_array_elements(snapshot->'rows') i(row)
      CROSS JOIN LATERAL jsonb_array_elements(i.row->3) f(ref);
  IF expected>32000 THEN RETURN NULL; END IF;
  PERFORM c."projectionId" FROM public."IngestionProposalContent" c WHERE c."customerId"=customer
    AND c."sourceId"=source AND c."projectionId"=ANY(ids) ORDER BY c."projectionId" FOR SHARE OF c NOWAIT;
  SELECT count(*)::integer,coalesce(sum(octet_length(c.proposals::text)),0),
    coalesce(bool_and(c.proposals IS NOT NULL AND c."redactedAt" IS NULL
      AND v."receivedAt"+make_interval(hours=>v."proposalRetentionHours")>clock_timestamp()),true)
    INTO actual,bytes,live FROM public."IngestionProposalContent" c
    JOIN public."IngestionProposalProjection" p ON p.id=c."projectionId" AND p."customerId"=c."customerId"
      AND p."sourceId"=c."sourceId" AND p."recordId"=c."recordId" AND p."mappingRevision"=mapping_revision
    JOIN public."IngestionSourceRevision" v ON v.id=p."sourceRevisionId" AND v."customerId"=p."customerId"
      AND v."sourceId"=p."sourceId" AND v."recordId"=p."recordId"
    WHERE c."customerId"=customer AND c."sourceId"=source AND c."projectionId"=ANY(ids);
  IF actual<>cardinality(ids) OR bytes>4194304 OR NOT live OR EXISTS (
    SELECT 1 FROM public."IngestionProposalContent" c WHERE c."customerId"=customer AND c."sourceId"=source
      AND c."projectionId"=ANY(ids) AND public.valid_ingestion_projection_content(c."projectionId",c.proposals) IS NOT TRUE
  ) THEN RETURN NULL; END IF;

  WITH identities AS MATERIALIZED (
    SELECT (i.row->>0) COLLATE "C" AS key_hash,(i.row->>1)::uuid AS record_id,(i.row->>2)::uuid AS project_id,i.row->3 AS refs
      FROM jsonb_array_elements(snapshot->'rows') i(row)
  ), refs AS (
    SELECT i.*,(f.ref->>0)::integer AS idx,(f.ref->>1)::uuid AS projection_id
      FROM identities i CROSS JOIN LATERAL jsonb_array_elements(i.refs) f(ref)
  ), fields AS (
    SELECT r.key_hash,r.idx,proposal.item FROM refs r
    JOIN public."IngestionExternalRecord" e ON e."customerId"=customer AND e."sourceId"=source
      AND e.id=r.record_id AND e."projectId"=r.project_id AND e."recordKey" COLLATE "C"=r.key_hash
      AND e."recordType" COLLATE "C"=('xlsx:'||sheet) COLLATE "C"
    JOIN public."IngestionProposalContent" c ON c."customerId"=e."customerId" AND c."sourceId"=e."sourceId"
      AND c."recordId"=e.id AND c."projectionId"=r.projection_id
    JOIN public."IngestionProposalProjection" p ON p.id=c."projectionId" AND p."customerId"=c."customerId"
      AND p."sourceId"=c."sourceId" AND p."recordId"=c."recordId" AND p."mappingRevision"=mapping_revision
    JOIN public."IngestionSourceRevision" v ON v.id=p."sourceRevisionId" AND v."customerId"=p."customerId"
      AND v."sourceId"=p."sourceId" AND v."recordId"=p."recordId"
    CROSS JOIN LATERAL jsonb_array_elements(c.proposals) proposal(item)
    WHERE c."redactedAt" IS NULL
      AND v."receivedAt"+make_interval(hours=>v."proposalRetentionHours")>clock_timestamp()
      AND proposal.item->>'factType'=snapshot->'dictionary'->r.idx->>0
      AND proposal.item->'value'->>'type'=snapshot->'dictionary'->r.idx->>1
      AND CASE proposal.item->'value'->>'type'
        WHEN 'number' THEN abs((proposal.item->'value'->>'value')::numeric)<=9007199254740991
        WHEN 'text' THEN proposal.item->'value'->>'value'<>'' AND left(ltrim(proposal.item->'value'->>'value',
          U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'),1)
          NOT IN ('=','+','-','@')
        ELSE true END
  ), grouped AS (
    SELECT key_hash,jsonb_agg(item ORDER BY idx) AS field_values FROM fields GROUP BY key_hash
  )
  SELECT (SELECT count(*)::integer FROM fields), coalesce(jsonb_agg(jsonb_build_object(
    'keyHash',i.key_hash,'projectId',i.project_id,'fields',coalesce(g.field_values,'[]'::jsonb)) ORDER BY i.key_hash),'[]'::jsonb)
    INTO resolved,value_rows FROM identities i LEFT JOIN grouped g ON g.key_hash=i.key_hash;
  IF resolved<>expected OR octet_length(value_rows::text)>4194304 THEN RETURN NULL; END IF;
  RETURN value_rows;
END $$;

CREATE OR REPLACE FUNCTION public.append_ingestion_xlsx_context() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
    h public."IngestionXlsxHead"%ROWTYPE;
    s public."IngestionSource"%ROWTYPE;
    r public."IngestionOperationReceipt"%ROWTYPE;
    prior_rows jsonb := '[]'::jsonb;
    prior_by_key jsonb;
    projection_ids uuid[];
    actual_count integer;
    content_bytes bigint;
    available boolean;
    uncertain_identity boolean;
    prior_identity jsonb;
    observed record;
    expected_operation text;
BEGIN
    SELECT * INTO r FROM public."IngestionOperationReceipt" WHERE id=NEW."receiptId" AND "customerId"=NEW."customerId"
        AND "sourceId"=NEW."sourceId" AND kind='XLSX_PREVIEW';
    IF NOT FOUND THEN RAISE EXCEPTION 'Workbook context requires a native receipt'; END IF;
    -- The existing receipt scope guard acquires the project, reader and grant
    -- fences. A missing predecessor scope fails the historical proof below.
    PERFORM 1 FROM public."IngestionRetentionPolicy" WHERE "customerId"=NEW."customerId" FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Workbook comparison content is unavailable'; END IF;
    SELECT * INTO s FROM public."IngestionSource" WHERE "customerId"=NEW."customerId" AND id=NEW."sourceId" FOR UPDATE;
    IF NOT FOUND OR s."inputFamily"<>'XLSX' OR ROW(s."currentConfigRevision",s."mappingRevision")
        IS DISTINCT FROM ROW(r."configRevision",r."mappingRevision") THEN RAISE EXCEPTION 'Workbook source configuration changed'; END IF;
    SELECT * INTO h FROM public."IngestionXlsxHead" WHERE "customerId"=NEW."customerId" AND "sourceId"=NEW."sourceId" FOR UPDATE;
    IF NOT FOUND OR NEW."predecessorRevision"<>h.revision OR NEW."predecessorReceiptId" IS DISTINCT FROM h."currentReceiptId"
        OR NEW."predecessorSha256" IS DISTINCT FROM coalesce(h."stateSha256",h."genesisSha256")
        OR h."canonicalHistoryBytes"+NEW."canonicalBytes">268435456
    THEN RAISE EXCEPTION 'Workbook comparison predecessor or capacity changed'; END IF;
    IF public.valid_ingestion_xlsx_context(NEW."receiptId") IS NOT TRUE THEN RAISE EXCEPTION 'Invalid workbook preview context'; END IF;
    IF h.revision>0 THEN
        SELECT rows INTO prior_rows FROM public."IngestionXlsxContext" WHERE "customerId"=h."customerId" AND "sourceId"=h."sourceId"
            AND "receiptId"=h."currentReceiptId" AND revision=h.revision AND "stateSha256"=h."stateSha256";
        IF NOT FOUND THEN RAISE EXCEPTION 'Workbook comparison predecessor is unavailable'; END IF;
    END IF;
    SELECT coalesce(array_agg(id ORDER BY id),'{}'::uuid[]) INTO projection_ids FROM (
        SELECT (ref->>1)::uuid AS id FROM jsonb_array_elements(prior_rows) AS identities(entry)
          CROSS JOIN LATERAL jsonb_array_elements(entry->3) AS refs(ref)
        UNION SELECT "projectionId" FROM public."IngestionRowOutcome" WHERE "receiptId"=NEW."receiptId" AND state='ACCEPTED'
    ) required;
    IF cardinality(projection_ids)>33000 THEN RAISE EXCEPTION 'Workbook comparison content is unavailable'; END IF;
    PERFORM content."projectionId" FROM public."IngestionProposalContent" content
      WHERE content."customerId"=NEW."customerId" AND content."sourceId"=NEW."sourceId" AND content."projectionId"=ANY(projection_ids)
      ORDER BY content."projectionId" FOR SHARE;
    SELECT count(*)::integer,coalesce(sum(octet_length(content.proposals::text)),0),
      coalesce(bool_and(content.proposals IS NOT NULL AND content."redactedAt" IS NULL
        AND revision."receivedAt"+make_interval(hours=>revision."proposalRetentionHours")>clock_timestamp()),true)
      INTO actual_count,content_bytes,available
    FROM public."IngestionProposalContent" content
    JOIN public."IngestionProposalProjection" p ON p.id=content."projectionId" AND p."customerId"=content."customerId"
      AND p."sourceId"=content."sourceId" AND p."recordId"=content."recordId" AND p."mappingRevision"=r."mappingRevision"
    JOIN public."IngestionSourceRevision" revision ON revision.id=p."sourceRevisionId" AND revision."customerId"=p."customerId"
      AND revision."sourceId"=p."sourceId" AND revision."recordId"=p."recordId"
    WHERE content."customerId"=NEW."customerId" AND content."sourceId"=NEW."sourceId" AND content."projectionId"=ANY(projection_ids);
    IF actual_count<>cardinality(projection_ids) OR available IS NOT TRUE OR content_bytes>4194304
    THEN RAISE EXCEPTION 'Workbook comparison content is unavailable'; END IF;
    IF EXISTS (SELECT 1 FROM public."IngestionProposalContent" content WHERE content."projectionId"=ANY(projection_ids)
      AND (public.valid_ingestion_projection_content(content."projectionId",content.proposals) IS NOT TRUE
        OR EXISTS (SELECT 1 FROM jsonb_array_elements(content.proposals) AS proposals(item) WHERE NOT EXISTS
          (SELECT 1 FROM jsonb_array_elements(h.dictionary) AS fields(entry)
            WHERE entry->>0=item->>'factType' AND entry->>1=item->'value'->>'type')
          OR CASE item->'value'->>'type'
            WHEN 'number' THEN abs((item->'value'->>'value')::numeric)>9007199254740991
            WHEN 'text' THEN (item->'value'->>'value'='' OR left(ltrim(item->'value'->>'value',
              U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'),1) IN ('=','+','-','@'))
            ELSE false END)))
    THEN RAISE EXCEPTION 'Workbook comparison projection is invalid'; END IF;
    SELECT EXISTS (SELECT 1 FROM public."IngestionRowOutcome" o WHERE o."receiptId"=NEW."receiptId"
        AND (o."recordKey" IS NULL OR o."errorCodes" && ARRAY['INVALID_KEY','DUPLICATE_KEY','INVALID_PROJECT','PROJECT_CHANGED','ROW_IDENTITY_REVIEW']::text[]))
      OR EXISTS (SELECT 1 FROM public."IngestionRowOutcome" WHERE "receiptId"=NEW."receiptId" AND "recordKey" IS NOT NULL
        GROUP BY "recordKey" COLLATE "C" HAVING count(*)>1)
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(prior_rows) AS identities(entry) WHERE NOT EXISTS
        (SELECT 1 FROM public."IngestionRowOutcome" o WHERE o."receiptId"=NEW."receiptId" AND o."recordKey" COLLATE "C"=(entry->>0) COLLATE "C"))
      INTO uncertain_identity;
    SELECT coalesce(jsonb_object_agg(entry->>0,entry),'{}'::jsonb) INTO prior_by_key
      FROM jsonb_array_elements(prior_rows) AS prior(entry);
    FOR observed IN SELECT o."recordKey",o."recordId",o.operation,content.proposals FROM public."IngestionRowOutcome" o
      JOIN public."IngestionProposalContent" content ON content."projectionId"=o."projectionId"
        AND content."customerId"=o."customerId" AND content."sourceId"=o."sourceId" AND content."recordId"=o."recordId"
      WHERE o."receiptId"=NEW."receiptId" AND o.state='ACCEPTED' ORDER BY o.ordinal
    LOOP
        prior_identity := prior_by_key->observed."recordKey";
        IF prior_identity IS NULL AND uncertain_identity THEN RAISE EXCEPTION 'Workbook comparison identity requires review'; END IF;
        IF jsonb_array_length(observed.proposals)=0 THEN
            expected_operation := CASE WHEN prior_identity IS NULL THEN 'NONE' ELSE 'UNCHANGED' END;
        ELSIF prior_identity IS NULL THEN expected_operation := 'CREATE';
        ELSIF EXISTS (SELECT 1 FROM jsonb_array_elements(observed.proposals) AS supplied(item) WHERE NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(prior_identity->3) AS field_refs(ref)
          JOIN public."IngestionProposalContent" previous ON previous."projectionId"=(ref->>1)::uuid
            AND previous."customerId"=NEW."customerId" AND previous."sourceId"=NEW."sourceId" AND previous."recordId"=observed."recordId"
          CROSS JOIN LATERAL jsonb_array_elements(previous.proposals) AS prior_values(prior_item)
          WHERE h.dictionary->((ref->>0)::integer)->>0=supplied.item->>'factType'
            AND prior_item->>'factType'=supplied.item->>'factType' AND prior_item->'value'=supplied.item->'value'
        )) THEN expected_operation := 'UPDATE';
        ELSE expected_operation := 'UNCHANGED'; END IF;
        IF observed.operation IS DISTINCT FROM expected_operation THEN RAISE EXCEPTION 'Workbook comparison operation is invalid'; END IF;
    END LOOP;
    UPDATE public."IngestionXlsxHead" SET revision=NEW.revision,"currentReceiptId"=NEW."receiptId",
      "stateSha256"=NEW."stateSha256","canonicalHistoryBytes"=h."canonicalHistoryBytes"+NEW."canonicalBytes"
    WHERE "customerId"=NEW."customerId" AND "sourceId"=NEW."sourceId" AND revision=h.revision;
    IF NOT FOUND THEN RAISE EXCEPTION 'Workbook comparison predecessor changed'; END IF;
    RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.guard_ingestion_reviewed_import_row() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE review public."IngestionOperationReceipt"%ROWTYPE; child public."IngestionRowOutcome"%ROWTYPE; parent public."IngestionRowOutcome"%ROWTYPE;
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Reviewed import row linkage is immutable'; END IF;
  SELECT * INTO review FROM public."IngestionOperationReceipt"
    WHERE id=NEW."receiptId" AND "customerId"=NEW."customerId" AND "sourceId"=NEW."sourceId";
  SELECT * INTO child FROM public."IngestionRowOutcome"
    WHERE "customerId"=NEW."customerId" AND "sourceId"=NEW."sourceId" AND "receiptId"=NEW."receiptId" AND ordinal=NEW.ordinal;
  SELECT * INTO parent FROM public."IngestionRowOutcome"
    WHERE "customerId"=NEW."customerId" AND "sourceId"=NEW."sourceId" AND "receiptId"=NEW."previewReceiptId" AND ordinal=NEW."previewOrdinal";
  IF review.id IS NULL OR child."receiptId" IS NULL OR parent."receiptId" IS NULL OR review.kind NOT IN ('CSV_REVIEWED_IMPORT','XLSX_REVIEWED_IMPORT') OR NEW.ordinal>review."outcomeCount"
    OR child.state<>'ACCEPTED' OR child.operation NOT IN ('CREATE','UPDATE','UNCHANGED') OR cardinality(child."errorCodes")<>0
    OR parent.state<>'ACCEPTED' OR parent.operation NOT IN ('CREATE','UPDATE','UNCHANGED') OR cardinality(parent."errorCodes")<>0
    OR ROW(child."projectId",child."recordKey",child."recordId",child."sourceRevisionId",child."projectionId",child.operation)
      IS DISTINCT FROM ROW(parent."projectId",parent."recordKey",parent."recordId",parent."sourceRevisionId",parent."projectionId",parent.operation)
    OR NOT EXISTS (
      SELECT 1
      FROM public."IngestionProposalContent" c
      JOIN public."IngestionProposalProjection" p ON p."customerId"=c."customerId" AND p."sourceId"=c."sourceId" AND p."recordId"=c."recordId" AND p.id=c."projectionId"
      JOIN public."IngestionSourceRevision" v ON v."customerId"=p."customerId" AND v."sourceId"=p."sourceId" AND v."recordId"=p."recordId" AND v.id=p."sourceRevisionId"
      WHERE c."customerId"=NEW."customerId" AND c."sourceId"=NEW."sourceId" AND c."recordId"=parent."recordId" AND c."projectionId"=parent."projectionId"
        AND c.proposals IS NOT NULL AND c."redactedAt" IS NULL
        AND v."receivedAt"+make_interval(hours=>v."proposalRetentionHours")>clock_timestamp()
        AND public.valid_ingestion_projection_content(p.id,c.proposals) IS TRUE
    ) THEN
    RAISE EXCEPTION 'Reviewed import rows must link eligible, current, hash-valid preview proposals';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.read_ingestion_xlsx_preview_receipt(
  customer uuid, source uuid, actor_subject text, actor_roles text[], preview uuid, after_ordinal integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET DateStyle='ISO, YMD' SET TimeZone='UTC' AS $$
DECLARE
  denied CONSTANT jsonb := '{"status":"DENIED"}';
  invalid CONSTANT jsonb := '{"status":"INTEGRITY_CONFLICT"}';
  byte_limit CONSTANT integer := 8388608;
  planned_config integer;
  live_source public."IngestionSource"%ROWTYPE;
  receipt public."IngestionOperationReceipt"%ROWTYPE;
  context public."IngestionXlsxContext"%ROWTYPE;
  head public."IngestionXlsxHead"%ROWTYPE;
  current_projects uuid[];
  original_projects uuid[];
  scope_projects uuid[];
  grants uuid[];
  locked_count integer;
  policy_hours integer;
  checked_at timestamptz;
  reviewed_receipt uuid;
  selection_state text;
  page_end integer;
  item record;
  proposals jsonb;
  available boolean;
  selectable boolean;
  entry jsonb;
  envelope jsonb;
  result jsonb;
  entries jsonb[] := '{}'::jsonb[];
  page_bytes integer;
  entry_bytes integer;
  last_ordinal integer := after_ordinal;
BEGIN
  IF session_user<>'pdaa_api' OR customer IS NULL OR source IS NULL
    OR public.ingestion_xlsx_v1_text(to_jsonb(actor_subject),256) IS NULL
    OR array_ndims(actor_roles) IS DISTINCT FROM 1 OR cardinality(actor_roles) NOT BETWEEN 1 AND 3
    OR EXISTS (SELECT 1 FROM unnest(actor_roles) a(role)
      WHERE role IS NULL OR role NOT IN ('project_manager','portfolio_manager','pmo_admin'))
  THEN RETURN denied; END IF;
  IF preview IS NULL OR (after_ordinal BETWEEN 0 AND 1000) IS NOT TRUE
  THEN RETURN '{"status":"INVALID_REQUEST"}'; END IF;

  SELECT s."currentConfigRevision" INTO planned_config FROM public."IngestionSource" s
    WHERE s."customerId"=customer AND s.id=source AND s."inputFamily"='XLSX';
  IF NOT FOUND OR planned_config IS NULL THEN RETURN denied; END IF;
  SELECT ARRAY(SELECT p."projectId" FROM public."IngestionConfigurationProject" p
    WHERE p."customerId"=customer AND p."sourceId"=source AND p."configRevision"=planned_config
    ORDER BY p."projectId" LIMIT 101) INTO current_projects;
  IF cardinality(current_projects) NOT BETWEEN 1 AND 100 OR
    public.can_read_ingestion_xlsx_preview(customer,source,actor_subject,actor_roles,planned_config,
      planned_config,current_projects,'{}'::uuid[],NULL) IS NOT TRUE THEN RETURN denied; END IF;

  SELECT r.* INTO receipt FROM public."IngestionOperationReceipt" r WHERE r."customerId"=customer
    AND r."sourceId"=source AND r.id=preview AND r.kind='XLSX_PREVIEW';
  IF NOT FOUND THEN RETURN denied; END IF;
  SELECT ARRAY(SELECT p."projectId" FROM public."IngestionConfigurationProject" p
    WHERE p."customerId"=customer AND p."sourceId"=source AND p."configRevision"=receipt."configRevision"
    ORDER BY p."projectId" LIMIT 101) INTO original_projects;
  IF cardinality(original_projects) NOT BETWEEN 1 AND 100 THEN RETURN denied; END IF;
  SELECT ARRAY(SELECT DISTINCT id FROM unnest(current_projects || original_projects) p(id) ORDER BY id)
    INTO scope_projects;
  IF public.can_read_ingestion_xlsx_preview(customer,source,actor_subject,actor_roles,planned_config,
    receipt."configRevision",scope_projects,original_projects,NULL) IS NOT TRUE THEN RETURN denied; END IF;

  PERFORM p.id FROM public."Project" p WHERE p."customerId"=customer AND p.id=ANY(scope_projects)
    ORDER BY p.id FOR SHARE OF p;
  GET DIAGNOSTICS locked_count=ROW_COUNT;
  IF locked_count<>cardinality(scope_projects) THEN RETURN denied; END IF;
  SELECT ARRAY(SELECT g.id FROM public."AccessGrant" g
    WHERE g."customerId"=customer AND g.subject=actor_subject AND g.role=ANY(actor_roles)
      AND EXISTS (SELECT 1 FROM public."Project" p WHERE p."customerId"=customer AND p.id=ANY(scope_projects)
        AND ((g."scopeType"='project' AND g."scopeId"=p.id)
          OR (g."scopeType"='portfolio' AND g."scopeId"=p."portfolioId")))
    ORDER BY g.id FOR SHARE OF g) INTO grants;
  SELECT p."retentionHours" INTO policy_hours FROM public."IngestionRetentionPolicy" p
    WHERE p."customerId"=customer FOR SHARE OF p;
  SELECT s.* INTO live_source FROM public."IngestionSource" s WHERE s."customerId"=customer
    AND s.id=source AND s."inputFamily"='XLSX' FOR SHARE OF s;
  IF NOT FOUND OR live_source."currentConfigRevision" IS DISTINCT FROM planned_config
  THEN RETURN '{"status":"RETRY"}'; END IF;
  IF public.can_read_ingestion_xlsx_preview(customer,source,actor_subject,actor_roles,planned_config,
    receipt."configRevision",scope_projects,original_projects,grants) IS NOT TRUE THEN RETURN denied; END IF;
  IF NOT EXISTS (SELECT 1 FROM public."IngestionConfigurationRevision" c WHERE c."customerId"=customer
    AND c."sourceId"=source AND c.revision=planned_config AND c."mappingRevision"=live_source."mappingRevision"
    AND c.sealed AND c.mapping->>'kind'='XLSX') THEN RETURN invalid; END IF;
  IF policy_hours IS NULL THEN RETURN '{"status":"RETENTION_REQUIRED"}'; END IF;

  SELECT h.* INTO head FROM public."IngestionXlsxHead" h WHERE h."customerId"=customer AND h."sourceId"=source
    FOR SHARE OF h;
  IF NOT FOUND THEN RETURN invalid; END IF;
  SELECT c.* INTO context FROM public."IngestionXlsxContext" c WHERE c."customerId"=customer
    AND c."sourceId"=source AND c."receiptId"=preview AND (c.revision<head.revision OR
      (c.revision=head.revision AND c."receiptId"=head."currentReceiptId" AND c."stateSha256"=head."stateSha256"));
  IF NOT FOUND OR public.verified_ingestion_xlsx_context(preview) IS NULL THEN RETURN invalid; END IF;

  SELECT r."receiptId" INTO reviewed_receipt FROM public."IngestionReviewedImport" r
    WHERE r."customerId"=customer AND r."sourceId"=source AND r."previewReceiptId"=preview;
  IF reviewed_receipt IS NOT NULL AND public.valid_ingestion_xlsx_reviewed_import(reviewed_receipt) IS NOT TRUE
  THEN RETURN invalid; END IF;
  -- A durable review remains the visible state after a configuration advance.
  selection_state := CASE WHEN reviewed_receipt IS NOT NULL THEN 'REVIEWED'
    WHEN ROW(receipt."configRevision",receipt."mappingRevision") IS DISTINCT FROM
      ROW(planned_config,live_source."mappingRevision") THEN 'STALE' ELSE 'OPEN' END;
  page_end := least(after_ordinal+50,receipt."outcomeCount");
  PERFORM c."projectionId" FROM public."IngestionRowOutcome" o JOIN public."IngestionProposalContent" c
    ON c."customerId"=o."customerId" AND c."sourceId"=o."sourceId" AND c."recordId"=o."recordId"
      AND c."projectionId"=o."projectionId"
    WHERE o."customerId"=customer AND o."sourceId"=source AND o."receiptId"=preview
      AND o.ordinal>after_ordinal AND o.ordinal<=page_end
    ORDER BY c."projectionId" FOR SHARE OF c;
  checked_at := clock_timestamp();

  envelope := jsonb_build_object('sourceId',source,'previewReceiptId',preview,
    'createdAt',to_char(receipt."createdAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'configRevision',receipt."configRevision",'mappingRevision',receipt."mappingRevision",
    'rowCount',receipt."outcomeCount",'previewContextSha256',context."contextSha256"::text,
    'selectionState',selection_state);
  -- Reserve room for the result wrapper, array delimiters and continuation.
  page_bytes := octet_length(envelope::text)+128;
  FOR item IN SELECT o.ordinal,o.state,o.operation,o."errorCodes",o."projectId",o."projectionId",
      c.proposals,c."redactedAt",v."receivedAt",v."proposalRetentionHours"
    FROM public."IngestionRowOutcome" o
    LEFT JOIN public."IngestionProposalContent" c ON c."customerId"=o."customerId" AND c."sourceId"=o."sourceId"
      AND c."recordId"=o."recordId" AND c."projectionId"=o."projectionId"
    LEFT JOIN public."IngestionSourceRevision" v ON v."customerId"=o."customerId" AND v."sourceId"=o."sourceId"
      AND v."recordId"=o."recordId" AND v.id=o."sourceRevisionId"
    WHERE o."customerId"=customer AND o."sourceId"=source AND o."receiptId"=preview
      AND o.ordinal>after_ordinal AND o.ordinal<=page_end ORDER BY o.ordinal
  LOOP
    available := (item.state='ACCEPTED' AND item.proposals IS NOT NULL AND item."redactedAt" IS NULL
      AND item."receivedAt"+make_interval(hours=>item."proposalRetentionHours")>checked_at) IS TRUE;
    proposals := NULL;
    IF available THEN
      IF public.valid_ingestion_projection_content(item."projectionId",item.proposals) IS NOT TRUE
      THEN RETURN invalid; END IF;
      proposals := item.proposals;
    END IF;
    selectable := selection_state='OPEN' AND available AND item.operation IN ('CREATE','UPDATE','UNCHANGED');
    entry := jsonb_build_object('ordinal',item.ordinal,'state',item.state,'operation',item.operation,
      'errorCodes',item."errorCodes",'projectId',item."projectId",'contentAvailable',available,
      'selectable',selectable,'proposals',proposals);
    entry_bytes := octet_length(entry::text)+2;
    IF item.ordinal=last_ordinal+1 AND page_bytes+entry_bytes<=byte_limit THEN
      entries := array_append(entries,entry);
      page_bytes := page_bytes+entry_bytes;
      last_ordinal := item.ordinal;
    END IF;
  END LOOP;
  -- Legal proposal field limits always allow at least one complete outcome.
  IF last_ordinal=after_ordinal AND after_ordinal<receipt."outcomeCount" THEN RETURN invalid; END IF;
  result := jsonb_build_object('status','READY','view',envelope || jsonb_build_object(
    'outcomes',to_jsonb(entries),'nextOrdinal',CASE WHEN last_ordinal<receipt."outcomeCount" THEN last_ordinal END));
  IF octet_length(result::text)>byte_limit THEN RETURN invalid; END IF;
  RETURN result;
EXCEPTION WHEN lock_not_available OR deadlock_detected THEN RETURN '{"status":"RETRY"}';
END $$;

CREATE OR REPLACE FUNCTION public.resolve_source_observation_input(
  customer uuid, project uuid, source uuid, stream uuid, receipt_id uuid,
  row_ordinal integer, snapshot_field text, state_mapping jsonb
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,pg_temp SET TimeZone='UTC' SET DateStyle='ISO, YMD' AS $$
DECLARE
  src public."IngestionSource"%ROWTYPE;
  receipt public."IngestionOperationReceipt"%ROWTYPE;
  policy public."IngestionRetentionPolicy"%ROWTYPE;
  captured record;
  mapping jsonb;
  adapter_mapping jsonb;
  retained jsonb;
  source_kind text;
  source_text text;
  canonical_state text;
  snapshot_text text;
  effective_at timestamptz;
  observed_at timestamptz;
  proof jsonb;
  -- Exact canonical UTC millisecond input. Round-trip below rejects calendar
  -- normalization, including leap seconds and midnight rollovers.
  utc_millis CONSTANT text := '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$';
BEGIN
  IF customer IS NULL OR project IS NULL OR source IS NULL OR stream IS NULL
    OR receipt_id IS NULL OR row_ordinal IS NULL OR row_ordinal NOT BETWEEN 1 AND 1000
    OR jsonb_typeof(state_mapping) IS DISTINCT FROM 'object'
    OR octet_length(state_mapping::text)>32768
    OR (snapshot_field IS NOT NULL AND snapshot_field COLLATE "C" !~ '^[a-z][a-z0-9_.-]{0,95}$')
  THEN RETURN NULL; END IF;
  IF (SELECT count(*) FROM jsonb_each(state_mapping)) NOT BETWEEN 1 AND 32
    OR EXISTS (SELECT 1 FROM jsonb_each(state_mapping) AS item(key,value)
      WHERE length(item.key) NOT BETWEEN 1 AND 4096
        OR item.value NOT IN ('"OPEN"'::jsonb,'"IN_PROGRESS"'::jsonb,'"COMPLETE"'::jsonb,'"CANCELLED"'::jsonb))
  THEN RETURN NULL; END IF;

  -- Match purge's policy -> source -> content order. Source configurations,
  -- receipts, outcome links, streams, projections and revisions are immutable.
  SELECT p.* INTO policy FROM public."IngestionRetentionPolicy" p WHERE p."customerId"=customer FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT s.* INTO src FROM public."IngestionSource" s WHERE s."customerId"=customer AND s.id=source FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT r.* INTO receipt FROM public."IngestionOperationReceipt" r
    WHERE r.id=receipt_id AND r."customerId"=customer AND r."sourceId"=source
      AND r."configRevision"=src."currentConfigRevision" AND r."mappingRevision"=src."mappingRevision";
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT c.mapping INTO mapping FROM public."IngestionConfigurationRevision" c
    JOIN public."IngestionConfigurationProject" cp
      ON (cp."customerId",cp."sourceId",cp."configRevision")=(c."customerId",c."sourceId",c.revision)
    WHERE c."customerId"=customer AND c."sourceId"=source AND c.revision=receipt."configRevision"
      AND c."mappingRevision"=receipt."mappingRevision" AND c.sealed AND cp."projectId"=project;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT f."factType" AS field_type,e.id AS record_id,e."recordType" AS record_type,
    v.id AS revision_id,v.revision,v."sourceContentHash" AS source_hash,v."receivedAt" AS received_at,v."proposalRetentionHours",
    v."remoteObservedAt" AS remote_observed,v."remoteEffectiveAt" AS remote_effective,
    p.id AS projection_id,p."proposalHash" AS projection_hash
    INTO captured
    FROM public."IngestionRowOutcome" o
    JOIN public."IngestionExternalRecord" e
      ON (e."customerId",e."sourceId",e."projectId",e.id)=(o."customerId",o."sourceId",o."projectId",o."recordId")
    JOIN public."IngestionSourceRevision" v
      ON (v."customerId",v."sourceId",v."recordId",v.id)=(o."customerId",o."sourceId",o."recordId",o."sourceRevisionId")
    JOIN public."IngestionProposalProjection" p
      ON (p."customerId",p."sourceId",p."recordId",p."sourceRevisionId",p.id)=(o."customerId",o."sourceId",o."recordId",v.id,o."projectionId")
    JOIN public."IngestionFactStream" f
      ON (f."customerId",f."sourceId",f."recordId")=(o."customerId",o."sourceId",o."recordId")
    WHERE o."customerId"=customer AND o."sourceId"=source AND o."projectId"=project
      AND o."receiptId"=receipt_id AND o.ordinal=row_ordinal AND o.state='ACCEPTED'
      AND o.operation IN ('CREATE','UPDATE','UNCHANGED') AND cardinality(o."errorCodes")=0
      AND f.id=stream AND p."mappingRevision"=receipt."mappingRevision" AND f."factType"=ANY(p."factTypes");
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF src."sourceType"='jira' AND src."inputFamily"='LEGACY' AND mapping->>'kind'='CONNECTOR'
    AND captured.record_type='jira.issue' AND snapshot_field IS NULL THEN
    IF receipt."generationAfter" IS DISTINCT FROM src."syncGeneration"
      OR public.valid_connector_page_dispatch(receipt_id) IS NOT TRUE
      OR public.valid_ingestion_receipt(receipt_id) IS NOT TRUE
      OR jsonb_typeof(mapping->'factTypes') IS DISTINCT FROM 'array'
      OR NOT (mapping->'factTypes' ? captured.field_type)
      OR jsonb_typeof(mapping->'adapterConfiguration') IS DISTINCT FROM 'string'
      OR pg_input_is_valid(mapping->>'adapterConfiguration','jsonb') IS NOT TRUE
    THEN RETURN NULL; END IF;
    adapter_mapping := (mapping->>'adapterConfiguration')::jsonb;
    IF jsonb_typeof(adapter_mapping->'fields') IS DISTINCT FROM 'array'
      OR jsonb_typeof(adapter_mapping->'projects') IS DISTINCT FROM 'array'
    THEN RETURN NULL; END IF;
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(adapter_mapping->'projects') AS item(value)
      WHERE item.value->>'projectId'=project::text)
      OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(adapter_mapping->'fields') AS item(value)
        WHERE item.value->>'jiraField'='status' AND item.value->>'valueType'='text'
          AND item.value->>'factType'=captured.field_type)
    THEN RETURN NULL; END IF;
    PERFORM g.id FROM public."ConnectorSyncGrant" g
      JOIN public."IngestionSyncReceiptProjectScope" scope
        ON (scope."customerId",scope."sourceId",scope."projectId",scope."syncGrantId")=(g."customerId",g."sourceId",g."projectId",g.id)
      WHERE scope."receiptId"=receipt_id AND g."customerId"=customer AND g."sourceId"=source
        AND g."projectId"=project AND g.active AND g."configRevision"=receipt."configRevision"
      FOR SHARE OF g NOWAIT;
    IF NOT FOUND THEN RETURN NULL; END IF;
    source_kind := 'jira.issue';
    effective_at := captured.remote_effective;
    observed_at := captured.remote_observed;
    IF effective_at IS NULL OR observed_at IS NULL
      OR captured.revision COLLATE "C" !~ utc_millis
      OR public.authority_instant(effective_at) IS DISTINCT FROM captured.revision
    THEN RETURN NULL; END IF;
  ELSIF src."sourceType"='xlsx' AND src."inputFamily"='XLSX' AND mapping->>'kind'='XLSX'
    AND captured.record_type='xlsx:'||(mapping->>'sheet') AND snapshot_field IS NOT NULL THEN
    IF snapshot_field=captured.field_type
      OR public.valid_ingestion_xlsx_reviewed_import(receipt_id) IS NOT TRUE
    THEN RETURN NULL; END IF;
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(mapping->'fields') AS item(value)
      WHERE item.value->>'factType'=captured.field_type AND item.value->>'type'='text')
      OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(mapping->'fields') AS item(value)
        WHERE item.value->>'factType'=snapshot_field AND item.value->>'type'='text')
    THEN RETURN NULL; END IF;
    source_kind := 'xlsx.row';
    observed_at := captured.received_at;
  ELSE RETURN NULL;
  END IF;

  SELECT c.proposals INTO retained FROM public."IngestionProposalContent" c
    WHERE c."customerId"=customer AND c."sourceId"=source AND c."recordId"=captured.record_id
      AND c."projectionId"=captured.projection_id AND c.proposals IS NOT NULL AND c."redactedAt" IS NULL
    FOR SHARE NOWAIT;
  IF NOT FOUND OR captured.received_at+make_interval(hours=>captured."proposalRetentionHours")<=clock_timestamp()
    OR public.valid_ingestion_projection_content(captured.projection_id,retained) IS NOT TRUE
  THEN RETURN NULL; END IF;
  SELECT item.value->'value'->>'value' INTO source_text
    FROM jsonb_array_elements(retained) AS item(value)
    WHERE item.value->>'factType'=captured.field_type AND item.value->'value'->>'type'='text';
  canonical_state := state_mapping->>source_text;
  IF canonical_state IS NULL THEN RETURN NULL; END IF;
  IF source_kind='xlsx.row' THEN
    SELECT item.value->'value'->>'value' INTO snapshot_text
      FROM jsonb_array_elements(retained) AS item(value)
      WHERE item.value->>'factType'=snapshot_field AND item.value->'value'->>'type'='text';
    IF snapshot_text IS NULL OR snapshot_text COLLATE "C" !~ utc_millis
      OR pg_input_is_valid(snapshot_text,'timestamptz') IS NOT TRUE
    THEN RETURN NULL; END IF;
    effective_at := snapshot_text::timestamptz;
    IF public.authority_instant(effective_at) IS DISTINCT FROM snapshot_text THEN RETURN NULL; END IF;
  END IF;
  IF effective_at<TIMESTAMPTZ '0001-01-01 00:00:00+00'
    OR observed_at>=TIMESTAMPTZ '10000-01-01 00:00:00+00'
    OR effective_at>observed_at OR observed_at>clock_timestamp()
  THEN RETURN NULL; END IF;

  proof := jsonb_build_object(
    'customerId',customer,'projectId',project,'sourceId',source,'streamId',stream,
    'receiptId',receipt_id,'rowOrdinal',row_ordinal,'sourceKind',source_kind,
    'configRevision',receipt."configRevision",'mappingRevision',receipt."mappingRevision",
    'retentionRevision',policy.revision,'field',captured.field_type,'snapshotField',snapshot_field,
    'recordId',captured.record_id,'sourceRevisionId',captured.revision_id,'projectionId',captured.projection_id,
    'receiptSha256',receipt."requestHash"::text,'sourceSha256',captured.source_hash::text,
    'projectionSha256',captured.projection_hash::text,
    'value',jsonb_build_object('type','text','value',canonical_state),
    'effectiveAt',public.authority_instant(effective_at),
    'observedAt',public.authority_instant(observed_at)
  );
  RETURN proof || jsonb_build_object('fieldSha256',
    encode(sha256(convert_to(jsonb_build_array('pdaa.source-observation-input.v1',proof)::text,'UTF8')),'hex'));
END $$;
